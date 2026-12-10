/**
 * 图标副本纯像素核心。技能裁切沿用 #56 规则。
 *
 * 规则对齐 ArtistToolkit `tools/icon_export/core.py` 的 `crop_icon`：
 * - `square`：以最小边为基准撑满目标边长，再放大 {@link ICON_TILE_FIT_SCALE} 倍，
 *   中心裁出正方形，消除裁切边缘的少量镂空；
 * - `circle` / `rounded`：先按方形规则取内容，再叠 4 倍超采样蒙版（圆或圆角），
 *   圆角半径默认 14%，限制在 1%–50%。
 *
 * 规格只要求方形／圆形／圆角；`original`（原比例）分支不在规格内，已删除。
 * 重采样按通道独立做 Lanczos3（与 Pillow 的 RGBA 缩放一致，不做预乘），
 * 保证透明边缘的半透明像素不因预乘被压暗。本模块不依赖 DOM、Canvas 或 Figma。
 */

import { contentBounds, CONTENT_ALPHA_THRESHOLD } from './content-bounds.js';

/** 默认统一尺寸边长。 */
export const ICON_TILE_DEFAULT_SIZE = 128;
/** 默认圆角比例（圆角半径 = 边长 × 该比例）。 */
export const ICON_TILE_DEFAULT_CORNER_RATIO = 0.14;
/** 圆角比例下限：小于 1% 的圆角没有意义。 */
export const ICON_TILE_MIN_CORNER_RATIO = 0.01;
/** 圆角比例上限：50% 已经是正圆的极限。 */
export const ICON_TILE_MAX_CORNER_RATIO = 0.5;
/** 统一尺寸副本允许的最小边长。 */
export const ICON_TILE_MIN_SIZE = 16;
/** 统一尺寸副本允许的最大边长。 */
export const ICON_TILE_MAX_SIZE = 2048;
/** 方形裁切前的额外放大倍数，用来消除贴边镂空与半透明边缘。 */
export const ICON_TILE_FIT_SCALE = 1.08;
/** 圆／圆角蒙版的超采样倍数。 */
export const ICON_TILE_SUPERSAMPLE = 4;

/** 统一尺寸副本的形状。 */
export type IconTileShape = 'square' | 'circle' | 'rounded';

/** 与 `icon-split` 相同的直通 RGBA8 图片。 */
export type TilePixels = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

const SHAPES: readonly IconTileShape[] = ['square', 'circle', 'rounded'];

function validateSize(value: number, label: string, maximum: number): void {
  if (!Number.isInteger(value) || value <= 0 || value > maximum) {
    throw new RangeError(`${label}必须是 1 到 ${maximum} 的整数。`);
  }
}

function validateIcon(icon: TilePixels): void {
  if (!icon || typeof icon !== 'object') throw new RangeError('图标像素数据无效。');
  validateSize(icon.width, '图片宽', 1_000_000);
  validateSize(icon.height, '图片高', 1_000_000);
  if (!icon.data || icon.data.length !== icon.width * icon.height * 4) {
    throw new RangeError('RGBA 数据长度与图片尺寸不匹配。');
  }
}

/** 圆角比例：非法值回落到默认 0.14，其余夹到 1%–50%。 */
export function clampIconCornerRatio(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return ICON_TILE_DEFAULT_CORNER_RATIO;
  return Math.min(ICON_TILE_MAX_CORNER_RATIO, Math.max(ICON_TILE_MIN_CORNER_RATIO, numeric));
}

function lanczos3(x: number): number {
  if (x === 0) return 1;
  const absolute = Math.abs(x);
  if (absolute >= 3) return 0;
  const pix = Math.PI * x;
  return (3 * Math.sin(pix) * Math.sin(pix / 3)) / (pix * pix);
}

type AxisWeights = { indices: Int32Array; weights: Float64Array };

/**
 * 目标轴上每个像素的采样权重。边界按最近的有效像素钳制（与 Pillow 的边界处理一致），
 * 权重归一化后使用；下采样时按缩放比扩大滤波支撑，避免混叠。
 */
function axisWeights(sourceSize: number, targetSize: number): AxisWeights[] {
  const scale = sourceSize / targetSize;
  const filterScale = Math.max(1, scale);
  const support = 3 * filterScale;
  const result: AxisWeights[] = new Array(targetSize);
  for (let target = 0; target < targetSize; target += 1) {
    const center = (target + 0.5) * scale - 0.5;
    const left = Math.ceil(center - support);
    const right = Math.floor(center + support);
    const indices: number[] = [];
    const weights: number[] = [];
    let total = 0;
    for (let source = left; source <= right; source += 1) {
      const weight = lanczos3((source - center) / filterScale);
      if (weight === 0) continue;
      indices.push(Math.min(sourceSize - 1, Math.max(0, source)));
      weights.push(weight);
      total += weight;
    }
    if (total === 0) {
      indices.push(Math.min(sourceSize - 1, Math.max(0, Math.round(center))));
      weights.push(1);
      total = 1;
    }
    result[target] = {
      indices: Int32Array.from(indices),
      weights: Float64Array.from(weights, weight => weight / total)
    };
  }
  return result;
}

/** 双轴 Lanczos3 缩放；四个通道独立重采样，保住直通 alpha。 */
function resizeLanczos(
  data: Uint8ClampedArray, sourceWidth: number, sourceHeight: number,
  targetWidth: number, targetHeight: number
): Uint8ClampedArray {
  const horizontal = new Float64Array(targetWidth * sourceHeight * 4);
  const xWeights = axisWeights(sourceWidth, targetWidth);
  for (let y = 0; y < sourceHeight; y += 1) {
    const sourceRow = y * sourceWidth * 4;
    const targetRow = y * targetWidth * 4;
    for (let x = 0; x < targetWidth; x += 1) {
      const { indices, weights } = xWeights[x];
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let index = 0; index < indices.length; index += 1) {
        const offset = sourceRow + indices[index] * 4;
        const weight = weights[index];
        red += data[offset] * weight;
        green += data[offset + 1] * weight;
        blue += data[offset + 2] * weight;
        alpha += data[offset + 3] * weight;
      }
      const target = targetRow + x * 4;
      horizontal[target] = red;
      horizontal[target + 1] = green;
      horizontal[target + 2] = blue;
      horizontal[target + 3] = alpha;
    }
  }

  const output = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  const yWeights = axisWeights(sourceHeight, targetHeight);
  for (let y = 0; y < targetHeight; y += 1) {
    const { indices, weights } = yWeights[y];
    for (let x = 0; x < targetWidth; x += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      for (let index = 0; index < indices.length; index += 1) {
        const offset = (indices[index] * targetWidth + x) * 4;
        const weight = weights[index];
        red += horizontal[offset] * weight;
        green += horizontal[offset + 1] * weight;
        blue += horizontal[offset + 2] * weight;
        alpha += horizontal[offset + 3] * weight;
      }
      // Uint8ClampedArray 会按 ToUint8Clamp 取整并夹到 0–255。
      const target = (y * targetWidth + x) * 4;
      output[target] = red;
      output[target + 1] = green;
      output[target + 2] = blue;
      output[target + 3] = alpha;
    }
  }
  return output;
}

/** 从直通 RGBA 里裁一块；区域必须完整落在图片内。 */
function cropRegion(
  data: Uint8ClampedArray, sourceWidth: number,
  x: number, y: number, width: number, height: number
): TilePixels {
  const output = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * sourceWidth + x) * 4;
    output.set(data.subarray(start, start + width * 4), row * width * 4);
  }
  return { width, height, data: output };
}

/** 等比缩放内容并居中贴到透明方形画布，不做形状裁切。 */
export function sizeIconToCanvas(
  icon: TilePixels, size: number, mode: 'normalize' | 'fit'
): TilePixels {
  validateIcon(icon);
  validateSize(size, '副本边长', ICON_TILE_MAX_SIZE);
  const bounds = contentBounds(icon.data, icon.width, icon.height);
  const output = { width: size, height: size, data: new Uint8ClampedArray(size * size * 4) };
  if (!bounds) return output;
  const { x, y, width, height } = bounds;
  let scale = size / Math.max(width, height);
  if (mode === 'normalize') {
    let area = 0;
    for (let row = y; row < y + height; row += 1) {
      for (let col = x; col < x + width; col += 1) {
        if (icon.data[(row * icon.width + col) * 4 + 3] > CONTENT_ALPHA_THRESHOLD) area += 1;
      }
    }
    // 沿用旧脚本的可见面积目标，改以统一输出画布为基准；碰边即停止放大。
    scale = Math.min(scale, Math.sqrt((size * size * 0.5) / area));
  }
  const targetWidth = Math.min(size, Math.max(1, Math.round(width * scale)));
  const targetHeight = Math.min(size, Math.max(1, Math.round(height * scale)));
  const cropped = cropRegion(icon.data, icon.width, x, y, width, height);
  const resized = resizeLanczos(cropped.data, width, height, targetWidth, targetHeight);
  const left = Math.floor((size - targetWidth) / 2);
  const top = Math.floor((size - targetHeight) / 2);
  for (let row = 0; row < targetHeight; row += 1) {
    const offset = row * targetWidth * 4;
    output.data.set(resized.subarray(offset, offset + targetWidth * 4), ((top + row) * size + left) * 4);
  }
  return output;
}

function insideShape(
  x: number, y: number, size: number, shape: 'circle' | 'rounded', radius: number
): boolean {
  if (shape === 'circle') {
    const half = size / 2;
    const dx = (x - half) / half;
    const dy = (y - half) / half;
    return dx * dx + dy * dy <= 1;
  }
  const cornerX = x < radius ? radius : (x > size - radius ? size - radius : x);
  const cornerY = y < radius ? radius : (y > size - radius ? size - radius : y);
  if (cornerX === x && cornerY === y) return true;
  const dx = x - cornerX;
  const dy = y - cornerY;
  return dx * dx + dy * dy <= radius * radius;
}

/** 4 倍超采样的形状覆盖度（0–255），逐像素按子采样命中比例生成软边。 */
function shapeCoverage(size: number, shape: 'circle' | 'rounded', radius: number): Uint8ClampedArray {
  const coverage = new Uint8ClampedArray(size * size);
  const up = ICON_TILE_SUPERSAMPLE;
  const samples = up * up;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let inside = 0;
      for (let sampleY = 0; sampleY < up; sampleY += 1) {
        for (let sampleX = 0; sampleX < up; sampleX += 1) {
          if (insideShape(
            x + (sampleX + 0.5) / up, y + (sampleY + 0.5) / up, size, shape, radius
          )) inside += 1;
        }
      }
      coverage[y * size + x] = Math.round((inside / samples) * 255);
    }
  }
  return coverage;
}

function applyShapeMask(
  icon: TilePixels, shape: 'circle' | 'rounded', cornerRatio: number
): TilePixels {
  const radius = Math.min(icon.width / 2, icon.width * cornerRatio);
  const coverage = shapeCoverage(icon.width, shape, radius);
  const data = new Uint8ClampedArray(icon.data);
  for (let pixel = 0; pixel < coverage.length; pixel += 1) {
    const alpha = data[pixel * 4 + 3];
    data[pixel * 4 + 3] = Math.round((alpha * coverage[pixel]) / 255);
  }
  return { width: icon.width, height: icon.height, data };
}

/** 方形规则：最小边撑满目标边长、放大 1.08 倍后中心裁切。 */
function fitSquare(icon: TilePixels, size: number): TilePixels {
  const scale = (size / Math.min(icon.width, icon.height)) * ICON_TILE_FIT_SCALE;
  const width = Math.max(Math.trunc(icon.width * scale), size);
  const height = Math.max(Math.trunc(icon.height * scale), size);
  const resized = resizeLanczos(icon.data, icon.width, icon.height, width, height);
  return cropRegion(resized, width, Math.floor((width - size) / 2), Math.floor((height - size) / 2), size, size);
}

/**
 * 把一张已裁到内容外接框的图标输出成 `size × size` 的统一尺寸副本。
 *
 * @param icon 直通 RGBA8 的图标像素（通常来自 {@link cropIcon}）。
 * @param size 目标边长，正整数。
 * @param shape 形状，默认 `square`。
 * @param cornerRatio 圆角比例，只有 `rounded` 使用；非法值回落 0.14，其余夹到 1%–50%。
 */
export function cropIconToSize(
  icon: TilePixels,
  size: number,
  shape: IconTileShape = 'square',
  cornerRatio: number = ICON_TILE_DEFAULT_CORNER_RATIO
): TilePixels {
  validateIcon(icon);
  validateSize(size, '统一尺寸边长', 1_000_000);
  if (!SHAPES.includes(shape)) {
    throw new RangeError('统一尺寸形状必须是 square、circle 或 rounded。');
  }
  const square = fitSquare(icon, size);
  if (shape === 'square') return square;
  return applyShapeMask(square, shape, clampIconCornerRatio(cornerRatio));
}
