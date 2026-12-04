import type { RgbaImage } from '../../src/core/types.ts';
import { readRgbaFile } from '../../src/io/image.ts';

/** 解码任意输入格式 → RGBA8 字节。与命令行、批量、闸门共用 `src/io/image.ts` 的实现。 */
export async function readRgba(path: string): Promise<RgbaImage> {
  return readRgbaFile(path);
}
