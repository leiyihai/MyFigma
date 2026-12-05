import { validateImageSize, validateRgbaLength } from './validate.js';

/** 内容包围盒：alpha 高于阈值的像素所占的最小矩形。 */
export type ContentBounds = { x: number; y: number; width: number; height: number };

/** 与图标拆分保持一致：alpha > 10 视为有内容，忽略近乎全透明的噪点边缘。 */
export const CONTENT_ALPHA_THRESHOLD = 10;

/**
 * 求透明图片的内容包围盒；整张图都没有超过阈值的内容时返回 null。
 * 纯函数、不依赖 DOM，供抠图裁边与插件 UI 共用。
 */
export function contentBounds(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number = CONTENT_ALPHA_THRESHOLD
): ContentBounds | null {
  validateImageSize(width, height);
  validateRgbaLength(data, width, height);
  const cut = threshold;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * 4 + 3] > cut) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** 按内容包围盒裁出新的 RGBA8 像素；包围盒为空时返回 null。 */
export function cropToContent(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number = CONTENT_ALPHA_THRESHOLD
): { bounds: ContentBounds; data: Uint8Array; width: number; height: number } | null {
  const bounds = contentBounds(data, width, height, threshold);
  if (!bounds) return null;
  const out = new Uint8Array(bounds.width * bounds.height * 4);
  for (let y = 0; y < bounds.height; y += 1) {
    const from = ((bounds.y + y) * width + bounds.x) * 4;
    out.set(data.subarray(from, from + bounds.width * 4), y * bounds.width * 4);
  }
  return { bounds, data: out, width: bounds.width, height: bounds.height };
}
