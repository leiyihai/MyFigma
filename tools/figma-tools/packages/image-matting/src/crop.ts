import { validateImageSize, validateRgbaLength } from './validate.js';

/** 手动裁切的四条边距，单位为原图像素。 */
export type CropMargins = { left: number; right: number; top: number; bottom: number };

/** 手动裁切输出：保留区像素、尺寸与相对原图的左上角偏移。 */
export type CropResult = {
  data: Uint8Array;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
};

function validMargin(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * 校验边距：四条边都必须是原图内的非负整数，且保留区至少 1 × 1。
 * 越界或交叉一律拒绝，不悄悄夹取，避免按错误的范围输出。
 */
export function validateCropMargins(
  margins: CropMargins, width: number, height: number
): void {
  validateImageSize(width, height);
  if (!margins || typeof margins !== 'object'
    || !validMargin(margins.left) || !validMargin(margins.right)
    || !validMargin(margins.top) || !validMargin(margins.bottom)) {
    throw new RangeError('裁切边距必须是原图内的非负整数');
  }
  if (margins.left + margins.right >= width || margins.top + margins.bottom >= height) {
    throw new RangeError('裁切保留区至少需要 1 × 1 像素');
  }
}

function copyBand(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  left: number,
  top: number,
  bandWidth: number,
  bandHeight: number
): Uint8Array {
  const out = new Uint8Array(bandWidth * bandHeight * 4);
  for (let y = 0; y < bandHeight; y += 1) {
    const from = ((top + y) * width + left) * 4;
    out.set(data.subarray(from, from + bandWidth * 4), y * bandWidth * 4);
  }
  return out;
}

/**
 * 手动裁切：按保留区复制像素，不重采样、不按内容包围盒自动裁边。
 *
 * `keepFullSize` 为 false 时输出保留区尺寸，偏移是保留区左上角；
 * 为 true 时保持原图尺寸与坐标，只把保留区外的 Alpha 清零，颜色字节不动。
 */
export function cropToMargins(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  margins: CropMargins,
  keepFullSize = false
): CropResult {
  validateCropMargins(margins, width, height);
  validateRgbaLength(data, width, height);
  const keptWidth = width - margins.left - margins.right;
  const keptHeight = height - margins.top - margins.bottom;
  if (!keepFullSize) {
    return {
      data: copyBand(data, width, margins.left, margins.top, keptWidth, keptHeight),
      width: keptWidth,
      height: keptHeight,
      offsetX: margins.left,
      offsetY: margins.top
    };
  }
  const out = new Uint8Array(width * height * 4);
  out.set(data);
  for (let y = 0; y < height; y += 1) {
    const insideRow = y >= margins.top && y < margins.top + keptHeight;
    for (let x = 0; x < width; x += 1) {
      if (insideRow && x >= margins.left && x < margins.left + keptWidth) continue;
      out[(y * width + x) * 4 + 3] = 0;
    }
  }
  return { data: out, width, height, offsetX: 0, offsetY: 0 };
}
