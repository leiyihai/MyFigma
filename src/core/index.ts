import type {
  BackgroundColor,
  CutoutOptions,
  CutoutReport,
  CutoutResult,
  CutoutWarning,
  RgbaImage,
} from './types.ts';
import {
  ALPHA_FLOOR,
  DEFAULT_DECONTAMINATE,
  DEFAULT_SOFTNESS,
  EDGE_CONTAMINATION_MARGIN,
  MIN_AUTO_CONFIDENCE,
} from './options.ts';
import { luminance, MIN_BACKGROUND_LUMA } from './background.ts';
import { buildMask, softAlpha } from './mask.ts';

/**
 * 覆盖度落地成 8-bit 时，低于这个字节值的一律写 0。
 *
 * 蒙版本身已经把 < 0.15 压成 0；这里再多一道，是因为 α=0.15 取整后会落到 38（≈0.149），
 * 不挡住的话输出里就出现了 (0, 0.15) 区间的 α。
 */
const ALPHA_FLOOR_BYTE = Math.ceil(ALPHA_FLOOR * 255);

/**
 * 默认蒙版里"边缘像素"的距离上限（像素）：距离场 d=1 的正交邻居与 d=√2 的对角邻居。
 *
 * 边缘异常度固定用这一圈来量，与用户传的收边/软边无关——置信度描述的是这张图，
 * 不是这一次的参数。
 */
const EDGE_BAND_MAX_DISTANCE = 1.5;

/** 四舍五入并夹到 0–255；Uint8Array 会按 256 回绕，截断必须在这里做。 */
function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

/**
 * 去污染的反算：`F = (C - (1-α)·B) / α`。
 *
 * `C` 是源图里被背景污染过的颜色（源图完全不透明，边缘像素是前景与背景的混合），
 * `α` 是这条流水线给出的覆盖度，`B` 是估计出的背景色。把混进去的那部分背景减掉、
 * 再按覆盖率还原，就得到不含背景色的前景色 `F`。
 *
 * 注意 α 是"当前蒙版的覆盖度"而不是真值：这条反算只保证"输出用这个 α 合成回
 * 背景上能复现源图颜色"，不能修正蒙版本身偏高或偏低。
 */
function unmix(channel: number, alpha: number, background: number): number {
  return clampByte((channel - (1 - alpha) * background) / alpha);
}

/**
 * 把 0–1 覆盖度应用到源图：α 来自蒙版，RGB 在边缘像素上做去污染反算。
 *
 * α=1 的像素原样透传（不除 1、不取整，逐字节不变）；α 落成 0 的像素不参与反算，
 * 保留源图 RGB——反正它已经不可见。
 */
function applyMask(
  source: RgbaImage,
  mask: Float32Array,
  background: BackgroundColor,
  decontaminate: boolean,
): RgbaImage {
  const data = new Uint8Array(source.data.length);
  for (let pixel = 0; pixel < mask.length; pixel += 1) {
    const offset = pixel * 4;
    const quantized = Math.round(mask[pixel] * 255);
    const alpha = quantized > 0 && quantized < ALPHA_FLOOR_BYTE ? 0 : quantized;

    if (decontaminate && alpha > 0 && alpha < 255) {
      // 用落地后的 α 反算，保证"输出按这个 α 合成回背景"能复现源图颜色。
      const coverage = alpha / 255;
      data[offset] = unmix(source.data[offset], coverage, background.r);
      data[offset + 1] = unmix(source.data[offset + 1], coverage, background.g);
      data[offset + 2] = unmix(source.data[offset + 2], coverage, background.b);
    } else {
      data[offset] = source.data[offset];
      data[offset + 1] = source.data[offset + 1];
      data[offset + 2] = source.data[offset + 2];
    }

    data[offset + 3] = alpha;
  }
  return { data, width: source.width, height: source.height };
}

/**
 * 边缘异常度：默认蒙版的边缘像素里，去污染后仍然接近背景亮度的占比，0–1。
 *
 * 这是"白边"在数值上的残迹：真边缘被反算后应该明显偏离背景色；如果反算完还很亮，
 * 说明这条边根本还坐在背景上（蒙版偏高或者主体本身和背景同色），不该无条件相信。
 *
 * 用**默认蒙版**（收边 0、默认软边）算，所以换收边值不会改变置信度；
 * 两个默认值都由常量固定，用户选项不参与。
 */
function computeEdgeAnomaly(
  source: RgbaImage,
  distance: Float32Array,
  background: BackgroundColor,
  borderLuminance: number,
): number {
  const contaminatedAbove = borderLuminance - EDGE_CONTAMINATION_MARGIN;
  let edgePixels = 0;
  let contaminated = 0;

  for (let pixel = 0; pixel < distance.length; pixel += 1) {
    const d = distance[pixel];
    if (d <= 0 || d > EDGE_BAND_MAX_DISTANCE) continue;
    const alpha = softAlpha(d, 0, DEFAULT_SOFTNESS);
    if (alpha <= 0) continue;
    edgePixels += 1;

    const offset = pixel * 4;
    const residualLuminance = luminance(
      unmix(source.data[offset], alpha, background.r),
      unmix(source.data[offset + 1], alpha, background.g),
      unmix(source.data[offset + 2], alpha, background.b),
    );
    if (residualLuminance >= contaminatedAbove) contaminated += 1;
  }

  return edgePixels === 0 ? 0 : contaminated / edgePixels;
}

/**
 * 核心缝隙：源图字节 + 选项 → 输出图字节 + 报告。
 *
 * 纯函数、确定性、零依赖：不碰文件系统、不碰 canvas、无随机性。
 * `supported=false` 只是报告结论（背景不是浅色）；核心仍然返回图像字节，
 * "不产出成品"由壳（命令行/插件）执行。
 */
export function core(source: RgbaImage, options: CutoutOptions = {}): CutoutResult {
  const { mask, background, foregroundRatio, subjectTouchesBorder, distance } = buildMask(
    source,
    options,
  );
  const decontaminate = options.decontaminate ?? DEFAULT_DECONTAMINATE;

  const edgeAnomaly = computeEdgeAnomaly(
    source,
    distance,
    background.color,
    background.borderLuminance,
  );
  const confidence = background.consistency * (1 - edgeAnomaly);
  const supported = background.borderLuminance >= MIN_BACKGROUND_LUMA;

  const warnings: CutoutWarning[] = [];
  if (subjectTouchesBorder) warnings.push('subject-touches-border');
  if (background.consistency < MIN_AUTO_CONFIDENCE) warnings.push('background-not-uniform');
  if (!supported) warnings.push('background-too-dark');

  const reason = supported
    ? null
    : `最外 2 像素环的背景亮度中位数 ${background.borderLuminance.toFixed(1)} 低于 ` +
      `${MIN_BACKGROUND_LUMA}：背景不是浅色，无法自动处理`;

  const report: CutoutReport = {
    background: background.color,
    foregroundRatio,
    confidence,
    backgroundConsistency: background.consistency,
    edgeAnomaly,
    supported,
    autoProcessable: supported && confidence >= MIN_AUTO_CONFIDENCE,
    reason,
    warnings,
  };

  return { image: applyMask(source, mask, background.color, decontaminate), report };
}
