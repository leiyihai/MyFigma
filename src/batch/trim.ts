import type { RgbaImage } from '../core/types.ts';

/**
 * 裁掉四周透明留白：只保留 α>0 像素的外接框。
 *
 * 这是命令行交付的默认动作（贴着边摆进布局），不是算法的一部分；插件默认不裁，
 * 因为它要原地替换图层、不能改图层尺寸。半透明边缘算内容，否则收边后的柔边会被切掉。
 *
 * 全透明图没有"内容外接框"可裁，原样返回——不产出 0×0 的图。
 */
export function trimTransparent(image: RgbaImage): RgbaImage {
  const { width, height, data } = image;
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }

  if (right < 0) return image;

  const trimmedWidth = right - left + 1;
  const trimmedHeight = bottom - top + 1;
  if (
    trimmedWidth === width &&
    trimmedHeight === height &&
    left === 0 &&
    top === 0
  ) {
    return image;
  }

  const trimmed = new Uint8Array(trimmedWidth * trimmedHeight * 4);
  for (let y = 0; y < trimmedHeight; y += 1) {
    const sourceStart = ((top + y) * width + left) * 4;
    trimmed.set(
      data.subarray(sourceStart, sourceStart + trimmedWidth * 4),
      y * trimmedWidth * 4,
    );
  }

  return { data: trimmed, width: trimmedWidth, height: trimmedHeight };
}
