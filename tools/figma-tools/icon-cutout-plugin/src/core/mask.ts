import type { CutoutOptions, RgbaImage } from './types.ts';
import type { BackgroundEstimate } from './background.ts';
import {
  colorDistance,
  DEFAULT_RING_WIDTH,
  DEFAULT_TOLERANCE,
  estimateBackground,
  ringPixelIndices,
} from './background.ts';
import { ALPHA_FLOOR, DEFAULT_ERODE, DEFAULT_SOFTNESS } from './options.ts';

export type MaskResult = {
  /** 每个像素 0–1 的覆盖度；边缘是 0→1 的软过渡，不是二值。 */
  mask: Float32Array;
  background: BackgroundEstimate;
  foregroundRatio: number;
  /** 有前景像素落在画布最外圈。 */
  subjectTouchesBorder: boolean;
  /**
   * 每个像素到最近背景像素的距离（像素），背景像素为 0。
   *
   * 报告里的边缘异常度要用**默认蒙版**（收边 0、默认软边）来量，
   * 不能跟着用户传的收边/软边走——否则同一张图换个收边值置信度就变了。
   * 暴露距离场让上层不必重跑一遍距离变换。
   */
  distance: Float32Array;
};

const SQRT2 = Math.SQRT2;

/**
 * 到最近背景像素的距离（像素）。背景像素自己记 0；碰不到任何背景的像素记 Infinity。
 *
 * 两遍扫描的 chamfer 近似欧氏变换：正向吃上/左/左上/右上，反向吃下/右/右下/左下，
 * 正交步 1、对角步 √2。O(n)、不排序、不做精确 EDT。
 */
export function distanceToBackground(
  isBackground: Uint8Array,
  width: number,
  height: number,
): Float32Array {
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

/**
 * 软蒙版的单个像素：`α = clamp((d - 收边) / 软边宽度, 0, 1)`。
 *
 * 收边不是独立的一步，就是分子里减掉的那一项；0.5 的步进因此可以连续生效。
 * 小于 {@link ALPHA_FLOOR} 的覆盖度压到 0，输出里不出现 (0, 0.15) 的 α。
 */
export function softAlpha(distance: number, erode: number, softness: number): number {
  const raw = (distance - erode) / softness;
  const alpha = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
  return alpha < ALPHA_FLOOR ? 0 : alpha;
}

/**
 * 认背景：采样环上通过背景检验的像素作种子，4 连通泛洪。
 *
 * "与画布边框连通"是背景的充分必要条件，因此主体内部与背景同色的区域
 * （白填充、白标签、白高光）不会被挖掉——保洞是这一步的副产品。
 *
 * 种子取自**整个采样环**（默认最外 3 像素），而不只是最外 1 像素：源图若有一圈
 * 略暗的边框，最外 1 像素可能一个都过不了背景检验，泛洪就整片不启动，
 * 整张图会被当成前景（foregroundRatio = 1）。环内的像素仍是"与画布边框连通"的，
 * 从它们起步不改变判据，只是让泛洪有起点。
 *
 * 蒙版在泛洪结果上做距离变换，再按软边公式生成 0–1 覆盖度；收边就是公式里的减法项。
 */
export function buildMask(source: RgbaImage, options: CutoutOptions = {}): MaskResult {
  const { width, height } = source;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const ringWidth = options.ringWidth ?? DEFAULT_RING_WIDTH;
  const erode = options.erode ?? DEFAULT_ERODE;
  const softness = options.softness ?? DEFAULT_SOFTNESS;
  if (!Number.isFinite(erode) || erode < 0) {
    throw new RangeError(`收边量必须是不小于 0 的有限数值，收到 ${erode}`);
  }
  if (!Number.isFinite(softness) || softness <= 0) {
    throw new RangeError(`软边宽度必须是大于 0 的有限数值，收到 ${softness}`);
  }
  const background = estimateBackground(source, ringWidth, tolerance);

  const total = width * height;
  const isBackground = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (x: number, y: number): void => {
    const pixel = y * width + x;
    if (isBackground[pixel] === 1) return;
    if (colorDistance(source.data, pixel * 4, background.color) > tolerance) return;
    isBackground[pixel] = 1;
    queue[tail] = pixel;
    tail += 1;
  };

  // 种子取自整个采样环，而不只是最外 1 像素。用 ringPixelIndices 而不是自己写一圈，
  // 保证"背景估计用的环"与"泛洪播种的环"永远是同一个范围。
  for (const pixel of ringPixelIndices(width, height, ringWidth)) {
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

  const mask = new Float32Array(total);
  let foreground = 0;
  for (let pixel = 0; pixel < total; pixel += 1) {
    const alpha = softAlpha(distance[pixel], erode, softness);
    mask[pixel] = alpha;
    if (alpha > 0) foreground += 1;
  }

  let subjectTouchesBorder = false;
  for (let x = 0; x < width && !subjectTouchesBorder; x += 1) {
    subjectTouchesBorder = isBackground[x] === 0 || isBackground[(height - 1) * width + x] === 0;
  }
  for (let y = 0; y < height && !subjectTouchesBorder; y += 1) {
    subjectTouchesBorder = isBackground[y * width] === 0 || isBackground[y * width + width - 1] === 0;
  }

  return {
    mask,
    background,
    foregroundRatio: total === 0 ? 0 : foreground / total,
    subjectTouchesBorder,
    distance,
  };
}
