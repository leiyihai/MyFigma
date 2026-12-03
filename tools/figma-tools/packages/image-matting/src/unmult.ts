/**
 * 特效抠图（UnMult）纯像素核心。
 *
 * 输入、输出都是直通（非预乘）RGBA8，行优先，长度必须等于 `width * height * 4`。
 * 公式与 ArtistToolkit `tools/unmult/core.py` 对齐：中间量按 float32 计算，
 * 量化使用 round-half-to-even（与 numpy `np.round` 一致），alpha 阈值是 `1/255`。
 *
 * 本模块不依赖 DOM、Canvas 或 Figma，插件 UI 只负责解码和编码。
 */

/** 与 ArtistToolkit 一致的 alpha 阈值：严格大于它才反解颜色。 */
export const UNMULT_EPSILON = 1 / 255;

/** 全图 alpha 均不小于该值时，视为输入没有可用 Alpha，改由底色反推。 */
const OPAQUE_ALPHA_MIN = 0.999;

export type UnmultMode = 'black' | 'white';

export type UnmultOptions = {
  /** 黑底或白底。 */
  mode: UnmultMode;
  /** 预留：去边强度。当前版本只支持 0（关闭），非 0 会明确拒绝。 */
  defringeStrength?: number;
  /** 预留：重建 Alpha。当前版本只支持 false，true 会明确拒绝。 */
  rebuildAlpha?: boolean;
};

const EPSILON = Math.fround(UNMULT_EPSILON);
const OPAQUE_ALPHA_LIMIT = Math.fround(OPAQUE_ALPHA_MIN);

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** numpy `np.round` 的银行家舍入：恰好 .5 时取最近的偶数。 */
function roundTiesEven(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction > 0.5) return floor + 1;
  if (fraction < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** 先按 float32 乘 255，再 ties-even 舍入并夹到 0..255。 */
function quantize(value: number): number {
  const scaled = Math.fround(Math.fround(value) * 255);
  const rounded = roundTiesEven(scaled);
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
}

function validate(data: Uint8Array | Uint8ClampedArray, width: number, height: number, options: UnmultOptions) {
  const mode = options?.mode;
  if (mode !== 'black' && mode !== 'white') throw new RangeError('未知模式：只支持黑底（black）或白底（white）。');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('图片尺寸必须为正整数。');
  }
  const defringe = options.defringeStrength ?? 0;
  if (!Number.isFinite(defringe)) throw new RangeError('去边强度必须为有限数。');
  if (defringe !== 0) throw new RangeError('当前版本暂不支持去边，去边强度必须为 0。');
  if (options.rebuildAlpha === true) throw new RangeError('当前版本暂不支持重建 Alpha。');
  if (data.length !== width * height * 4) {
    throw new RangeError('RGBA 数据长度与图片尺寸不匹配。');
  }
}

/**
 * 对整张 RGBA8 图片做一次 UnMult，返回同尺寸的直通 RGBA8。
 *
 * 输入 Alpha 全为 255 时忽略它，由底色反推；否则逐像素沿用输入 Alpha。
 */
export function unmultRGBA(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: UnmultOptions
): Uint8ClampedArray {
  validate(data, width, height, options);
  const black = options.mode === 'black';

  let alphaMin = 1;
  for (let index = 3; index < data.length; index += 4) {
    const alpha = Math.fround(data[index] / 255);
    if (alpha < alphaMin) alphaMin = alpha;
  }
  const useInputAlpha = alphaMin < OPAQUE_ALPHA_LIMIT;

  const output = new Uint8ClampedArray(data.length);
  for (let offset = 0; offset < data.length; offset += 4) {
    const red = Math.fround(data[offset] / 255);
    const green = Math.fround(data[offset + 1] / 255);
    const blue = Math.fround(data[offset + 2] / 255);

    let alpha: number;
    if (useInputAlpha) {
      alpha = Math.fround(data[offset + 3] / 255);
    } else if (black) {
      alpha = clamp01(Math.max(red, green, blue));
    } else {
      alpha = clamp01(Math.fround(1 - Math.min(red, green, blue)));
    }

    const channels = [red, green, blue];
    for (let channel = 0; channel < 3; channel += 1) {
      const value = channels[channel];
      let recovered = 0;
      if (alpha > EPSILON) {
        recovered = black
          ? clamp01(Math.fround(value / alpha))
          : clamp01(Math.fround(Math.fround(value - Math.fround(1 - alpha)) / alpha));
      }
      output[offset + channel] = quantize(recovered);
    }
    output[offset + 3] = quantize(alpha);
  }
  return output;
}
