/**
 * 白底抠图（泛洪保洞）纯像素核心。
 *
 * 移植自 `icon-cutout-plugin/src/core` 的自动模式，只保留白底图标需要的部分：
 * 估计背景（最外 3px 环、丢弃最暗 25%、逐通道容差 24）→ 从边框 4 邻接泛洪标记背景
 * → 两遍 chamfer 距离场 → `alpha = clamp((d - erode) / softness, 0, 1)` → 反解颜色
 * `F = (C - (1-a)B) / a` → 8 位 RGBA。
 *
 * "与画布边框连通"是背景的判据，所以被黑色描边围住、不与边框连通的内部白色会保留
 * （保洞）。本模块不依赖 DOM、Canvas 或 Figma，输入输出都是直通（非预乘）RGBA8，
 * 行优先，长度等于 `width * height * 4`；插件 UI 只负责解码和编码。
 *
 * 与 icon-cutout 的差异只在入口与守卫：不保留手动模式、去污染开关、置信度报告，
 * 也不处理多图片填充图层；固定使用下面的产品常量。
 */

/** 背景采样环宽度（像素）：只取最外这一圈。 */
export const WHITE_BG_RING_WIDTH = 3;

/** 容差：与估计背景色逐通道最大差不超过此值仍判为背景。 */
export const WHITE_BG_TOLERANCE = 24;

/** 收边（源图像素）：把蒙版向内切掉多少像素。 */
export const WHITE_BG_ERODE = 1;

/** 软边宽度（源图像素）：α 从 0 到 1 的过渡长度。 */
export const WHITE_BG_SOFTNESS = 1.2;

/** 覆盖度下限：α 低于这个值的像素直接压到 0，输出里不出现 (0, 0.15) 的 α。 */
export const WHITE_BG_ALPHA_FLOOR = 0.15;

/** 环上最暗的这一比例被当成"可能被主体污染"的像素丢掉，余下的取均值。 */
const DARK_TRIM_RATIO = 0.25;

/** 「白底」的逐通道均值下限，与自动判底的 223/255 阈值一致。 */
const WHITE_MEAN_MIN = 223;

/**
 * 落地成 8-bit 时低于这个字节值的一律写 0。
 *
 * 蒙版本身已经把 < 0.15 压成 0；这里再多一道，是因为 α=0.15 取整后会落到 38
 * （≈0.149），不挡住的话输出里就出现了 (0, 0.15) 区间的 α。
 */
const ALPHA_FLOOR_BYTE = Math.ceil(WHITE_BG_ALPHA_FLOOR * 255);

const SQRT2 = Math.SQRT2;

/** 估计出的背景色，sRGB 直通，不做色彩管理。 */
export type WhiteBackgroundColor = {
  r: number;
  g: number;
  b: number;
};

function validateSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('图片尺寸必须为正整数。');
  }
}

function validateLength(data: Uint8Array | Uint8ClampedArray, width: number, height: number): void {
  if (data.length !== width * height * 4) {
    throw new RangeError('RGBA 数据长度与图片尺寸不匹配。');
  }
}

/** 采样环上像素的索引（行优先的像素序号，不是字节序号）。 */
function ringPixelIndices(width: number, height: number, ringWidth: number): number[] {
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

function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** 逐通道最大差：一个像素离估计背景有多远。 */
function colorDistance(
  data: Uint8Array | Uint8ClampedArray,
  byteOffset: number,
  background: WhiteBackgroundColor
): number {
  return Math.max(
    Math.abs(data[byteOffset] - background.r),
    Math.abs(data[byteOffset + 1] - background.g),
    Math.abs(data[byteOffset + 2] - background.b)
  );
}

/**
 * 从最外 {@link WHITE_BG_RING_WIDTH} 像素的环上估背景色。
 *
 * 先按亮度裁掉最暗的四分之一（贴边的深色主体不会污染估计），再对剩下的环像素取均值：
 * 亮的一侧才是背景。
 */
export function estimateWhiteBackground(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): WhiteBackgroundColor {
  validateSize(width, height);
  validateLength(data, width, height);

  const samples = ringPixelIndices(width, height, WHITE_BG_RING_WIDTH).map((pixel) => {
    const offset = pixel * 4;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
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
  return {
    r: Math.round(r / keep.length),
    g: Math.round(g / keep.length),
    b: Math.round(b / keep.length)
  };
}

/**
 * 判断四边窄带是不是「均匀白底」，供图标拆分决定能否直接按白底反解抠图。
 *
 * 与背景估计使用同一条最外 {@link WHITE_BG_RING_WIDTH} 环、同样按亮度裁掉最暗 25%
 * （贴边的深色图标不会直接判失败），然后要求剩余环像素：
 *
 * 1. 逐通道均值都不低于 223/255（和自动判底的「白底」阈值一致）；
 * 2. 每个像素与均值的逐通道差都不超过 {@link WHITE_BG_TOLERANCE}。
 *
 * 灰底、彩色底、明暗不均的底都返回 `false`；它只回答「像不像均匀白底」，
 * 不做抠图，也不保证抠图后一定没有残留。
 */
export function isUniformWhiteBackground(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  validateSize(width, height);
  validateLength(data, width, height);

  const samples = ringPixelIndices(width, height, WHITE_BG_RING_WIDTH).map((pixel) => {
    const offset = pixel * 4;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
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
  const mean = { r: r / keep.length, g: g / keep.length, b: b / keep.length };
  if (mean.r < WHITE_MEAN_MIN || mean.g < WHITE_MEAN_MIN || mean.b < WHITE_MEAN_MIN) return false;

  return keep.every(sample => colorDistanceFromMean(sample, mean) <= WHITE_BG_TOLERANCE);
}

/** 环像素与均值的逐通道最大差；采样时已经拿到 RGB，不再回读字节。 */
function colorDistanceFromMean(
  sample: { r: number; g: number; b: number },
  mean: { r: number; g: number; b: number }
): number {
  return Math.max(
    Math.abs(sample.r - mean.r),
    Math.abs(sample.g - mean.g),
    Math.abs(sample.b - mean.b)
  );
}

/**
 * 到最近背景像素的距离（像素）。背景像素自己记 0；碰不到任何背景的像素记 Infinity。
 *
 * 两遍扫描的 chamfer 近似欧氏变换：正向吃上/左/左上/右上，反向吃下/右/右下/左下，
 * 正交步 1、对角步 √2。O(n)、不排序、不做精确 EDT。
 */
function distanceToBackground(isBackground: Uint8Array, width: number, height: number): Float32Array {
  const distance = new Float32Array(width * height);
  for (let pixel = 0; pixel < distance.length; pixel += 1) {
    distance[pixel] = isBackground[pixel] === 1 ? 0 : Number.POSITIVE_INFINITY;
  }

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const pixel = row + x;
      if (distance[pixel] === 0) continue;
      let best = distance[pixel];
      if (y > 0) {
        const above = pixel - width;
        const up = distance[above] + 1;
        if (up < best) best = up;
        if (x > 0) {
          const upLeft = distance[above - 1] + SQRT2;
          if (upLeft < best) best = upLeft;
        }
        if (x < width - 1) {
          const upRight = distance[above + 1] + SQRT2;
          if (upRight < best) best = upRight;
        }
      }
      if (x > 0) {
        const left = distance[pixel - 1] + 1;
        if (left < best) best = left;
      }
      distance[pixel] = best;
    }
  }

  for (let y = height - 1; y >= 0; y -= 1) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x -= 1) {
      const pixel = row + x;
      if (distance[pixel] === 0) continue;
      let best = distance[pixel];
      if (y < height - 1) {
        const below = pixel + width;
        const down = distance[below] + 1;
        if (down < best) best = down;
        if (x > 0) {
          const downLeft = distance[below - 1] + SQRT2;
          if (downLeft < best) best = downLeft;
        }
        if (x < width - 1) {
          const downRight = distance[below + 1] + SQRT2;
          if (downRight < best) best = downRight;
        }
      }
      if (x < width - 1) {
        const right = distance[pixel + 1] + 1;
        if (right < best) best = right;
      }
      distance[pixel] = best;
    }
  }

  return distance;
}

/** `α = clamp((d - 收边) / 软边宽度, 0, 1)`，低于覆盖度下限的压到 0。 */
function softAlpha(distance: number): number {
  const raw = (distance - WHITE_BG_ERODE) / WHITE_BG_SOFTNESS;
  const alpha = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
  return alpha < WHITE_BG_ALPHA_FLOOR ? 0 : alpha;
}

/** 去污染反算：`F = (C - (1-α)·B) / α`，夹到 0–255 并四舍五入。 */
function unmix(channel: number, coverage: number, background: number): number {
  const value = Math.round((channel - (1 - coverage) * background) / coverage);
  return value <= 0 ? 0 : value >= 255 ? 255 : value;
}

/**
 * 对整张白底 RGBA8 图片做一次抠图，返回同尺寸的直通 RGBA8。
 *
 * 泛洪只从采样环上通过背景检验的像素起步，再 4 邻接扩散：与画布边框连通的浅色区域
 * 成为背景；被前景围住、与边框不连通的同色区域不是背景，因此内部白色保留。
 * 边缘按距离场给 0–1 覆盖度并按反解后的前景色写入 8 位字节。
 */
export function cutoutWhiteBackground(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  validateSize(width, height);
  validateLength(data, width, height);

  const background = estimateWhiteBackground(data, width, height);
  const total = width * height;
  const isBackground = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (x: number, y: number): void => {
    const pixel = y * width + x;
    if (isBackground[pixel] === 1) return;
    if (colorDistance(data, pixel * 4, background) > WHITE_BG_TOLERANCE) return;
    isBackground[pixel] = 1;
    queue[tail] = pixel;
    tail += 1;
  };

  // 种子取自整个采样环，而不只是最外 1 像素：源图若有一圈略暗的边框，最外 1 像素
  // 可能一个都过不了背景检验，泛洪就整片不启动。环内像素仍与画布边框连通，
  // 从它们起步不改变判据，只是让泛洪有起点。
  for (const pixel of ringPixelIndices(width, height, WHITE_BG_RING_WIDTH)) {
    trySeed(pixel % width, (pixel - (pixel % width)) / width);
  }

  while (head < tail) {
    const pixel = queue[head];
    head += 1;
    const x = pixel % width;
    const y = (pixel - x) / width;

    if (x > 0) trySeed(x - 1, y);
    if (x < width - 1) trySeed(x + 1, y);
    if (y > 0) trySeed(x, y - 1);
    if (y < height - 1) trySeed(x, y + 1);
  }

  const distance = distanceToBackground(isBackground, width, height);
  // 蒙版按 float32 存放，与 icon-cutout 的落点一致：后续量化用同一个 32 位值。
  const mask = new Float32Array(total);
  for (let pixel = 0; pixel < total; pixel += 1) mask[pixel] = softAlpha(distance[pixel]);

  const output = new Uint8ClampedArray(total * 4);
  for (let pixel = 0; pixel < total; pixel += 1) {
    const offset = pixel * 4;
    const quantized = Math.round(mask[pixel] * 255);
    const alpha = quantized > 0 && quantized < ALPHA_FLOOR_BYTE ? 0 : quantized;

    if (alpha > 0 && alpha < 255) {
      // 用落地后的 α 反算，保证"输出按这个 α 合成回背景"能复现源图颜色。
      const coverage = alpha / 255;
      output[offset] = unmix(data[offset], coverage, background.r);
      output[offset + 1] = unmix(data[offset + 1], coverage, background.g);
      output[offset + 2] = unmix(data[offset + 2], coverage, background.b);
    } else {
      output[offset] = data[offset];
      output[offset + 1] = data[offset + 1];
      output[offset + 2] = data[offset + 2];
    }

    output[offset + 3] = alpha;
  }
  return output;
}
