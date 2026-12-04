import type { BackgroundColor, RgbaImage } from './types.ts';

/** 默认容差：逐通道最大差。 */
export const DEFAULT_TOLERANCE = 24;

/** 默认采样环宽度：只取最外 3 像素。绝不用"图像尺寸的百分比"取带。 */
export const DEFAULT_RING_WIDTH = 3;

/** 判"背景是不是浅色"用的环宽度：spec 写死最外 2 像素。 */
export const BORDER_LUMA_RING_WIDTH = 2;

/**
 * 背景亮度下限：最外 {@link BORDER_LUMA_RING_WIDTH} 像素环的**亮度中位数**低于它，
 * 就判"背景不是浅色、不支持"。200 是 spec 里的实测量级。
 */
export const MIN_BACKGROUND_LUMA = 200;

/** 环上最暗的这一比例被当成"可能被主体污染"的像素丢掉，余下的取均值。 */
const DARK_TRIM_RATIO = 0.25;

export type BackgroundEstimate = {
  color: BackgroundColor;
  /**
   * 环上落在估计背景容差内的像素占比，即**背景一致度**。
   *
   * 注意它只是置信度的两个乘数之一：置信度 = 一致度 × (1 − 边缘异常度)。
   */
  consistency: number;
  /**
   * 最外 {@link BORDER_LUMA_RING_WIDTH} 像素环的亮度**中位数**。
   *
   * 为什么是中位数、为什么是 2px：Image 331 的图标离画布边只有约 30px，
   * 按尺寸百分比取深带会把主体算进背景（实测 3%（61px）带均值只有 190）。
   * 最外 2px 环仍是纯背景，中位数 253.7——用深带会把它误判成深色背景。
   */
  borderLuminance: number;
};

/** 环上像素的索引（行优先的像素序号，不是字节序号）。 */
export function ringPixelIndices(width: number, height: number, ringWidth: number): number[] {
  const ring = Math.max(1, Math.min(ringWidth, Math.ceil(Math.min(width, height) / 2)));
  const indices: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const onRow = y < ring || y >= height - ring;
    if (onRow) {
      for (let x = 0; x < width; x += 1) indices.push(y * width + x);
    } else {
      for (let x = 0; x < ring; x += 1) indices.push(y * width + x);
      for (let x = width - ring; x < width; x += 1) indices.push(y * width + x);
    }
  }
  return indices;
}

export function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** 最外 `ringWidth` 像素环的亮度中位数。 */
export function medianRingLuminance(source: RgbaImage, ringWidth: number): number {
  const indices = ringPixelIndices(source.width, source.height, ringWidth);
  if (indices.length === 0) return 0;
  const values = indices
    .map((pixel) => {
      const offset = pixel * 4;
      return luminance(source.data[offset], source.data[offset + 1], source.data[offset + 2]);
    })
    .sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

/** 逐通道最大差：一个像素离估计背景有多远。 */
export function colorDistance(
  data: Uint8Array,
  byteOffset: number,
  background: BackgroundColor,
): number {
  return Math.max(
    Math.abs(data[byteOffset] - background.r),
    Math.abs(data[byteOffset + 1] - background.g),
    Math.abs(data[byteOffset + 2] - background.b),
  );
}

/**
 * 从最外 `ringWidth` 像素的环上估背景色。
 *
 * 先按亮度裁掉最暗的四分之一（贴边的深色主体不会污染估计），再对剩下的环像素取均值。
 * 这是"高分位/众数而非简单中位数"的实现：亮的一侧才是背景。
 */
export function estimateBackground(
  source: RgbaImage,
  ringWidth: number = DEFAULT_RING_WIDTH,
  tolerance: number = DEFAULT_TOLERANCE,
): BackgroundEstimate {
  const indices = ringPixelIndices(source.width, source.height, ringWidth);
  const samples = indices.map((pixel) => {
    const offset = pixel * 4;
    const r = source.data[offset];
    const g = source.data[offset + 1];
    const b = source.data[offset + 2];
    return { r, g, b, luma: luminance(r, g, b) };
  });

  const sorted = [...samples].sort((a, b) => a.luma - b.luma);
  const keep = sorted.slice(Math.floor(sorted.length * DARK_TRIM_RATIO));

  let r = 0;
  let g = 0;
  let b = 0;
  for (const sample of keep) {
    r += sample.r;
    g += sample.g;
    b += sample.b;
  }
  const color: BackgroundColor = {
    r: Math.round(r / keep.length),
    g: Math.round(g / keep.length),
    b: Math.round(b / keep.length),
  };

  let inside = 0;
  for (const sample of samples) {
    const distance = Math.max(
      Math.abs(sample.r - color.r),
      Math.abs(sample.g - color.g),
      Math.abs(sample.b - color.b),
    );
    if (distance <= tolerance) inside += 1;
  }

  return {
    color,
    consistency: samples.length === 0 ? 0 : inside / samples.length,
    borderLuminance: medianRingLuminance(source, BORDER_LUMA_RING_WIDTH),
  };
}
