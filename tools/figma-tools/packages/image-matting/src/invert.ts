import { validateImageSize, validateRgbaLength } from './validate.js';

/** 反转直通 RGBA 的颜色通道，保留 Alpha，不修改输入。 */
export function invertRGBA(data: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  validateImageSize(width, height);
  validateRgbaLength(data, width, height);
  const output = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    output[i] = 255 - data[i];
    output[i + 1] = 255 - data[i + 1];
    output[i + 2] = 255 - data[i + 2];
    output[i + 3] = data[i + 3];
  }
  return output;
}
