import { validateImageSize, validateRgbaLength } from './validate.js';

export const OUTLINE_CLEAR_MARGIN = 1;

export type OutlineOptions = { thickness: number; color: string; opacity: number };

export function parseOutlineOptions(value: unknown): OutlineOptions | null {
  if (!value || typeof value !== 'object') return null;
  const { thickness, color, opacity } = value as Partial<OutlineOptions>;
  if (typeof thickness !== 'number' || !Number.isInteger(thickness) || thickness < 1 || thickness > 64
    || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)
    || typeof opacity !== 'number' || !Number.isInteger(opacity) || opacity < 0 || opacity > 100) {
    return null;
  }
  return { thickness, color, opacity };
}

type OutlineResult =
  | { kind: 'empty' | 'invisible' }
  | { kind: 'image'; data: Uint8Array; width: number; height: number };

/** 一维平方距离变换的下包络：每个索引代表一条开口向上的抛物线。 */
function rowEnvelope(
  distances: Uint16Array, start: number, width: number, sites: Int32Array, cuts: Float64Array
): number {
  let last = 0;
  sites[0] = 0;
  cuts[0] = -Infinity;
  cuts[1] = Infinity;
  for (let x = 1; x < width; x++) {
    let site = sites[last];
    let cut = (distances[start + x] - distances[start + site]) / (2 * (x - site)) + (x + site) / 2;
    while (cut <= cuts[last]) {
      site = sites[--last];
      cut = (distances[start + x] - distances[start + site]) / (2 * (x - site)) + (x + site) / 2;
    }
    sites[++last] = x;
    cuts[last] = cut;
    cuts[last + 1] = Infinity;
  }
  return last;
}

/**
 * 源图 Alpha > 0 为轮廓的种子。欧氏距离在横纵两个一维方向计算，耗时不随线宽增长。
 * 带透明度的源图如果描边将触及边界，四侧补等宽透明空间；不修改源图 Alpha。
 */
export function outlineRGBA(
  source: Uint8Array | Uint8ClampedArray, sourceWidth: number, sourceHeight: number, options: OutlineOptions
): OutlineResult {
  validateImageSize(sourceWidth, sourceHeight);
  validateRgbaLength(source, sourceWidth, sourceHeight);
  const validated = parseOutlineOptions(options);
  if (!validated) throw new RangeError('描边参数无效');
  const { thickness, color, opacity } = validated;
  if (opacity === 0) return { kind: 'invisible' };

  let minX = sourceWidth, minY = sourceHeight, maxX = -1, maxY = -1;
  let hasTransparency = false;
  for (let y = 0; y < sourceHeight; y++) {
    for (let x = 0; x < sourceWidth; x++) {
      const alpha = source[(y * sourceWidth + x) * 4 + 3];
      if (alpha < 255) hasTransparency = true;
      if (alpha === 0) continue;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (maxX < 0) return { kind: 'empty' };
  const clearPadding = thickness + OUTLINE_CLEAR_MARGIN;
  const nearestEdge = Math.min(minX, minY, sourceWidth - 1 - maxX, sourceHeight - 1 - maxY);
  // 全不透明照片维持线宽大小的扩边；透明图留白充足时保留原尺寸。
  const padding = hasTransparency ? (nearestEdge < clearPadding ? clearPadding : 0) : thickness;
  const width = sourceWidth + padding * 2;
  const height = sourceHeight + padding * 2;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < sourceHeight; y++) {
    data.set(source.subarray(y * sourceWidth * 4, (y + 1) * sourceWidth * 4), ((y + padding) * width + padding) * 4);
  }

  // 只关心描边半径附近，超过半径一像素的距离可截断。
  const far = thickness + 1;
  const vertical = new Uint16Array(width * height);
  for (let x = 0; x < width; x++) {
    let distance = far;
    for (let y = 0, i = x; y < height; y++, i += width) {
      distance = data[i * 4 + 3] ? 0 : Math.min(far, distance + 1);
      vertical[i] = distance * distance;
    }
    distance = far;
    for (let y = height - 1, i = y * width + x; y >= 0; y--, i -= width) {
      distance = vertical[i] === 0 ? 0 : Math.min(far, distance + 1);
      vertical[i] = Math.min(vertical[i], distance * distance);
    }
  }

  const sites = new Int32Array(width);
  const cuts = new Float64Array(width + 1);
  const rgb = [1, 3, 5].map(i => Number.parseInt(color.slice(i, i + 2), 16));
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const last = rowEnvelope(vertical, row, width, sites, cuts);
    let k = 0;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const offset = i * 4;
      const alpha = data[offset + 3];
      if (alpha === 255) continue;
      // 原图的半透明内部不加底色；只衬与透明区接触的抗锯齿边缘。
      if (alpha && vertical[i - 1] === 0 && vertical[i + 1] === 0
        && vertical[i - width] === 0 && vertical[i + width] === 0) continue;
      while (k < last && cuts[k + 1] < x) k++;
      const site = sites[k];
      const distance = Math.sqrt((x - site) ** 2 + vertical[row + site]);
      const coverage = Math.max(0, Math.min(1, thickness + 1 - distance));
      const behind = coverage * opacity / 100 * (255 - alpha);
      const combined = alpha + behind;
      if (Math.round(combined) === alpha) continue;
      for (let c = 0; c < 3; c++) {
        data[offset + c] = Math.round((data[offset + c] * alpha + rgb[c] * behind) / combined);
      }
      data[offset + 3] = Math.round(combined);
    }
  }
  return { kind: 'image', data, width, height };
}
