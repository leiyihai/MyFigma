import type { RgbaImage } from '../core/types.ts';

/**
 * 黄金语料的指标口径。
 *
 * 这些定义是回归闸门的量尺，不是"顺手写的辅助函数"：换一种口径就会得到另一组数，
 * 也就没法和 spec 里既定的量级对齐了。来源是 `research/edge-analysis/analyze.py`
 * 的 `band_stats`（那次实测得出「翻车样本边界带亮度 129–179、正常样本 2–50」）。
 */

const OPAQUE_THRESHOLD = 127;

/** 亮像素判定：三个通道都亮过这个值才算"白"（灰边不算）。 */
const BRIGHT_CHANNEL = 230;

/**
 * 边界带：不透明像素（α>127）里，4 邻域中存在**完全透明**（α=0）像素的那些。
 */
export function boundaryBand(image: RgbaImage): Uint8Array {
  const { width, height } = image;
  const band = new Uint8Array(width * height);
  const alphaAt = (x: number, y: number): number => image.data[(y * width + x) * 4 + 3];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alphaAt(x, y) <= OPAQUE_THRESHOLD) continue;
      const touchesTransparent =
        (x > 0 && alphaAt(x - 1, y) === 0) ||
        (x < width - 1 && alphaAt(x + 1, y) === 0) ||
        (y > 0 && alphaAt(x, y - 1) === 0) ||
        (y < height - 1 && alphaAt(x, y + 1) === 0);
      if (touchesTransparent) band[y * width + x] = 1;
    }
  }
  return band;
}

export type BandStats = {
  /** 带里的像素数；0 表示这张图没有可量的边界带。 */
  count: number;
  /** 带内像素 R/G/B 均值的平均，0–255。 */
  luminance: number;
  /** 带内"亮像素"占比，0–1。 */
  brightRatio: number;
};

/** 在给定的边界带上量亮度均值与亮像素占比。 */
export function bandStats(image: RgbaImage, band: Uint8Array): BandStats {
  let count = 0;
  let luminance = 0;
  let bright = 0;
  for (let pixel = 0; pixel < band.length; pixel += 1) {
    if (!band[pixel]) continue;
    const offset = pixel * 4;
    const r = image.data[offset];
    const g = image.data[offset + 1];
    const b = image.data[offset + 2];
    count += 1;
    luminance += (r + g + b) / 3;
    if (Math.min(r, g, b) > BRIGHT_CHANNEL) bright += 1;
  }
  return {
    count,
    luminance: count === 0 ? 0 : luminance / count,
    brightRatio: count === 0 ? 0 : bright / count,
  };
}

/** 平均绝对蒙版误差：逐像素 |α − α期望| 的均值，归一化到 0–1（8-bit α 先除以 255）。 */
export function alphaMae(actual: RgbaImage, expected: RgbaImage): number {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(
      `尺寸不一致：实际 ${actual.width}×${actual.height}，期望 ${expected.width}×${expected.height}`,
    );
  }
  let sum = 0;
  const pixels = actual.width * actual.height;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    sum += Math.abs(actual.data[pixel * 4 + 3] - expected.data[pixel * 4 + 3]);
  }
  return sum / (pixels * 255);
}

function binaryAt(image: RgbaImage, pixel: number): boolean {
  return image.data[pixel * 4 + 3] > OPAQUE_THRESHOLD;
}

/** 两张图二值蒙版的交并比；用于"蒙版形状离正常图多近"的验收。 */
export function binaryIoU(actual: RgbaImage, expected: RgbaImage): number {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(
      `尺寸不一致：实际 ${actual.width}×${actual.height}，期望 ${expected.width}×${expected.height}`,
    );
  }
  let intersection = 0;
  let union = 0;
  for (let pixel = 0; pixel < actual.width * actual.height; pixel += 1) {
    const a = binaryAt(actual, pixel);
    const e = binaryAt(expected, pixel);
    if (a && e) intersection += 1;
    if (a || e) union += 1;
  }
  return union === 0 ? 1 : intersection / union;
}
