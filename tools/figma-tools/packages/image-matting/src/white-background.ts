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

import { validateImageSize, validateRgbaLength } from './validate.js';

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
 * 最外几像素一律当作导出伪影（深色描边、1px 灰框）并按背景处理。
 *
 * 游戏 UI 截图常见整幅图外圈压了一圈 1px 深色边框：它不是主体，但会把采样环的
 * 背景估计拉暗、又不满足容差，导致白底扣不掉、内容包围盒永远是整幅画布。
 * 这条判据与 {@link WHITE_BG_ERODE} 一致——收边本来就会内切 1px——所以主体贴边的图
 * 只多失去这一圈。
 */
const WHITE_BG_ARTIFACT_RING = 1;

/**
 * 均匀白底判定允许的离群环像素比例：1px 伪影带占 3px 环约三分之一，
 * 阈值取 60% 以容下它，同时仍拒绝大面积渐变或彩底。
 */
const WHITE_BG_UNIFORM_SHARE = 0.6;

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

type RingSample = { r: number; g: number; b: number; luma: number };

/**
 * 采样环上去暗后的像素：先按亮度升序，丢掉最暗的 {@link DARK_TRIM_RATIO}。
 * 背景估计与均匀白底判定共用这一条规则，避免两处采样漂移。
 */
function trimmedRingSamples(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): RingSample[] {
  const samples = ringPixelIndices(width, height, WHITE_BG_RING_WIDTH).map((pixel) => {
    const offset = pixel * 4;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    return { r, g, b, luma: luminance(r, g, b) };
  });
  const sorted = [...samples].sort((a, b) => a.luma - b.luma);
  return sorted.slice(Math.floor(sorted.length * DARK_TRIM_RATIO));
}

/** 已去暗环像素的逐通道精确均值；调用方自己决定是否四舍五入。 */
function ringMean(samples: readonly RingSample[]): { r: number; g: number; b: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  for (const sample of samples) {
    r += sample.r;
    g += sample.g;
    b += sample.b;
  }
  return { r: r / samples.length, g: g / samples.length, b: b / samples.length };
}

/**
 * 环像素的稳健均值：先用去暗后的均值做起点，再按 {@link WHITE_BG_TOLERANCE} 做两轮
 * 内点重估，把最外 1px 的深色伪影带与零散深色像素剔掉。
 *
 * 伪影带约占 3px 环的三分之一，超过 {@link DARK_TRIM_RATIO} 的修剪量；只靠修剪会把
 * 背景估计拉暗十几个色阶，白底像素随即超出容差、泛洪播不下种子。
 */
function robustRingMean(samples: readonly RingSample[]): { r: number; g: number; b: number } {
  let mean = ringMean(samples);
  for (let pass = 0; pass < 2; pass += 1) {
    const inliers = samples.filter(sample => colorDistanceFromMean(sample, mean) <= WHITE_BG_TOLERANCE);
    if (inliers.length === 0 || inliers.length === samples.length) break;
    mean = ringMean(inliers);
  }
  return mean;
}

/**
 * 从最外 {@link WHITE_BG_RING_WIDTH} 像素的环上估背景色，跳过最外
 * {@link WHITE_BG_ARTIFACT_RING} 像素的伪影带。
 *
 * 先按亮度裁掉最暗的四分之一（贴边的深色主体不会污染估计），再对剩下的环像素取均值；
 * 然后按 {@link WHITE_BG_TOLERANCE} 做一轮内点重估，把残余的深色环像素剔掉。
 * 亮的一侧才是背景。
 */
export function estimateWhiteBackground(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): WhiteBackgroundColor {
  validateImageSize(width, height);
  validateRgbaLength(data, width, height);

  const mean = robustRingMean(trimmedRingSamples(data, width, height));
  return {
    r: Math.round(mean.r),
    g: Math.round(mean.g),
    b: Math.round(mean.b)
  };
}

/**
 * 判断四边窄带是不是「均匀白底」，供图标拆分决定能否直接按白底反解抠图。
 *
 * 与背景估计使用同一条最外 {@link WHITE_BG_RING_WIDTH} 环、同样按亮度裁掉最暗 25%
 * （贴边的深色图标不会直接判失败），然后要求剩余环像素：
 *
 * 1. 逐通道均值都不低于 223/255（和自动判底的「白底」阈值一致）；
 * 2. 至少 {@link WHITE_BG_UNIFORM_SHARE} 的环像素与均值的逐通道差都不超过
 *    {@link WHITE_BG_TOLERANCE}。
 *
 * 允许少数环像素离群，是因为最外 1px 常带导出伪影（深色边框），它占 3px 环的
 * 三分之一左右；要求全部像素一致会把这类正常白底图误判成非白底。
 * 灰底、彩色底、明暗不均的底仍然返回 `false`；它只回答「像不像均匀白底」，
 * 不做抠图，也不保证抠图后一定没有残留。
 */
export function isUniformWhiteBackground(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  validateImageSize(width, height);
  validateRgbaLength(data, width, height);

  const keep = trimmedRingSamples(data, width, height);
  const mean = robustRingMean(keep);
  if (mean.r < WHITE_MEAN_MIN || mean.g < WHITE_MEAN_MIN || mean.b < WHITE_MEAN_MIN) return false;

  const inliers = keep.filter(sample => colorDistanceFromMean(sample, mean) <= WHITE_BG_TOLERANCE);
  return inliers.length / keep.length >= WHITE_BG_UNIFORM_SHARE;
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

/** 一个「点选去镂空」的点，按抠图原图的像素坐标给出。 */
export type MattingPoint = { x: number; y: number };

/**
 * 一个点选的结论：
 * - `filled`：该点通过背景判定，新增了一块封闭背景（会进入撤销历史）；
 * - `transparent`：该点已经是背景（外部背景或先前点掉的内洞），没有变化；
 * - `not-background`：颜色不符合现有白底判定，未改变任何像素；
 * - `outside`：坐标不是原图内的整数像素。
 */
export type WhiteBackgroundHoleOutcome = 'filled' | 'transparent' | 'not-background' | 'outside';

export type WhiteBackgroundHolesResult = {
  data: Uint8ClampedArray;
  outcomes: WhiteBackgroundHoleOutcome[];
};

/**
 * 白底抠图的共用主体：环上种子泛洪 →（可选）额外的点选种子 → 距离场 → 软边与反解。
 *
 * 额外种子按传入顺序逐个判定：已算作背景的点直接记 `transparent`；颜色不通过现有容差
 * 的记 `not-background`，不写入；通过的点作为新种子再泛洪，记 `filled`。额外种子只增加
 * 背景集合，不改动容差、颜色估计等任何常量，也不以点击颜色重新采样。
 */
function matteWhiteBackground(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  holes: readonly MattingPoint[]
): WhiteBackgroundHolesResult {
  validateImageSize(width, height);
  validateRgbaLength(data, width, height);

  const background = estimateWhiteBackground(data, width, height);
  const total = width * height;
  const isBackground = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const markBackground = (pixel: number): void => {
    isBackground[pixel] = 1;
    queue[tail] = pixel;
    tail += 1;
  };

  const trySeed = (x: number, y: number): void => {
    const pixel = y * width + x;
    if (isBackground[pixel] === 1) return;
    if (colorDistance(data, pixel * 4, background) > WHITE_BG_TOLERANCE) return;
    markBackground(pixel);
  };

  // 最外 {@link WHITE_BG_ARTIFACT_RING} 像素无条件算背景：它是导出伪影（1px 深色边框），
  // 不满足白底容差却贴着画布边，留着会让内容包围盒永远是整幅图、裁边失效。
  for (const pixel of ringPixelIndices(width, height, WHITE_BG_ARTIFACT_RING)) {
    if (isBackground[pixel] !== 1) markBackground(pixel);
  }

  // 其余种子取自整个采样环：环内像素仍与画布边框连通，从它们起步不改变判据，
  // 只是让泛洪有起点。
  for (const pixel of ringPixelIndices(width, height, WHITE_BG_RING_WIDTH)) {
    trySeed(pixel % width, (pixel - (pixel % width)) / width);
  }

  const drain = (): void => {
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
  };
  drain();

  const outcomes: WhiteBackgroundHoleOutcome[] = [];
  for (const hole of holes) {
    const x = hole.x;
    const y = hole.y;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
      outcomes.push('outside');
      continue;
    }
    const pixel = y * width + x;
    if (isBackground[pixel] === 1) {
      outcomes.push('transparent');
      continue;
    }
    if (colorDistance(data, pixel * 4, background) > WHITE_BG_TOLERANCE) {
      outcomes.push('not-background');
      continue;
    }
    trySeed(x, y);
    drain();
    outcomes.push('filled');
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
  return { data: output, outcomes };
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
  return matteWhiteBackground(data, width, height, []).data;
}

/**
 * 点选去镂空：在现有白底抠图结果上，把点到的封闭白区也当作背景。
 *
 * 每个点都要求通过现有背景判定（同一颜色估计、同一容差 24）：点到已透明处、点到主体
 * 颜色或点到原图外都不改像素。有效点按顺序加入背景种子，再走同一套 4 邻接泛洪、chamfer
 * 距离场、收边、软边与反解——所以只有被点的封闭白区及其内缘会与普通白底抠图不同；不选
 * 的白区、远离内缘的主体像素与不传点时的输出都逐字节保持不变。
 */
export function cutoutWhiteBackgroundWithHoles(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  holes: readonly MattingPoint[]
): WhiteBackgroundHolesResult {
  return matteWhiteBackground(data, width, height, holes);
}
