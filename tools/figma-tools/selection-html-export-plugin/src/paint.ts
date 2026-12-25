/**
 * 填充分类与混合模式判定的共享模块（#62 文本、#63 图片、#65 整块贴图共用）。
 *
 * 评审点名了三处重复实现：`code.ts` 两处（填充转快照、能否当不透明底）与
 * `src/flat.ts` 一处（触发原因）各写了一遍「哪些渐变 CSS 还原不了」，而同一分类
 * 在一处算作「不透明底」、在另一处又被静默降级成纯色。这里给出唯一分类，
 * 三处都只调用它；参数只用 `string`，不依赖 Figma 类型，主线程与纯函数测试共用。
 */

/** Figma 的 `Paint.type` 归类。 */
export type PaintCategory =
  | 'solid'
  | 'image'
  | 'video'
  | 'pattern'
  | 'gradient-linear'
  | 'gradient-radial'
  | 'gradient-angular'
  | 'gradient-diamond'
  | 'other';

const GRADIENT_TYPES: Record<string, PaintCategory> = {
  GRADIENT_LINEAR: 'gradient-linear',
  GRADIENT_RADIAL: 'gradient-radial',
  GRADIENT_ANGULAR: 'gradient-angular',
  GRADIENT_DIAMOND: 'gradient-diamond'
};

/** 把 Figma 的填充类型字符串归到固定分类；认不出的类型算 other。 */
export function paintCategory(type: string): PaintCategory {
  if (type === 'SOLID') return 'solid';
  if (type === 'IMAGE') return 'image';
  if (type === 'VIDEO') return 'video';
  if (type === 'PATTERN') return 'pattern';
  return GRADIENT_TYPES[type] ?? 'other';
}

/** 是否是渐变填充（四种渐变都算；能不能用 CSS 还原看下面两个谓词）。 */
export function isGradientCategory(category: PaintCategory): boolean {
  return category === 'gradient-linear' || category === 'gradient-radial' || category === 'gradient-angular' || category === 'gradient-diamond';
}

/** CSS 能精确还原的渐变：线性与径向。 */
export function isCssGradient(category: PaintCategory): boolean {
  return category === 'gradient-linear' || category === 'gradient-radial';
}

/** CSS 还原不了的渐变：角度／菱形，必须整块贴图或在报告里明确记录降级。 */
export function isUnsupportedGradient(category: PaintCategory): boolean {
  return category === 'gradient-angular' || category === 'gradient-diamond';
}

/**
 * 混合模式是否普通：Figma 的 `NORMAL`／`PASS_THROUGH`（缺省也按普通处理）。
 * 主线程判断填充混合模式、整块贴图判断图层与填充混合模式都用它。
 */
export function isNormalBlendMode(blendMode: unknown): boolean {
  return typeof blendMode !== 'string' || blendMode === 'NORMAL' || blendMode === 'PASS_THROUGH';
}

/** 与 `isNormalBlendMode` 相反；名字直白，读判定规则时不用取反。 */
export function isAbnormalBlendMode(blendMode: unknown): boolean {
  return !isNormalBlendMode(blendMode);
}

/**
 * 图层混合模式的首批 CSS 映射（#103）。
 *
 * 只映射已在样本里逐项用 Chromium 实际合成像素核对过的三种：
 * - `COLOR_DODGE` → `color-dodge`
 * - `SCREEN` → `screen`
 * - `LINEAR_DODGE` → `plus-lighter`（CSS Compositing Level 2；alpha/opacity 按 source alpha 叠加）
 *
 * 其余图层混合模式不在首批支持清单里：生成器不写 `mix-blend-mode`，而是按图层记一条
 * 兼容缺项，图层本身仍以 DOM 普通渲染保留。普通模式（NORMAL／PASS_THROUGH／缺省）不写 CSS。
 */
export const SUPPORTED_LAYER_BLEND_MODES: Readonly<Record<string, string>> = {
  COLOR_DODGE: 'color-dodge',
  SCREEN: 'screen',
  LINEAR_DODGE: 'plus-lighter'
};

/** 图层混合模式的 CSS 值；普通模式与首批之外的模式都返回 null。 */
export function layerBlendCss(mode: unknown): string | null {
  if (typeof mode !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(SUPPORTED_LAYER_BLEND_MODES, mode)
    ? SUPPORTED_LAYER_BLEND_MODES[mode]
    : null;
}

/** 该图层混合模式是否在首批支持清单里。 */
export function isSupportedLayerBlend(mode: unknown): boolean {
  return layerBlendCss(mode) !== null;
}
