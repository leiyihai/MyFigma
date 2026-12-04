#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

const USAGE = [
  '用法：cutout <输入图> <输出.png> [--erode <0–32，0.5 步进>] [--softness <像素>] [--no-decontaminate] [--json]',
  `  --erode            收边：把蒙版向内切掉多少源图像素（${ERODE_MIN}–${ERODE_MAX}，${ERODE_STEP} 步进），默认 ${DEFAULT_ERODE}`,
  '  --softness         软边宽度：α 从 0 到 1 的过渡长度（像素），默认 1.2',
  '  --no-decontaminate 关掉去污染（默认开；只用于对照实验）',
  '  --json             把完整报告打成一个 JSON 文档（stdout），供批量与插件消费',
].join('\n');

/** 参数错误：原样打到 stderr，进程以退出码 2 结束。 */
class UsageError extends Error {}

type ParsedArgs = {
  inputPath: string;
  outputPath: string;
  options: CutoutOptions;
  json: boolean;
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
    } else if (arg === '--no-decontaminate') {
      options.decontaminate = false;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('--')) {
      throw new UsageError(`参数错误：未知参数 ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== 2) {
    throw new UsageError(`参数错误：需要 1 张输入图和 1 个输出路径，收到 ${positional.length} 个`);
  }

  return { inputPath: positional[0], outputPath: positional[1], options, json };
}

/**
 * `--json` 的文档形状：核心报告平铺，加上壳负责的输入/输出路径。
 *
 * 字段名与含义是给批量与插件消费的公开契约（tests/cli-json.test.ts 钉住形状），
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

/** 薄壳：文件 → RGBA → 核心 → PNG → 文件。算法一行也不在这一层。 */
export async function cutoutFile(
  inputPath: string,
  outputPath: string,
  options: CutoutOptions = {},
): Promise<CutoutOutcome> {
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

  const png = await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 4 },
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
    const outcome = await cutoutFile(parsed.inputPath, parsed.outputPath, parsed.options);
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
