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

/** 自动判底：四边采样的全通道平均亮度低于该值时判为黑底。 */
export const AUTO_BLACK_THRESHOLD = 32 / 255;

/** 自动判底：四边采样的全通道平均亮度高于该值时判为白底。 */
export const AUTO_WHITE_THRESHOLD = 223 / 255;

/** 去边只处理 alpha 严格位于这两个值之间的半透明像素。 */
export const DEFRINGE_EDGE_MIN = 0.02;
export const DEFRINGE_EDGE_MAX = 0.98;

/** 全图 alpha 均不小于该值时，视为输入没有可用 Alpha，改由底色反推。 */
const OPAQUE_ALPHA_MIN = 0.999;

/** 去边加权平均的分母下限，避免全透明邻域除以 0。 */
const DEFRINGE_WEIGHT_FLOOR = 1e-6;

export type UnmultBackground = 'black' | 'white';

/** 供界面一次性提供三种底色：自动判底或手动指定黑底／白底。 */
export type UnmultMode = UnmultBackground | 'auto';

export type BackgroundEstimate = UnmultBackground | 'unknown';

export type UnmultOptions = {
  /** 已经是确定底色；`auto` 由 `estimateBackground` 在调用前解析。 */
  mode: UnmultBackground;
  /** 去边强度，默认 0（关闭）；实际计算时夹到 0..1。 */
  defringeStrength?: number;
  /** 忽略输入 Alpha 并按底色重新计算；默认 false。 */
  rebuildAlpha?: boolean;
};

const EPSILON = Math.fround(UNMULT_EPSILON);
const OPAQUE_ALPHA_LIMIT = Math.fround(OPAQUE_ALPHA_MIN);
const EDGE_MIN = Math.fround(DEFRINGE_EDGE_MIN);
const EDGE_MAX = Math.fround(DEFRINGE_EDGE_MAX);
const WEIGHT_FLOOR = Math.fround(DEFRINGE_WEIGHT_FLOOR);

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

function validateSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('图片尺寸必须为正整数。');
  }
}

function validateLength(data: Uint8Array | Uint8ClampedArray, width: number, height: number): void {
  if (data.length !== width * height * 4) {
    throw new RangeError('RGBA 数据长度与图片尺寸不匹配。');
  }
}

function validateOptions(options: UnmultOptions): void {
  const mode = options?.mode;
  if (mode !== 'black' && mode !== 'white') throw new RangeError('未知模式：只支持黑底（black）或白底（white）。');
  const defringe = options.defringeStrength ?? 0;
  if (!Number.isFinite(defringe)) throw new RangeError('去边强度必须为有限数。');
}

/**
 * 按 ArtistToolkit `estimate_background` 的规则自动判底。
 *
 * 采样上、下各 5 行与左、右各 5 列（角像素会被重复采样），取 RGB 全通道
 * float32 均值：小于 `32/255` 判黑底，大于 `223/255` 判白底，其余 `unknown`。
 * 图片小于 5px 时对应方向的行／列带会覆盖整张图，与 numpy 实现一致。
 */
export function estimateBackground(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): BackgroundEstimate {
  validateSize(width, height);
  validateLength(data, width, height);

  const rowBand = Math.min(5, height);
  const columnBand = Math.min(5, width);
  let sum = 0;
  let count = 0;

  const sample = (x: number, y: number): void => {
    const offset = (y * width + x) * 4;
    for (let channel = 0; channel < 3; channel += 1) {
      sum = Math.fround(sum + Math.fround(data[offset + channel] / 255));
      count += 1;
    }
  };

  for (let y = 0; y < rowBand; y += 1) {
    for (let x = 0; x < width; x += 1) sample(x, y);
  }
  for (let y = Math.max(0, height - rowBand); y < height; y += 1) {
    for (let x = 0; x < width; x += 1) sample(x, y);
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < columnBand; x += 1) sample(x, y);
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = Math.max(0, width - columnBand); x < width; x += 1) sample(x, y);
  }

  const mean = Math.fround(sum / count);
  if (mean < AUTO_BLACK_THRESHOLD) return 'black';
  if (mean > AUTO_WHITE_THRESHOLD) return 'white';
  return 'unknown';
}

/** 在 float32 数组上按原始顺序累加 3×3 alpha 加权邻域，并挟带边缘条件套用强度。 */
function applyDefringe(
  rgb: Float32Array,
  alpha: Float32Array,
  width: number,
  height: number,
  strength: number
): void {
  const clamped = Math.fround(Math.min(Math.max(strength, 0), 1));
  const source = rgb.slice();
  const edgeMin = EDGE_MIN;
  const edgeMax = EDGE_MAX;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const pixelAlpha = alpha[pixel];
      if (pixelAlpha <= edgeMin || pixelAlpha >= edgeMax) continue;

      let red = 0;
      let green = 0;
      let blue = 0;
      let weightSum = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const neighbourY = Math.min(Math.max(y + dy, 0), height - 1);
        for (let dx = -1; dx <= 1; dx += 1) {
          const neighbourX = Math.min(Math.max(x + dx, 0), width - 1);
          const neighbour = neighbourY * width + neighbourX;
          const weight = alpha[neighbour];
          const offset = neighbour * 3;
          red = Math.fround(red + Math.fround(source[offset] * weight));
          green = Math.fround(green + Math.fround(source[offset + 1] * weight));
          blue = Math.fround(blue + Math.fround(source[offset + 2] * weight));
          weightSum = Math.fround(weightSum + weight);
        }
      }

      const denominator = Math.max(weightSum, WEIGHT_FLOOR);
      const neighbourRed = Math.fround(red / denominator);
      const neighbourGreen = Math.fround(green / denominator);
      const neighbourBlue = Math.fround(blue / denominator);
      const offset = pixel * 3;
      rgb[offset] = Math.fround(source[offset] + Math.fround(clamped * Math.fround(neighbourRed - source[offset])));
      rgb[offset + 1] = Math.fround(source[offset + 1] + Math.fround(clamped * Math.fround(neighbourGreen - source[offset + 1])));
      rgb[offset + 2] = Math.fround(source[offset + 2] + Math.fround(clamped * Math.fround(neighbourBlue - source[offset + 2])));
    }
  }
}

/**
 * 对整张 RGBA8 图片做一次 UnMult，返回同尺寸的直通 RGBA8。
 *
 * 输入 Alpha 全为 255（全图都不小于 0.999）时忽略它，由底色反推；否则逐像素
 * 沿用输入 Alpha。`rebuildAlpha: true` 时无条件按底色重算 Alpha，并同步反解颜色。
 * `defringeStrength > 0` 时对 `0.02 < alpha < 0.98` 的像素做 alpha 加权 3×3
 * 邻域颜色平均，按强度混合，不修改 Alpha。
 */
export function unmultRGBA(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: UnmultOptions
): Uint8ClampedArray {
  validateOptions(options);
  validateSize(width, height);
  validateLength(data, width, height);

  const black = options.mode === 'black';
  const defringe = options.defringeStrength ?? 0;
  const rebuildAlpha = options.rebuildAlpha === true;
  const count = width * height;

  const alpha = new Float32Array(count);
  let alphaMin = 1;
  for (let index = 0; index < count; index += 1) {
    const value = Math.fround(data[index * 4 + 3] / 255);
    alpha[index] = value;
    if (value < alphaMin) alphaMin = value;
  }
  const useInputAlpha = !rebuildAlpha && alphaMin < OPAQUE_ALPHA_LIMIT;

  const rgb = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    const sourceOffset = index * 4;
    const red = Math.fround(data[sourceOffset] / 255);
    const green = Math.fround(data[sourceOffset + 1] / 255);
    const blue = Math.fround(data[sourceOffset + 2] / 255);

    let currentAlpha: number;
    if (useInputAlpha) {
      currentAlpha = alpha[index];
    } else if (black) {
      currentAlpha = clamp01(Math.max(red, green, blue));
    } else {
      currentAlpha = clamp01(Math.fround(1 - Math.min(red, green, blue)));
    }
    alpha[index] = currentAlpha;

    const target = index * 3;
    if (currentAlpha > EPSILON) {
      if (black) {
        rgb[target] = clamp01(Math.fround(red / currentAlpha));
        rgb[target + 1] = clamp01(Math.fround(green / currentAlpha));
        rgb[target + 2] = clamp01(Math.fround(blue / currentAlpha));
      } else {
        const opaque = Math.fround(1 - currentAlpha);
        rgb[target] = clamp01(Math.fround(Math.fround(red - opaque) / currentAlpha));
        rgb[target + 1] = clamp01(Math.fround(Math.fround(green - opaque) / currentAlpha));
        rgb[target + 2] = clamp01(Math.fround(Math.fround(blue - opaque) / currentAlpha));
      }
    }
  }

  if (defringe > 0) applyDefringe(rgb, alpha, width, height, defringe);

  const output = new Uint8ClampedArray(count * 4);
  for (let index = 0; index < count; index += 1) {
    const sourceOffset = index * 3;
    const target = index * 4;
    output[target] = quantize(clamp01(rgb[sourceOffset]));
    output[target + 1] = quantize(clamp01(rgb[sourceOffset + 1]));
    output[target + 2] = quantize(clamp01(rgb[sourceOffset + 2]));
    output[target + 3] = quantize(clamp01(alpha[index]));
  }
  return output;
}
