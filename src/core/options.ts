/**
 * 收边与软边的共享常量。
 *
 * 单位一律是**源图像素**，与任何预览缩放无关：插件把图降采样到约 1200px 预览时，
 * 数值不改（预览只看形状）；应用时核心按源图分辨率切。所以核心这一层不出现
 * 任何依赖缩放的换算，换算（如果需要）由壳负责。
 */

/** 收边下限（像素）。 */
export const ERODE_MIN = 0;
/** 命令行暴露的收边上限（像素）。核心不设硬上限，产品边界由壳负责。 */
export const ERODE_MAX = 32;
/** 收边步进（像素）：滑杆与命令行都按这个粒度取值。 */
export const ERODE_STEP = 0.5;
/**
 * 收边默认值（像素）：往里切 1px。
 *
 * 用户的手工流程本来就是"收边 1px"；实测「正常图」的不透明边界普遍比 erode 0
 * 的蒙版内收约 1px，取 1 时边界带的可见色距从 0.25–0.93 降到 0.00–0.12。
 */
export const DEFAULT_ERODE = 1;
/** 软边宽度默认值（像素）：α 从 0 到 1 的过渡长度。 */
export const DEFAULT_SOFTNESS = 1.2;

/**
 * 覆盖度下限：α 低于这个值的像素直接压到 0。
 *
 * 这是去污染的接口——去污染要除以 α，α 很小时会把噪声放大成彩色噪点。
 */
export const ALPHA_FLOOR = 0.15;

/** 去污染默认开：白边是用户回 PS 手动抹边的直接原因，默认就该修掉。 */
export const DEFAULT_DECONTAMINATE = true;

/**
 * 自动处理的置信度门槛（0–1）。
 *
 * 低于它就不再无人干预地出成品：命令行归入 `_review`，插件跳过该图层
 * （见 spec「置信度与降级」与调研里的 90% 门槛）。7 张黄金语料的实测值都在 0.97 以上。
 */
export const MIN_AUTO_CONFIDENCE = 0.9;

/**
 * 边缘污染余量：去污染后的边缘像素亮度只要还在背景亮度下方这么近，就算"仍然像背景"。
 *
 * 用它算边缘异常度。32 这个量级让正常抗锯齿（白底下灰色过渡）不算异常，
 * 只有"边缘还是背景色"才计入——否则会把 7 张黄金语料全部误杀。
 */
export const EDGE_CONTAMINATION_MARGIN = 32;

/** 收边量是否落在 0.5 的整数倍上（浮点容差内）。 */
export function isErodeStepAligned(value: number): boolean {
  const steps = value / ERODE_STEP;
  return Math.abs(steps - Math.round(steps)) < 1e-9;
}
