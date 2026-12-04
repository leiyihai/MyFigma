#!/usr/bin/env node
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

import { core } from './core/index.ts';
import type {
  BackgroundColor,
  CutoutOptions,
  CutoutReport,
  CutoutWarning,
  RgbaImage,
} from './core/types.ts';
import {
  DEFAULT_ERODE,
  ERODE_MAX,
  ERODE_MIN,
  ERODE_STEP,
  isErodeStepAligned,
} from './core/options.ts';
import { trimTransparent } from './batch/trim.ts';
import { batchExitCode } from './batch/layout.ts';
import type { BatchResult } from './batch/run.ts';
import { collectSources, runBatch } from './batch/run.ts';
import { isSameFile } from './io/paths.ts';

const USAGE = [
  '用法：cutout <输入目录或文件> <输出目录或输出.png> [--erode <0–32，0.5 步进>] [--softness <像素>] [--tolerance <色差>] [--recursive] [--trim|--no-trim] [--no-decontaminate] [--json]',
  '  输入目录          批量交付：产物 <原名>__cutout.png；低置信度/不支持进 _review/（附 __debug.png）',
  '  输出.png          单文件精确输出：输出就是这一张，默认裁边（--no-trim 保留原画布）',
  '  --erode           收边：把蒙版向内切掉多少源图像素（0–32，0.5 步进），默认 ' + DEFAULT_ERODE,
  '  --softness        软边宽度：α 从 0 到 1 的过渡长度（像素），默认 1.2',
  '  --tolerance       容差：逐通道色差不超过它仍算背景，默认 24',
  '  --recursive       连子目录一起处理，并保留目录结构',
  '  --trim            裁掉四周透明留白（命令行默认裁）',
  '  --no-trim         保留原始画布尺寸，不裁边',
  '  --no-decontaminate 关掉去污染（默认开；只用于对照实验）',
  '  --json            把完整报告打成一个 JSON 文档（stdout），供批量与插件消费',
].join('\n');

/** 参数错误：原样打到 stderr，进程以退出码 2 结束。 */
class UsageError extends Error {}

type ParsedArgs = {
  inputPath: string;
  outputPath: string;
  options: CutoutOptions;
  json: boolean;
  recursive: boolean;
  /** `--trim` / `--no-trim`；undefined 表示用命令行默认值（裁）。 */
  trim: boolean | undefined;
};

/** 取下一个可解析成有限数值的实参；非数字、缺值都算参数错误。 */
function readNumber(flag: string, label: string, raw: string | undefined, rule: string): number {
  if (raw === undefined) {
    throw new UsageError(`参数错误：${flag}（${label}）${rule}，但没给数值`);
  }
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value)) {
    throw new UsageError(`参数错误：${flag}（${label}）${rule}，收到 "${raw}"`);
  }
  return value;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const options: CutoutOptions = {};
  let json = false;
  let recursive = false;
  let trim: boolean | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--erode') {
      const value = readNumber(
        '--erode',
        '收边',
        argv[index + 1],
        `必须是 ${ERODE_MIN} 到 ${ERODE_MAX} 之间、以 ${ERODE_STEP} 为步进的数字`,
      );
      index += 1;
      if (value < ERODE_MIN || value > ERODE_MAX) {
        throw new UsageError(
          `参数错误：--erode（收边）必须在 ${ERODE_MIN} 到 ${ERODE_MAX} 之间，收到 ${value}`,
        );
      }
      if (!isErodeStepAligned(value)) {
        throw new UsageError(
          `参数错误：--erode（收边）必须以 ${ERODE_STEP} 为步进，收到 ${value}`,
        );
      }
      options.erode = value;
    } else if (arg === '--softness') {
      const value = readNumber('--softness', '软边', argv[index + 1], '必须是大于 0 的数字');
      index += 1;
      if (value <= 0) {
        throw new UsageError(`参数错误：--softness（软边）必须大于 0，收到 ${value}`);
      }
      options.softness = value;
    } else if (arg === '--tolerance') {
      const value = readNumber('--tolerance', '容差', argv[index + 1], '必须是大于 0 的数字');
      index += 1;
      if (value <= 0) {
        throw new UsageError(`参数错误：--tolerance（容差）必须大于 0，收到 ${value}`);
      }
      options.tolerance = value;
    } else if (arg === '--no-decontaminate') {
      options.decontaminate = false;
    } else if (arg === '--recursive') {
      recursive = true;
    } else if (arg === '--trim') {
      trim = true;
    } else if (arg === '--no-trim') {
      trim = false;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--')) {
      throw new UsageError(`参数错误：未知参数 ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== 2) {
    throw new UsageError(
      `参数错误：需要 1 个输入（目录或图片）和 1 个输出位置，收到 ${positional.length} 个`,
    );
  }

  return {
    inputPath: positional[0],
    outputPath: positional[1],
    options,
    json,
    recursive,
    trim,
  };
}

/**
 * `--json` 的文档形状：核心报告平铺，加上壳负责的输入/输出路径。
 *
 * 字段名与含义是给批量与插件消费的公开契约（test/cli-json.test.ts 钉住形状），
 * 改名或改语义要同步改测试与 spec。
 */
export type CutoutJsonReport = {
  input: string;
  /** 实际写出的路径；判不支持时为 null（没有成品）。 */
  output: string | null;
  supported: boolean;
  autoProcessable: boolean;
  confidence: number;
  backgroundConsistency: number;
  edgeAnomaly: number;
  background: BackgroundColor;
  foregroundRatio: number;
  reason: string | null;
  warnings: CutoutWarning[];
};

export type CutoutOutcome = {
  inputPath: string;
  /** 判不支持时为 null：没有成品可写。 */
  outputPath: string | null;
  report: CutoutReport;
};

export function toJson(outcome: CutoutOutcome): CutoutJsonReport {
  const { report, inputPath, outputPath } = outcome;
  return {
    input: inputPath,
    output: outputPath,
    supported: report.supported,
    autoProcessable: report.autoProcessable,
    confidence: report.confidence,
    backgroundConsistency: report.backgroundConsistency,
    edgeAnomaly: report.edgeAnomaly,
    background: report.background,
    foregroundRatio: report.foregroundRatio,
    reason: report.reason,
    warnings: report.warnings,
  };
}

/** 批量 `--json` 的文档形状：逐条结果 + 汇总计数。 */
export type CutoutBatchJson = {
  results: Array<{
    input: string;
    status: 'product' | 'review' | 'skipped';
    output: string | null;
    debug: string | null;
    reason: string | null;
    supported?: boolean;
    autoProcessable?: boolean;
    confidence?: number;
    backgroundConsistency?: number;
    edgeAnomaly?: number;
    background?: BackgroundColor;
    foregroundRatio?: number;
    warnings?: CutoutWarning[];
  }>;
  summary: BatchResult['tally'];
};

export function toBatchJson(result: BatchResult): CutoutBatchJson {
  return {
    results: result.entries.map((entry) => {
      if (entry.status === 'skipped') {
        return {
          input: entry.input,
          status: entry.status,
          output: null,
          debug: entry.debug,
          reason: entry.reason,
        };
      }
      const { report } = entry;
      return {
        input: entry.input,
        status: entry.status,
        output: entry.output,
        debug: entry.debug,
        reason: entry.reason,
        supported: report.supported,
        autoProcessable: report.autoProcessable,
        confidence: report.confidence,
        backgroundConsistency: report.backgroundConsistency,
        edgeAnomaly: report.edgeAnomaly,
        background: report.background,
        foregroundRatio: report.foregroundRatio,
        warnings: report.warnings,
      };
    }),
    summary: result.tally,
  };
}

/** 薄壳：文件 → RGBA → 核心 → PNG → 文件。算法一行也不在这一层。 */
export async function cutoutFile(
  inputPath: string,
  outputPath: string,
  options: CutoutOptions = {},
  trim = true,
): Promise<CutoutOutcome> {
  // 单文件精确输出的成品路径就是用户给的路径：与输入是同一个文件时必须拒绝。
  // 这一步在解码之前做，图再大也不会先白读一遍。
  if (await isSameFile(inputPath, outputPath)) {
    throw new Error(
      `输出与输入是同一个文件（${outputPath}）：拒绝覆盖输入；` +
        '请另选输出路径（例如 <原名>__cutout.png），或把输出写进一个目录',
    );
  }

  const inputBytes = await readFile(inputPath);
  const decoded = await sharp(inputBytes, { failOn: 'error' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const source: RgbaImage = {
    data: new Uint8Array(decoded.data),
    width: decoded.info.width,
    height: decoded.info.height,
  };

  const { image, report } = core(source, options);

  // 背景不是浅色：判不支持，连成品都不写。核心仍返回了图像字节，丢弃是壳的职责。
  if (!report.supported) {
    return { inputPath, outputPath: null, report };
  }

  const delivered = trim ? trimTransparent(image) : image;
  const png = await sharp(delivered.data, {
    raw: { width: delivered.width, height: delivered.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();

  await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await writeFile(outputPath, png);

  return { inputPath, outputPath, report };
}

/** 人读输出：一行摘要 + 告警。不支持时只说明原因，不假装出了图。 */
function printHuman(outcome: CutoutOutcome, options: CutoutOptions): void {
  const { report } = outcome;
  if (outcome.outputPath === null) {
    console.log(`${path.basename(outcome.inputPath)}：不支持 — ${report.reason}`);
    const others = report.warnings.filter((warning) => warning !== 'background-too-dark');
    if (others.length > 0) console.warn(`警告：${others.join('、')}`);
    return;
  }

  const confidence = Math.round(report.confidence * 100);
  const knobs = [
    options.erode ? `收边 ${options.erode}px` : '',
    options.decontaminate === false ? '去污染关' : '',
  ]
    .filter(Boolean)
    .map((knob) => `  ${knob}`)
    .join('');
  console.log(
    `${path.basename(outcome.inputPath)} → ${path.basename(outcome.outputPath)}  前景 ${(
      report.foregroundRatio * 100
    ).toFixed(1)}%  置信度 ${confidence}%${knobs}`,
  );
  if (report.warnings.length > 0) {
    console.warn(`警告：${report.warnings.join('、')}`);
  }
}

/** 批量人读输出：计数 + 成功/待复核/跳过三份清单（待复核与跳过都带原因）。 */
function printBatch(result: BatchResult): void {
  const { entries, tally } = result;
  console.log(
    `批量完成：成功 ${tally.succeeded} 张，低置信度 ${tally.review} 张，跳过 ${tally.skipped} 张`,
  );

  const products = entries.filter((entry) => entry.status === 'product');
  if (products.length > 0) {
    console.log('成品：');
    for (const entry of products) console.log(`  ${entry.input} → ${entry.output}`);
  }

  const reviews = entries.filter((entry) => entry.status === 'review');
  if (reviews.length > 0) {
    console.log('低置信度（已放 _review/，附 __debug.png 标出拿不准的区域）：');
    for (const entry of reviews) console.log(`  ${entry.input} — ${entry.reason} → ${entry.output}`);
  }

  const skipped = entries.filter((entry) => entry.status === 'skipped');
  if (skipped.length > 0) {
    console.log('跳过（未产出成品）：');
    for (const entry of skipped) {
      const debug = entry.debug === null ? '' : `  调试图：${entry.debug}`;
      console.log(`  ${entry.input} — ${entry.reason}${debug}`);
    }
  }
}

/**
 * 输出位置是不是"目录"：批量交付走目录，单文件精确路径用带 `.png` 的文件名。
 *
 * 这是唯一的模式判定口：输入是目录 → 一定是批量；输入是文件时，输出以 `.png`
 * 结尾就按单文件精确输出（同样是命令行默认裁边），否则当成目录（一张的批量、默认裁边）。
 */
async function isDirectoryOutput(outputPath: string): Promise<boolean> {
  if (/[\\/]$/.test(outputPath)) return true;
  try {
    if ((await stat(outputPath)).isDirectory()) return true;
  } catch {
    // 不存在：按扩展名判断。
  }
  return path.extname(outputPath).toLowerCase() !== '.png';
}

export async function main(argv: string[]): Promise<number> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    console.error(USAGE);
    return 2;
  }

  try {
    const inputStat = await stat(parsed.inputPath);
    const batchMode = inputStat.isDirectory() || (await isDirectoryOutput(parsed.outputPath));

    if (batchMode) {
      // 目录输入：输出就是目录根。文件 + 目录输出：一张的批量，同样按批量规矩命名与裁边。
      const sources = await collectSources(parsed.inputPath, parsed.recursive);
      const result = await runBatch(sources, parsed.outputPath, {
        recursive: parsed.recursive,
        trim: parsed.trim ?? true,
        cutout: parsed.options,
      });
      if (parsed.json) console.log(JSON.stringify(toBatchJson(result)));
      else printBatch(result);
      return batchExitCode(result.tally);
    }

    const outcome = await cutoutFile(
      parsed.inputPath,
      parsed.outputPath,
      parsed.options,
      parsed.trim ?? true,
    );
    if (parsed.json) {
      console.log(JSON.stringify(toJson(outcome)));
    } else {
      printHuman(outcome, parsed.options);
    }
    // 不支持（深色背景）与低置信度都算"没把握"：成品可能有（低置信度）也可能没有。
    return outcome.report.autoProcessable ? 0 : 1;
  } catch (error) {
    console.error(`cutout 失败：${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
