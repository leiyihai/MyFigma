import type { CutoutOptions, RgbaImage } from './types.ts';
import type { BackgroundEstimate } from './background.ts';
import {
  colorDistance,
  DEFAULT_RING_WIDTH,
  DEFAULT_TOLERANCE,
  estimateBackground,
} from './background.ts';

export type MaskResult = {
  /** 每个像素 0–1 的覆盖度；本轮只有 0 与 1，但形状已按软蒙版预留。 */
  mask: Float32Array;
  background: BackgroundEstimate;
  foregroundRatio: number;
  /** 有前景像素落在画布最外圈。 */
  subjectTouchesBorder: boolean;
};

/**
 * 认背景：最外 1px 边框上通过背景检验的像素作种子，4 连通泛洪。
 *
 * "与画布边框连通"是背景的充分必要条件，因此主体内部与背景同色的区域
 * （白填充、白标签、白高光）不会被挖掉——保洞是这一步的副产品。
 */
export function buildMask(source: RgbaImage, options: CutoutOptions = {}): MaskResult {
  const { width, height } = source;
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const ringWidth = options.ringWidth ?? DEFAULT_RING_WIDTH;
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

  for (let x = 0; x < width; x += 1) {
    trySeed(x, 0);
    trySeed(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    trySeed(0, y);
    trySeed(width - 1, y);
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

  const mask = new Float32Array(total);
  let foreground = 0;
  for (let pixel = 0; pixel < total; pixel += 1) {
    if (isBackground[pixel] === 0) {
      mask[pixel] = 1;
      foreground += 1;
    }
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
  };
}
