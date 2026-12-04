/**
 * 图片文件的解码/编码（壳层）：sharp 只出现在这里。
 *
 * 算法核心不许依赖 sharp（`test/plugin-boundary.test.ts` 盯着 `src/core`），
 * 插件主线程也没有 canvas——所以"字节 ↔ RGBA"这件事收成一个共享模块，
 * 命令行、批量、闸门、测试替身都走同一份实现，口径不会各自漂移。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import sharp from 'sharp';

import type { RgbaImage } from '../core/types.ts';

/** 图片字节 → RGBA8（按文件内容解码，不看扩展名；带 alpha 通道）。 */
export async function decodeRgba(bytes: Uint8Array): Promise<RgbaImage> {
  const { data, info } = await sharp(bytes, { failOn: 'error' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/** 图片文件 → RGBA8。 */
export async function readRgbaFile(file: string): Promise<RgbaImage> {
  return decodeRgba(await readFile(file));
}

/** RGBA8 → 8-bit RGBA PNG 字节（压缩级别拉满，产物可复现）。 */
export async function encodePng(image: RgbaImage): Promise<Uint8Array> {
  const png = await sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return new Uint8Array(png);
}

/** 写 PNG 文件：目录不存在就建，输入永远是别的路径（调用方负责不覆盖输入）。 */
export async function writePngFile(target: string, image: RgbaImage): Promise<void> {
  const png = await encodePng(image);
  await mkdir(path.dirname(path.resolve(target)), { recursive: true });
  await writeFile(target, png);
}
