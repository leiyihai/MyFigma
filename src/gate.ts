#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import { core } from './core/index.ts';
import type { CutoutOptions, RgbaImage } from './core/types.ts';
import { DEFAULT_ERODE } from './core/options.ts';
import {
  evaluateCase,
  decontaminationLift,
  THRESHOLDS,
  type CaseMetrics,
  type MetricFailure,
} from './gate/check.ts';
import { alphaMae, bandStats, binaryIoU, boundaryBand } from './gate/metrics.ts';
import {
  buildManifest,
  formatManifest,
  loadCorpusContract,
  MANIFEST_FILE,
  NORMAL_SUBDIR,
  SOURCE_SUBDIR,
  verifyCorpus,
} from './gate/corpus.ts';

/**
 * 黄金集回归闸门：一条命令跑完 7 张原图，打印每张图的指标，任一项不达标就非零退出。
 *
 * 闸门只做三件事：校验语料契约（期望表 + sha256 清单）、按期望选项跑核心、按 spec
 * 判据判红绿。它**不**改核心、不改阈值，也不因为"差一点点"而放行。
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_CORPUS = path.join(ROOT, 'fixtures/corpus');

const USAGE = [
  '用法：node src/gate.ts [--corpus <语料目录>] [--print-manifest]',
  '  --corpus <目录>    语料根目录，默认 fixtures/corpus',
  '  --print-manifest   只打印当前语料的 sha256 清单（人工确认后写进 manifest.sha256），不跑闸门',
].join('\n');

type ParsedArgs = {
  corpusDir: string;
  printManifest: boolean;
};

class UsageError extends Error {}

function parseArgs(argv: string[]): ParsedArgs {
  let corpusDir = DEFAULT_CORPUS;
  let printManifest = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--corpus') {
      const value = argv[index + 1];
      if (value === undefined) throw new UsageError('参数错误：--corpus 缺少目录');
      corpusDir = path.resolve(value);
      index += 1;
    } else if (arg === '--print-manifest') {
      printManifest = true;
    } else if (arg === '--help' || arg === '-h') {
      throw new UsageError('');
    } else {
      throw new UsageError(`参数错误：未知参数 ${arg}`);
    }
  }

  return { corpusDir, printManifest };
}

async function readRgba(file: string): Promise<RgbaImage> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/** 量一张图：绝对判据对照「正常图」，差分判据对照"同一张图关掉去污染"。 */
function measure(source: RgbaImage, normal: RgbaImage, options: CutoutOptions): CaseMetrics {
  const output = core(source, options).image;
  const plain = core(source, { ...options, decontaminate: false }).image;

  const band = boundaryBand(output);
  const stats = bandStats(output, band);
  const reference = bandStats(normal, boundaryBand(normal));
  const plainStats = bandStats(plain, boundaryBand(plain));

  return {
    alphaMae: alphaMae(output, normal),
    iou: binaryIoU(output, normal),
    brightRatio: stats.brightRatio,
    referenceBrightRatio: reference.brightRatio,
    bandPixels: stats.count,
    referenceBandPixels: reference.count,
    bandLuminance: stats.luminance,
    plainBandLuminance: plainStats.luminance,
  };
}

/** 终端里的显示宽度：CJK 字符占两列，否则表格会错位。 */
function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6);
    width += wide ? 2 : 1;
  }
  return width;
}

function align(text: string, width: number, side: 'left' | 'right'): string {
  const padding = ' '.repeat(Math.max(0, width - displayWidth(text)));
  return side === 'left' ? text + padding : padding + text;
}

type Row = {
  file: string;
  erode: number;
  alphaMae: string;
  iou: string;
  bright: string;
  luminance: string;
  lift: string;
};

function printTable(rows: Row[]): void {
  const headers = ['图', '收边', 'αMAE', 'IoU', '亮像素占比（本图/正常图）', '带平均亮度', '去污染提升'];
  const sides: Array<'left' | 'right'> = ['left', 'right', 'right', 'right', 'right', 'right', 'right'];
  const cells = rows.map((row) => [
    row.file,
    String(row.erode),
    row.alphaMae,
    row.iou,
    row.bright,
    row.luminance,
    row.lift,
  ]);
  const widths = headers.map((header, column) =>
    Math.max(displayWidth(header), ...cells.map((row) => displayWidth(row[column]))),
  );

  const line = (values: string[]): string =>
    values.map((value, column) => align(value, widths[column], sides[column])).join('  ');

  console.log(line(headers));
  for (const row of cells) console.log(line(row));
}

function printFailures(failures: MetricFailure[]): void {
  for (const failure of failures) console.error(`✖ ${failure.message}`);
}

async function printManifest(corpusDir: string): Promise<number> {
  const manifest = await buildManifest(corpusDir);
  process.stdout.write(formatManifest(manifest));
  return 0;
}

/** 跑闸门：返回进程退出码（0 通过、1 不达标/语料有问题、2 参数或 IO 错误）。 */
export async function main(argv: string[]): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    if (error.message !== '') console.error(error.message);
    console.error(USAGE);
    return error.message === '' ? 0 : 2;
  }

  if (args.printManifest) {
    try {
      return await printManifest(args.corpusDir);
    } catch (error) {
      console.error(`读取语料失败：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
  }

  const startedAt = performance.now();

  let contract;
  try {
    contract = await loadCorpusContract(args.corpusDir);
  } catch (error) {
    console.error(`✖ ${error instanceof Error ? error.message : String(error)}`);
    console.error('语料契约有问题，闸门拒绝运行。');
    return 1;
  }

  const problems = await verifyCorpus({ ...contract, dir: args.corpusDir });
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✖ ${problem}`);
    console.error(`语料校验失败：${problems.length} 项，闸门拒绝运行（不会静默跳过任何一张图）。`);
    return 1;
  }

  const files = Object.keys(contract.expectations).sort();
  const rows: Row[] = [];
  const failures: MetricFailure[] = [];

  for (const file of files) {
    const options = contract.expectations[file];
    let metrics: CaseMetrics;
    try {
      const [source, normal] = await Promise.all([
        readRgba(path.join(args.corpusDir, SOURCE_SUBDIR, file)),
        readRgba(path.join(args.corpusDir, NORMAL_SUBDIR, file)),
      ]);
      metrics = measure(source, normal, options);
    } catch (error) {
      console.error(`✖ ${file}：读图失败（${error instanceof Error ? error.message : String(error)}）`);
      return 2;
    }

    const lift = decontaminationLift(metrics.bandLuminance, metrics.plainBandLuminance);
    rows.push({
      file,
      erode: options.erode ?? DEFAULT_ERODE,
      alphaMae: metrics.alphaMae.toFixed(4),
      iou: metrics.iou.toFixed(4),
      bright: `${metrics.brightRatio.toFixed(3)}/${metrics.referenceBrightRatio.toFixed(3)}`,
      luminance: metrics.bandLuminance.toFixed(1),
      lift: lift === Number.POSITIVE_INFINITY ? '∞' : `${(lift * 100).toFixed(1)}%`,
    });
    failures.push(...evaluateCase(file, metrics));
  }

  console.log('黄金语料闸门 · 7 张原图');
  console.log(
    `判据：αMAE ≤ ${THRESHOLDS.alphaMae.toFixed(4)} · IoU ≥ ${THRESHOLDS.iou.toFixed(4)} · ` +
      `亮像素占比 ≤ 「正常图」× ${THRESHOLDS.brightRatioMultiple} · ` +
      `去污染提升 ≥ ${(THRESHOLDS.decontaminationLift * 100).toFixed(1)}%（关掉去污染后边界带必须变亮）`,
  );
  console.log('');
  printTable(rows);

  const elapsed = ((performance.now() - startedAt) / 1000).toFixed(2);
  if (failures.length > 0) {
    console.error('');
    printFailures(failures);
    console.error(`闸门未通过：${failures.length} 项不达标（用时 ${elapsed}s）`);
    return 1;
  }

  console.log('');
  console.log(`全部通过：${rows.length} 张图，用时 ${elapsed}s`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
