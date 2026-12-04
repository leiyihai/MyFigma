#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

import { core } from './core/index.ts';
import type { CutoutOptions, RgbaImage } from './core/types.ts';
import {
  DEFAULT_ERODE,
  ERODE_MAX,
  ERODE_MIN,
  ERODE_STEP,
  isErodeStepAligned,
} from './core/options.ts';

const USAGE = [
  '用法：cutout <输入图> <输出.png> [--erode <0–32，0.5 步进>] [--softness <像素>] [--no-decontaminate]',
  `  --erode            收边：把蒙版向内切掉多少源图像素（${ERODE_MIN}–${ERODE_MAX}，${ERODE_STEP} 步进），默认 ${DEFAULT_ERODE}`,
  '  --softness         软边宽度：α 从 0 到 1 的过渡长度（像素），默认 1.2',
  '  --no-decontaminate 关掉去污染（默认开；只用于对照实验）',
].join('\n');

/** 参数错误：原样打到 stderr，进程以退出码 2 结束。 */
class UsageError extends Error {}

type ParsedArgs = {
  inputPath: string;
  outputPath: string;
  options: CutoutOptions;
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
    } else if (arg.startsWith('--')) {
      throw new UsageError(`参数错误：未知参数 ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== 2) {
    throw new UsageError(`参数错误：需要 1 张输入图和 1 个输出路径，收到 ${positional.length} 个`);
  }

  return { inputPath: positional[0], outputPath: positional[1], options };
}

/** 薄壳：文件 → RGBA → 核心 → PNG → 文件。算法一行也不在这一层。 */
export async function cutoutFile(
  inputPath: string,
  outputPath: string,
  options: CutoutOptions = {},
): Promise<void> {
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

  const png = await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();

  await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await writeFile(outputPath, png);

  const confidence = Math.round(report.confidence * 100);
  const knobs = [
    options.erode ? `收边 ${options.erode}px` : '',
    options.decontaminate === false ? '去污染关' : '',
  ]
    .filter(Boolean)
    .map((knob) => `  ${knob}`)
    .join('');
  console.log(
    `${path.basename(inputPath)} → ${path.basename(outputPath)}  前景 ${(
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
    await cutoutFile(parsed.inputPath, parsed.outputPath, parsed.options);
    return 0;
  } catch (error) {
    console.error(`cutout 失败：${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
