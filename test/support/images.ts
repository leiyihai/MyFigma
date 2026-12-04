import sharp from 'sharp';

import type { RgbaImage } from '../../src/core/types.ts';

/** 解码任意输入格式 → RGBA8 字节。测试与命令行共用这一种解码口径。 */
export async function readRgba(path: string): Promise<RgbaImage> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}
