/**
 * 图片尺寸与 RGBA 数据长度的共用校验。
 *
 * `unmult`、`white-background` 与 `icon-split` 的公开入口都需要同一组守卫，
 * 抽到一处避免三份实现漂移；错误文案保持原样，不改变调用方可见行为。
 */

/** 宽高必须都是正整数。 */
export function validateImageSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('图片尺寸必须为正整数。');
  }
}

/** 直通 RGBA8 的长度必须等于 `width * height * 4`。 */
export function validateRgbaLength(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): void {
  if (data.length !== width * height * 4) {
    throw new RangeError('RGBA 数据长度与图片尺寸不匹配。');
  }
}
