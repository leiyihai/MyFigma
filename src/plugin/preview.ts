/**
 * 手动模式的预览图：降采样与"探针图 + 蒙版"的合成。
 *
 * 这里只有像素搬运，没有判定：降采样是为了拖滑杆时跟手，探针图把源图去色、
 * 蒙版直接当透明度，让用户像拉色阶一样看出边界该往哪边挪。
 *
 * 纯函数、零依赖（可以在插件主线程里跑，不碰 canvas/DOM），因此能单测。
 */

import type { RgbaImage } from '../core/types.ts';
import { luminance } from '../core/background.ts';

/**
 * 按面积平均把图缩小到 `scale`。
 *
 * 用块平均而不是最近邻：缩略图上的边缘如果取点采样，会出现"同样参数、不同缩放看起来不一样"
 * 的抖动，而收边是亚像素量，抖动会被误当成参数的效果。
 *
 * `scale >= 1` 原样返回（绝不放大）；再小的缩放也至少 1×1。
 */
export function downscale(source: RgbaImage, scale: number): RgbaImage {
  if (!Number.isFinite(scale) || scale >= 1) return source;
  const factor = scale > 0 ? scale : 1;
  const width = Math.max(1, Math.round(source.width * factor));
  const height = Math.max(1, Math.round(source.height * factor));
  if (width === source.width && height === source.height) return source;

  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.floor((y * source.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * source.height) / height));
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.floor((x * source.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * source.width) / width));

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        const row = sy * source.width;
        for (let sx = x0; sx < x1; sx += 1) {
          const offset = (row + sx) * 4;
          r += source.data[offset];
          g += source.data[offset + 1];
          b += source.data[offset + 2];
          a += source.data[offset + 3];
          count += 1;
        }
      }

      const target = (y * width + x) * 4;
      out[target] = Math.round(r / count);
      out[target + 1] = Math.round(g / count);
      out[target + 2] = Math.round(b / count);
      out[target + 3] = Math.round(a / count);
    }
  }

  return { data: out, width, height };
}

/**
 * 「探针图 + 蒙版」：把源图变成灰阶探针，透明度直接取蒙版的 α。
 *
 * 去色用与核心置信度同一个亮度公式，所以面板上看到的明暗就是工具判断明暗的口径；
 * 透明度取**处理结果**的 α，所以背景透明、主体不透明、软边半透明——
 * 用户看到的就是"这条蒙版准备保留什么"。
 */
export function buildProbeView(source: RgbaImage, masked: RgbaImage): RgbaImage {
  const width = source.width;
  const height = source.height;
  const count = Math.min(width * height, masked.width * masked.height);
  const data = new Uint8Array(width * height * 4);

  for (let pixel = 0; pixel < count; pixel += 1) {
    const offset = pixel * 4;
    const gray = Math.round(
      luminance(source.data[offset], source.data[offset + 1], source.data[offset + 2]),
    );
    data[offset] = gray;
    data[offset + 1] = gray;
    data[offset + 2] = gray;
    data[offset + 3] = masked.data[offset + 3];
  }

  return { data, width, height };
}
