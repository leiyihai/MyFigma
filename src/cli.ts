#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

import { core } from './core/index.ts';
import type { RgbaImage } from './core/types.ts';

const USAGE = '用法：cutout <输入图> <输出.png>';

/** 薄壳：文件 → RGBA → 核心 → PNG → 文件。算法一行也不在这一层。 */
export async function cutoutFile(inputPath: string, outputPath: string): Promise<void> {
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

  const { image, report } = core(source);

  const png = await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();

  await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await writeFile(outputPath, png);

  const confidence = Math.round(report.confidence * 100);
  console.log(
    `${path.basename(inputPath)} → ${path.basename(outputPath)}  前景 ${(
      report.foregroundRatio * 100
    ).toFixed(1)}%  置信度 ${confidence}%`,
  );
  if (report.warnings.length > 0) {
    console.warn(`警告：${report.warnings.join('、')}`);
  }
}

export async function main(argv: string[]): Promise<number> {
  if (argv.length !== 2) {
    console.error(USAGE);
    return 2;
  }
  try {
    await cutoutFile(argv[0], argv[1]);
    return 0;
  } catch (error) {
    console.error(`cutout 失败：${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
