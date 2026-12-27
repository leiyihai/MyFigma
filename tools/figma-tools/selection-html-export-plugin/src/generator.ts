import { planFonts, styleWeight, type EmbeddedFont, type FontFailure, type FontPlan } from './fonts';
import { PROMPT_SECTIONS, PROMPT_VERSION, promptText } from './prompt';
import { borderRadiusCss } from './css';
import { isAbnormalBlendMode, layerBlendCss } from './paint';
import { buildAssetTable, imageFillMarkup } from './assets';
import type { AssetIndexEntry, AssetInput, AssetTable, MissingAsset } from './assets';
import { chooseAnimation, type ModelAnimationSummary, type ModelIssue, type PreparedModel } from './models';

declare const __GLB_RUNTIME_SOURCE__: string;
declare const __PIXI_VFX_RUNTIME_SOURCE__: string;

export const PIXI_VFX_FILTERS = [
  'AdvancedBloomFilter',
  'GlowFilter',
  'KawaseBlurFilter',
  'RGBSplitFilter',
  'ShockwaveFilter',
  'DropShadowFilter'
] as const;

export type VfxRuntimeKind = 'pixi-v8';

export { PROMPT_SECTIONS, PROMPT_VERSION, promptText };
export type { PromptSection } from './prompt';
export type { AssetIndexEntry, AssetInput, MissingAsset } from './assets';
export type { FontFailure } from './fonts';
export type { ModelAnimationSummary, ModelIssue, PreparedModel } from './models';
// 素材的纯函数助手也对外导出：UI 线程用同一份实现做 base64／降采样判断，Node 测试直接调用。
export {
  MAX_IMAGE_DIMENSION,
  buildAssetTable,
  bytesToBase64,
  collectImageUsages,
  imageFillMarkup,
  mimeTypeOf,
  planDownscale
} from './assets';

/** 图层快照的节点类型；本票只渲染几何、图层名与纯色填充。 */
export type NodeKind = 'FRAME' | 'GROUP' | 'TEXT' | 'IMAGE' | 'VECTOR' | 'FLAT';

export type SnapshotColor = { r: number; g: number; b: number };

export type SnapshotRGBA = SnapshotColor & { a: number };

/** Figma 的 2×3 仿射矩阵：[[a, b, tx], [c, d, ty]]，把节点归一化空间映射到渐变空间。 */
export type SnapshotTransform = [[number, number, number], [number, number, number]];

/**
 * 图层的相对变换，按 CSS `matrix(a, b, c, d, e, f)` 的顺序。
 *
 * 只读 `rotation` 会丢掉水平／垂直翻转：Figma 把翻转、旋转和位移都放在 `relativeTransform` 里，
 * 一个被翻转过的实例 `rotation` 可能仍是 0 或 180，导出后方向就对不上。
 */
export type CssMatrix = [number, number, number, number, number, number];

export type SnapshotGradientStop = { position: number; color: SnapshotRGBA };

export type SnapshotSolidFill = {
  type: 'SOLID';
  color: SnapshotColor;
  /** 填充自身的不透明度，0–1，缺省 1。 */
  opacity?: number;
};

export type SnapshotGradientFill = {
  type: 'GRADIENT_LINEAR' | 'GRADIENT_RADIAL';
  gradientTransform: SnapshotTransform;
  stops: SnapshotGradientStop[];
  /** 填充自身的不透明度，0–1，缺省 1；会乘进每个色标。 */
  opacity?: number;
};

export type SnapshotFill = SnapshotSolidFill | SnapshotGradientFill;

/** 只还原纯色描边：Figma 的渐变描边无法用 CSS 边框表达，留给后续票。 */
export type SnapshotStroke = {
  paint: SnapshotSolidFill;
  weight: number;
  align: 'INSIDE' | 'OUTSIDE' | 'CENTER';
  dashPattern?: number[];
  cap?: string;
  join?: string;
};

export type SnapshotShadowEffect = {
  type: 'DROP_SHADOW' | 'INNER_SHADOW';
  color: SnapshotRGBA;
  offsetX: number;
  offsetY: number;
  radius: number;
  spread: number;
};

export type SnapshotBlurEffect = {
  type: 'LAYER_BLUR' | 'BACKGROUND_BLUR';
  radius: number;
};

export type SnapshotEffect = SnapshotShadowEffect | SnapshotBlurEffect;

/** 矢量蒙版的单条路径：保留 Figma 的 windingRule 与 SVG path data。 */
export type SnapshotVectorPath = {
  windingRule: 'NONZERO' | 'EVENODD' | 'NONE';
  data: string;
};

/** 布尔蒙版支持的操作类型（#105）。 */
export type SnapshotBooleanOperation = 'UNION' | 'SUBTRACT' | 'INTERSECT' | 'EXCLUDE';

/** 布尔蒙版的子形状：坐标已相对所属布尔节点原点归一。 */
export type SnapshotMaskChild = {
  x: number;
  y: number;
  w: number;
  h: number;
  transform?: CssMatrix;
  shape: SnapshotMaskShape;
};

/** 蒙版形状快照：#104 支持矢量路径集合，#105 扩展布尔组合。 */
export type SnapshotMaskShape =
  | {
      kind: 'paths';
      paths: SnapshotVectorPath[];
    }
  | {
      kind: 'boolean';
      operation: SnapshotBooleanOperation;
      children: SnapshotMaskChild[];
    };

/**
 * 主线程在这一层发现的兼容缺项（#103）：例如投影／模糊效果的 `blendMode` 不是普通模式，
 * CSS 无法逐效果还原。主线程只记「这一层有什么已知缺项」，隐藏层是否计入由生成器按
 * 实际可见性决定。
 */
export type SnapshotCompatIssue = {
  reason: string;
  feature?: 'blend' | 'mask' | 'model';
};

/** 主线程或生成器发现的兼容性缺项（混合模式、蒙版类型、模型等）。 */
export type CompatIssue = {
  id?: string;
  name: string;
  reason: string;
  kind?: 'compat' | 'model';
  feature?: 'blend' | 'mask' | 'model';
};

/** 文本节点的排版信息（#59 数据契约）；原文始终保留在 characters 里。 */
export type SnapshotText = {
  characters: string;
  fontFamily: string;
  fontStyle?: string;
  /** 从 fontStyle 解析出的 CSS 字重；缺省时生成器按 fontStyle 再推断。 */
  fontWeight?: number;
  fontSize: number;
  lineHeight?: { unit: 'PIXELS' | 'PERCENT' | 'AUTO'; value?: number };
  letterSpacing?: { unit: 'PIXELS' | 'PERCENT'; value: number };
  align?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED';
  verticalAlign?: 'TOP' | 'CENTER' | 'BOTTOM';
  color?: SnapshotRGBA;
  textCase?: 'ORIGINAL' | 'UPPER' | 'LOWER' | 'TITLE';
  /**
   * Figma 的文本自动调整方式。`WIDTH_AND_HEIGHT` 是「宽度随文字走」，
   * 这种节点在 Figma 里不会换行；导出时必须禁止换行，否则字体一宽就会折行。
   */
  autoResize?: 'NONE' | 'WIDTH_AND_HEIGHT' | 'HEIGHT' | 'TRUNCATE';
};

/** 3D 模型层在快照里的最小引用（#106）；GLB 与渲染设置由 GenerateInput.models 传入。 */
export type SnapshotModelRef = {
  file?: string;
};

/**
 * 一个图层及其子树的可序列化快照（#59 数据契约）。
 * 本票只填 id／name／kind／x／y／w／h／visible／fill／imageHash／children，
 * 其余字段留给 #62 起的保真扩展。
 */
export type NodeSnapshot = {
  id: string;
  name: string;
  kind: NodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  /** 第一个可见填充；兼容 #59 的单项契约，也是 fills 的第一项。 */
  fill?: SnapshotFill | null;
  /** 全部可见填充，按 Figma 数组顺序（先画的在下）。 */
  fills?: SnapshotFill[];
  imageHash?: string;
  imageScaleMode?: string;
  /** CROP 用的仿射矩阵：把图层归一化坐标映射到图片归一化坐标（#63）。 */
  imageTransform?: SnapshotTransform;
  /** TILE 用的缩放倍数，缺省 1（#63）。 */
  imageScalingFactor?: number;
  /** 图片在图层内的旋转角，90 的倍数（#63）。 */
  imageRotation?: number;
  /**
   * 填充降级原因（#67 评审修复）：角度／菱形渐变无法用 CSS 还原，被按首个色标近似成
   * 纯色时必须带这段原因，报告会把它列进「填充降级」缺项，不许静默。
   */
  fillDegraded?: string;
  /**
   * 图层混合模式（#103）：非普通混合模式原样保留；容器显式设为 NORMAL（区别于 PASS_THROUGH）
   * 时也会保留，以便生成器写 `isolation:isolate` 对齐 Figma 组隔离语义。
   */
  blendMode?: string;
  /** 图层级不透明度，0–1，仅在小于 1 时记录；缺省为 1。 */
  opacity?: number;
  /** 主线程在这一层发现的兼容缺项；隐藏层（含隐藏祖先）不进 issues（#103）。 */
  compatIssues?: SnapshotCompatIssue[];
  rotation?: number;
  /** Power-Slice 造出来的九宫格切片：切比例时图片要跟着切片一起缩放。 */
  nineSlice?: boolean;
  /** 子图层在父 Frame 里被拉伸时的对齐方式（Figma constraints）。 */
  constraintH?: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE';
  constraintV?: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE';
  /** 相对变换矩阵（含翻转）；有它就优先于 rotation。 */
  transform?: CssMatrix;
  /** Frame 是否裁剪超出边界的内容（Figma 的 clipsContent）。 */
  clipsContent?: boolean;
  /** 是否为 Figma 蒙版节点（isMask=true）；被支持的蒙版不会画成前景，而是裁切后续同级。 */
  isMask?: boolean;
  /** Figma 蒙版类型：ALPHA／VECTOR／LUMINANCE。 */
  maskType?: string;
  /** 可还原蒙版的矢量轮廓数据（纯对象，可跨线程序列化）。 */
  maskShape?: SnapshotMaskShape;
  /** 非蒙版自定义矢量形状（VECTOR／STAR／POLYGON／LINE）的轮廓路径，导出为内联 SVG。 */
  vectorPaths?: SnapshotVectorPath[];
  isFlat?: boolean;
  flatReason?: string;
  stroke?: SnapshotStroke | null;
  /** 四角相同半径时的简写。 */
  cornerRadius?: number;
  /** 逐角半径，顺序为左上、右上、右下、左下；与 cornerRadius 同时存在时以它为准。 */
  cornerRadii?: [number, number, number, number];
  effects?: SnapshotEffect[];
  text?: SnapshotText | null;
  /** Pigma 3D 模型标记（#106）；图层仍保留 Figma 预览图填充作降级。 */
  model?: SnapshotModelRef;
  children: NodeSnapshot[];
};

/** 已保留为 DOM 蒙版的节点摘要（#104／#105）。 */
export type MaskLayerReport = {
  id: string;
  name: string;
  maskType: string;
  booleanOperation?: SnapshotBooleanOperation;
  blendMode?: string;
};

/** 打包进惰性组件库的关联主组件／变体来源分类。 */
export type ComponentBundleSource = 'set-variant' | 'prefix-sibling' | 'main';

/** 一条关联主组件／变体快照（随选区导出进入 `<template id="export-components">`）。 */
export type ComponentBundleEntry = {
  setName: string;
  setId?: string;
  variantName: string;
  nodeId: string;
  source: ComponentBundleSource;
  snapshot: NodeSnapshot;
};

/** 导出报告与元数据里的组件库摘要。 */
export type ComponentLibrarySummary = {
  sets: number;
  variants: number;
  skipped: string[];
};

/** 元数据里的组件库目录项：让 AI 在动工前一眼查清有哪些可克隆原稿变体。 */
export type ComponentCatalogEntry = {
  setName: string;
  setId?: string;
  variantName: string;
  nodeId: string;
  source: ComponentBundleSource;
  width: number;
  height: number;
  assets: string[];
  layers: string[];
};

/** 3D 模型层在报告与元数据里的状态摘要（#106／#107）。 */
export type ModelLayerReport = {
  id: string;
  name: string;
  file?: string;
  /** static = 确无内置动画且静态渲染；playing = #107 自动播放；error = 降级失败。 */
  state: 'static' | 'playing' | 'error';
  hasAnimations: boolean;
  animation?: { index: number; name: string; duration: number } | null;
  animations: ModelAnimationSummary[];
  reason?: string;
};

/**
 * 导出报告（#59 数据契约）。
 *
 * 清单字段（`flatLayers`／`downscaled`／`missingFonts`／`hiddenLayers`／`skippedLayers`
 * 以及四类缺项清单）各自只构建一次；`issues` 与 `issueCounts` 由这些清单一次性派生，
 * 面板直接读它们，不再按 `kind` 重数。
 */
export type ExportReport = {
  screens: number;
  layers: number;
  assets: number;
  bytes: number;
  /** 这次导出是否完整：没有缺项为 true，有缺项为 false（#66）。 */
  complete: boolean;
  /** 缺项清单：素材、节点导出、填充降级、字体与混合兼容（#103），逐项带原因。 */
  issues: ReportIssue[];
  /** 各类缺项的条数；与 `issues` 同一次构建，面板的状态栏不再自己过滤。 */
  issueCounts: Record<ReportIssueKind, number>;
  /** 已逐层保留的混合模式图层（#103）：写进 DOM 的 mix-blend-mode 与原始 Figma 枚举。 */
  blendLayers: { id: string; name: string; mode: string; css: string }[];
  flatLayers: { name: string; reason: string }[];
  downscaled: { name: string; from: string; to: string }[];
  /**
   * 未匹配字族（#64／#59）：**只在面板报告里列出，不算缺项**——真正的缺项是
   * 字体子集化失败或字体文件不可用（见 `issues` 里的 `font` 项）。
   */
  missingFonts: { family: string; usedBy: string }[];
  /** 取字节失败的图片素材：记缺项，其余素材照常内嵌（#63）。 */
  missingAssets: { name: string; reason: string }[];
  /** 位图导出失败的节点：与素材缺项分开点名，避免把节点问题误报成图片问题（#66）。 */
  nodeExportFailures: { name: string; reason: string }[];
  /** 填充降级：CSS 还原不了的渐变被近似成纯色时逐层点名（#67）。 */
  degradedPaints: { name: string; reason: string }[];
  /** 3D 模型层清单（#106／#107）：区分真正无动画（static）、自动播放动画（playing）与失败降级（error）。 */
  modelLayers: ModelLayerReport[];
  /** 3D 模型读取/解包/校验失败（#106）：可见层的失败会进入 issues 并置 complete=false。 */
  modelFailures: ModelIssue[];
  /** 已保留为 DOM 蒙版的节点（蒙版自身不画成前景，#104／#105）。 */
  maskLayers: MaskLayerReport[];
  /** 兼容性缺项（如暂不支持的蒙版类型、布尔蒙版等，#104）。 */
  compatIssues: { id?: string; name: string; reason: string; kind: 'compat' | 'model' }[];
  hiddenLayers: string[];
  /** 没有任何可见内容、因此不写进导出稿的空容器图层（#66）。 */
  skippedLayers: string[];
  /** 是否内嵌离线特效运行时（ADR-0004）；开启时为 `pixi-v8`，关闭时为 `null`。 */
  vfxRuntime: VfxRuntimeKind | null;
  /** 随本次导出打包的关联主组件／变体摘要。 */
  componentLibrary: ComponentLibrarySummary;
};

/** 缺项的种类（#66／#67／#103／#104／#106）：素材、节点导出、填充降级、字体、兼容性、3D 模型，都会让导出变成「有缺项」。 */
export type ReportIssueKind = 'asset' | 'node' | 'paint' | 'font' | 'compat' | 'model';

export type ReportIssue = { kind: ReportIssueKind; name: string; reason: string };

/** 一次导出需要的设计稿上下文；时间由调用方注入，保证生成器是纯函数。 */
export type ExportMeta = {
  sourceName: string;
  pageName: string;
  exportedAt: string;
  promptVersion: string;
};

export type GenerateInput = {
  root: NodeSnapshot;
  /** 多选 Frame 合并单文件导出时的全部选区帧（按画布排序）；缺省时按 `[root]` 处理。 */
  roots?: NodeSnapshot[];
  meta: ExportMeta;
  /** 运行时注入的内嵌字体：family/style + 已按本屏字符子集化的 base64 字节。 */
  fonts?: EmbeddedFont[];
  /** 已取到的图片素材，按 hash 注入；生成器不调用 Figma，也不读文件（#63）。 */
  assets?: AssetInput[];
  /** 主线程取字节失败的素材，用于报告缺项原因（#63）。 */
  missingAssets?: MissingAsset[];
  /** UI 线程字体子集化失败的字面，用于报告字体缺项（#66）。 */
  fontFailures?: FontFailure[];
  /** 主线程收集的兼容性缺项（如暂不支持的蒙版类型，#104）。 */
  compatIssues?: CompatIssue[];
  /** UI 线程解包校验通过的 Pigma 3D 模型（#106）。 */
  models?: PreparedModel[];
  /** 3D 模型读取/解包/校验失败清单（#106）。 */
  modelFailures?: ModelIssue[];
  /** 是否内嵌离线 PixiJS v8 + 精选 pixi-filters v6 特效运行时（ADR-0004）；面板默认开启，纯函数调用按需传入。 */
  embedVfxRuntime?: boolean;
  /** 选区实例关联的主组件与同族变体（打包进惰性 `<template id="export-components">`）。 */
  components?: ComponentBundleEntry[];
  /** 收集关联组件时因上限或远程库不可访问而跳过的记录。 */
  componentSkipped?: string[];
};

export type GeneratedExport = { html: string; report: ExportReport };

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/** 图层名、页面名都是用户内容，拼进标签前一律转义。 */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => HTML_ESCAPES[character]);
}

/** 坐标与尺寸写死 px，最多保留两位小数，去掉无意义的尾零。 */
function px(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function colorChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value * 255)));
}

function clampAlpha(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * 颜色登记表：同一颜色只分配一个变量名，值集中写进样式表顶部的 `:root`。
 * 键用 8 位色值加三位小数的 alpha，保证「肉眼一致的颜色」只声明一次。
 */
type RegisteredColor = { name: string; css: string };
type ColorRegistry = Map<string, RegisteredColor>;

function rgbaKey(color: SnapshotRGBA): string {
  return [
    colorChannel(color.r),
    colorChannel(color.g),
    colorChannel(color.b),
    Math.round(clampAlpha(color.a) * 1000) / 1000
  ].join(',');
}

function formatRgba(color: SnapshotRGBA): string {
  const alpha = Math.round(clampAlpha(color.a) * 1000) / 1000;
  const channels = [color.r, color.g, color.b].map(colorChannel).join(', ');
  return alpha >= 1 ? `rgb(${channels})` : `rgba(${channels}, ${alpha})`;
}

function colorVariable(colors: ColorRegistry, color: SnapshotRGBA): string {
  const key = rgbaKey(color);
  const existing = colors.get(key);
  if (existing) return existing.name;
  const name = `--color-${String(colors.size + 1).padStart(2, '0')}`;
  colors.set(key, { name, css: formatRgba(color) });
  return name;
}

function solidColorVariable(colors: ColorRegistry, fill: SnapshotSolidFill): string {
  return colorVariable(colors, { ...fill.color, a: fill.opacity ?? 1 });
}

/** 保留固定小数位，去掉尾零，用于角度、百分比等非整像素数值。 */
function fixed(value: number, digits: number): string {
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function percent(value: number): string {
  return `${fixed(value, 2)}%`;
}

/** CSS 角度规范到 [0, 360)。 */
function cssAngle(degrees: number): string {
  const normalized = ((degrees % 360) + 360) % 360;
  return `${fixed(normalized, 3)}deg`;
}

function gradientStopsCss(fill: SnapshotGradientFill, colors: ColorRegistry, positions: (stop: SnapshotGradientStop) => number): string {
  const opacity = clampAlpha(fill.opacity ?? 1);
  return [...fill.stops]
    .sort((left, right) => left.position - right.position)
    .map(stop => {
      const color = colorVariable(colors, { ...stop.color, a: stop.color.a * opacity });
      return `var(${color}) ${percent(positions(stop))}`;
    })
    .join(', ');
}

/**
 * 线性渐变：gradientTransform 的第一行定义 t = a·u + b·v + c（u／v 是节点归一化坐标）。
 * 颜色沿 t 变化，因此把每个色标的 t 映射到 CSS 渐变线在盒内的取值范围即可。
 */
function linearGradientFunction(fill: SnapshotGradientFill, width: number, height: number, colors: ColorRegistry): string | null {
  if (fill.stops.length === 0) return null;
  const transform = fill.gradientTransform ?? [[1, 0, 0], [0, 1, 0]];
  const [a, b, c] = transform[0];
  if (fill.stops.length === 1) {
    const color = colorVariable(colors, { ...fill.stops[0].color, a: fill.stops[0].color.a * (fill.opacity ?? 1) });
    return `linear-gradient(var(${color}), var(${color}))`;
  }

  const min = c + Math.min(0, a) + Math.min(0, b);
  const max = c + Math.max(0, a) + Math.max(0, b);
  const span = max - min;
  const dx = a / width;
  const dy = b / height;
  if (Math.abs(span) < 1e-9 || Math.hypot(dx, dy) < 1e-12) return null;

  const stops = gradientStopsCss(fill, colors, stop => ((stop.position - min) / span) * 100);
  return `linear-gradient(${cssAngle((Math.atan2(dx, -dy) * 180) / Math.PI)}, ${stops})`;
}

type RadialGeometry = {
  centerX: number;
  centerY: number;
  radiusX: number;
  radiusY: number;
  /** 椭圆 x 轴的旋转角，弧度；屏幕坐标 y 向下，因此正值是顺时针。 */
  angle: number;
};

/**
 * 径向渐变的几何：Figma 的 gradientTransform 把节点归一化空间映射到渐变空间，
 * 渐变空间里圆心是 (0.5, 0.5)、x／y 轴半径都是 0.5。反转矩阵后在像素空间取
 * 圆心与两条轴端点，就得到 CSS 椭圆的中心、半径与旋转角。
 */
function radialGeometry(fill: SnapshotGradientFill, width: number, height: number): RadialGeometry | null {
  const [[a, b, c], [d, e, f]] = fill.gradientTransform ?? [[1, 0, 0], [0, 1, 0]];
  const det = a * e - d * b;
  if (Math.abs(det) < 1e-12) return null;
  const inverse = [
    [e / det, -b / det, (b * f - e * c) / det],
    [-d / det, a / det, (d * c - a * f) / det]
  ];
  const point = (gx: number, gy: number): [number, number] => [
    (inverse[0][0] * gx + inverse[0][1] * gy + inverse[0][2]) * width,
    (inverse[1][0] * gx + inverse[1][1] * gy + inverse[1][2]) * height
  ];
  const [centerX, centerY] = point(0.5, 0.5);
  const [axisX, axisY] = point(1, 0.5);
  const [otherX, otherY] = point(0.5, 1);
  const radiusX = Math.hypot(axisX - centerX, axisY - centerY);
  const radiusY = Math.hypot(otherX - centerX, otherY - centerY);
  if (radiusX < 1e-6 || radiusY < 1e-6) return null;
  return {
    centerX,
    centerY,
    radiusX,
    radiusY,
    angle: Math.atan2(axisY - centerY, axisX - centerX)
  };
}

/** 椭圆的两条轴与页面坐标轴平行（或接近正圆）时，可以直接写成 CSS 径向渐变。 */
function radialIsAxisAligned(geometry: RadialGeometry): boolean {
  if (Math.abs(geometry.radiusX - geometry.radiusY) < 1e-3) return true;
  return Math.abs(Math.sin(geometry.angle)) < 1e-6;
}

function radialStopsCss(fill: SnapshotGradientFill, colors: ColorRegistry): string {
  return gradientStopsCss(fill, colors, stop => stop.position * 100);
}

function radialGradientFunction(fill: SnapshotGradientFill, width: number, height: number, colors: ColorRegistry): string | null {
  if (fill.stops.length === 0) return null;
  if (fill.stops.length === 1) {
    const color = colorVariable(colors, { ...fill.stops[0].color, a: fill.stops[0].color.a * (fill.opacity ?? 1) });
    return `linear-gradient(var(${color}), var(${color}))`;
  }
  const geometry = radialGeometry(fill, width, height);
  if (!geometry) return null;
  return `radial-gradient(ellipse ${px(geometry.radiusX)}px ${px(geometry.radiusY)}px at ${px(geometry.centerX)}px ${px(geometry.centerY)}px, ${radialStopsCss(fill, colors)})`;
}

/** 旋转椭圆用一层被父级圆角裁切的独立填充元素表达，避免 CSS 渐变不能旋转的限制。 */
function rotatedRadialMarkup(
  node: NodeSnapshot,
  fill: SnapshotGradientFill,
  colors: ColorRegistry,
  indent = '      '
): { parts: string[]; markup: string } {
  const geometry = radialGeometry(fill, node.w, node.h)!;
  const angle = fixed((geometry.angle * 180) / Math.PI, 3);
  const radius = borderRadiusCss(node);
  const stop = `radial-gradient(closest-side at 50% 50%, ${radialStopsCss(fill, colors)})`;
  const markup = [
    `${indent}<div class="fill" aria-hidden="true" style="position:absolute;inset:0;overflow:hidden${radius ? `;${radius}` : ''}">`,
    `${indent}  <div class="fill-gradient" style="position:absolute;left:${px(geometry.centerX - geometry.radiusX)}px;top:${px(geometry.centerY - geometry.radiusY)}px;width:${px(geometry.radiusX * 2)}px;height:${px(geometry.radiusY * 2)}px;transform:rotate(${angle}deg);background-image:${stop}"></div>`,
    `${indent}</div>`
  ].join('\n');
  return { parts: [], markup };
}

/** 单个填充在 CSS background-image 里的一层。 */
function fillLayerFunction(fill: SnapshotFill, width: number, height: number, colors: ColorRegistry): string | null {
  if (fill.type === 'SOLID') {
    const color = solidColorVariable(colors, fill);
    return `linear-gradient(var(${color}), var(${color}))`;
  }
  if (fill.type === 'GRADIENT_LINEAR') return linearGradientFunction(fill, width, height, colors);
  if (fill.type === 'GRADIENT_RADIAL') return radialGradientFunction(fill, width, height, colors);
  return null;
}

type Background = { parts: string[]; markup: string | null };

/** 背景声明：单色用 background-color，其余按「上层在前」写成 background-image 多层。 */
function backgroundFor(node: NodeSnapshot, colors: ColorRegistry, indent = '      '): Background {
  const fills = node.fills && node.fills.length > 0 ? node.fills : node.fill ? [node.fill] : [];
  if (fills.length === 0) return { parts: [], markup: null };
  if (fills.length === 1) {
    const fill = fills[0];
    if (fill.type === 'SOLID') {
      return { parts: [`background-color:var(${solidColorVariable(colors, fill)})`], markup: null };
    }
    if (fill.type === 'GRADIENT_RADIAL' && fill.stops.length > 1) {
      const geometry = radialGeometry(fill, node.w, node.h);
      if (geometry && !radialIsAxisAligned(geometry)) return rotatedRadialMarkup(node, fill, colors, indent);
    }
  }
  const layers = [...fills]
    .reverse()
    .map(fill => fillLayerFunction(fill, node.w, node.h, colors))
    .filter((layer): layer is string => Boolean(layer));
  return { parts: layers.length > 0 ? [`background-image:${layers.join(', ')}`] : [], markup: null };
}

/** 四角半径统一成 [左上, 右上, 右下, 左下]，缺省为 0。 */
function cornerRadiiOf(node: NodeSnapshot): [number, number, number, number] {
  if (node.cornerRadii) return node.cornerRadii;
  const radius = typeof node.cornerRadius === 'number' ? node.cornerRadius : 0;
  return [radius, radius, radius, radius];
}

function clampRadius(radius: number, width: number, height: number): number {
  return Math.max(0, Math.min(radius, width / 2, height / 2));
}

/** 圆角矩形路径，供虚线描边的 SVG 使用。 */
function roundedRectPath(x: number, y: number, width: number, height: number, radii: [number, number, number, number]): string {
  const [tl, tr, br, bl] = radii.map(radius => clampRadius(radius, width, height));
  const at = (value: number) => fixed(value, 3);
  const parts = [`M ${at(x + tl)} ${at(y)}`, `L ${at(x + width - tr)} ${at(y)}`];
  if (tr > 0) parts.push(`A ${at(tr)} ${at(tr)} 0 0 1 ${at(x + width)} ${at(y + tr)}`);
  parts.push(`L ${at(x + width)} ${at(y + height - br)}`);
  if (br > 0) parts.push(`A ${at(br)} ${at(br)} 0 0 1 ${at(x + width - br)} ${at(y + height)}`);
  parts.push(`L ${at(x + bl)} ${at(y + height)}`);
  if (bl > 0) parts.push(`A ${at(bl)} ${at(bl)} 0 0 1 ${at(x)} ${at(y + height - bl)}`);
  parts.push(`L ${at(x)} ${at(y + tl)}`);
  if (tl > 0) parts.push(`A ${at(tl)} ${at(tl)} 0 0 1 ${at(x + tl)} ${at(y)}`);
  parts.push('Z');
  return parts.join(' ');
}

function strokeCapOf(stroke: SnapshotStroke): string {
  if (stroke.cap === 'ROUND') return 'round';
  if (stroke.cap === 'SQUARE') return 'square';
  return 'butt';
}

function strokeJoinOf(stroke: SnapshotStroke): string {
  if (stroke.join === 'ROUND') return 'round';
  if (stroke.join === 'BEVEL') return 'bevel';
  return 'miter';
}

/** 实线描边：用 box-shadow 表达，不会挤动子层坐标，也跟随圆角。 */
function strokeShadowValues(node: NodeSnapshot, colors: ColorRegistry): string[] {
  const stroke = node.stroke;
  if (!stroke || stroke.weight <= 0) return [];
  if (stroke.dashPattern && stroke.dashPattern.length > 0) return [];
  const color = solidColorVariable(colors, stroke.paint);
  const weight = stroke.weight;
  if (stroke.align === 'INSIDE') return [`inset 0 0 0 ${px(weight)}px var(${color})`];
  if (stroke.align === 'OUTSIDE') return [`0 0 0 ${px(weight)}px var(${color})`];
  const half = px(weight / 2);
  return [`0 0 0 ${half}px var(${color})`, `inset 0 0 0 ${half}px var(${color})`];
}

/** 投影／内阴影：Figma 的 offset、blur、spread 与 CSS box-shadow 一一对应。 */
function effectShadowValues(node: NodeSnapshot, colors: ColorRegistry): string[] {
  const values: string[] = [];
  for (const effect of node.effects ?? []) {
    if (effect.type !== 'DROP_SHADOW' && effect.type !== 'INNER_SHADOW') continue;
    const color = colorVariable(colors, effect.color);
    const inset = effect.type === 'INNER_SHADOW' ? 'inset ' : '';
    values.push(`${inset}${px(effect.offsetX)}px ${px(effect.offsetY)}px ${px(effect.radius)}px ${px(effect.spread)}px var(${color})`);
  }
  return values;
}

/** 描边与投影共用一个 box-shadow 属性，避免后写的覆盖先写的。 */
function boxShadowParts(node: NodeSnapshot, colors: ColorRegistry): string[] {
  const values = [...strokeShadowValues(node, colors), ...effectShadowValues(node, colors)];
  return values.length > 0 ? [`box-shadow:${values.join(', ')}`] : [];
}

/** 图层模糊作用于元素与子层；背景模糊只模糊元素背后的内容。 */
function filterParts(node: NodeSnapshot): string[] {
  const filters = (node.effects ?? [])
    .filter((effect): effect is SnapshotBlurEffect => effect.type === 'LAYER_BLUR' && effect.radius > 0)
    .map(effect => `blur(${px(effect.radius)}px)`);
  const backdrops = (node.effects ?? [])
    .filter((effect): effect is SnapshotBlurEffect => effect.type === 'BACKGROUND_BLUR' && effect.radius > 0)
    .map(effect => `blur(${px(effect.radius)}px)`);
  const parts: string[] = [];
  if (filters.length > 0) parts.push(`filter:${filters.join(' ')}`);
  if (backdrops.length > 0) parts.push(`backdrop-filter:${backdrops.join(' ')}`);
  return parts;
}

/** 虚线描边：CSS 边框不支持自定义虚线间隔，改用描边路径的 SVG。 */
function dashedStrokeMarkup(node: NodeSnapshot, colors: ColorRegistry): string | null {
  const stroke = node.stroke;
  if (!stroke || stroke.weight <= 0 || !stroke.dashPattern || stroke.dashPattern.length === 0) return null;
  const weight = stroke.weight;
  const pad = stroke.align === 'CENTER' ? weight / 2 : stroke.align === 'OUTSIDE' ? weight : 0;
  const width = node.w + pad * 2;
  const height = node.h + pad * 2;
  const radii = cornerRadiiOf(node).map(radius => {
    if (stroke.align === 'INSIDE') return Math.max(0, radius - weight / 2);
    if (stroke.align === 'OUTSIDE') return radius + weight / 2;
    return radius;
  });
  // 描边路径是线宽的中心线：内描边向内缩半个线宽，外描边向外扩半个线宽。
  const shift = stroke.align === 'INSIDE' ? weight / 2 : stroke.align === 'OUTSIDE' ? -weight / 2 : 0;
  const pathWidth = stroke.align === 'OUTSIDE' ? node.w + weight : stroke.align === 'INSIDE' ? node.w - weight : node.w;
  const pathHeight = stroke.align === 'OUTSIDE' ? node.h + weight : stroke.align === 'INSIDE' ? node.h - weight : node.h;
  const path = roundedRectPath(
    pad + shift,
    pad + shift,
    Math.max(0.001, pathWidth),
    Math.max(0.001, pathHeight),
    radii as [number, number, number, number]
  );
  const color = solidColorVariable(colors, stroke.paint);
  const dash = stroke.dashPattern.map(value => fixed(value, 3)).join(' ');
  return [
    `      <svg class="stroke" aria-hidden="true" focusable="false" viewBox="0 0 ${fixed(width, 3)} ${fixed(height, 3)}" style="position:absolute;left:${px(-pad)}px;top:${px(-pad)}px;width:${px(width)}px;height:${px(height)}px;overflow:visible;pointer-events:none">`,
    `        <path d="${path}" fill="none" style="stroke:var(${color})" stroke-width="${fixed(weight, 3)}" stroke-dasharray="${dash}" stroke-linecap="${strokeCapOf(stroke)}" stroke-linejoin="${strokeJoinOf(stroke)}"/>`,
    '      </svg>'
  ].join('\n');
}

/** 位置与尺寸写死在行内样式里：一律 px，不做流式布局。 */
function positionParts(node: NodeSnapshot): string[] {
  // 有相对变换矩阵（旋转／翻转）时，位置由矩阵自己给出，left／top 归零。
  const left = node.transform ? 0 : node.x;
  const top = node.transform ? 0 : node.y;
  return [
    'position:absolute',
    `left:${px(left)}px`,
    `top:${px(top)}px`,
    `width:${px(node.w)}px`,
    `height:${px(node.h)}px`
  ];
}

/**
 * Figma 的 rotation 是逆时针正值，CSS 的 rotate 是顺时针正值，符号相反；画布根节点不旋转。
 *
 * 两点必须一起处理，否则看起来像"整个图层被翻到别处去了"：
 * 1. Figma 的 x/y 是节点**旋转后包围盒**的左上角，CSS 元素仍按未旋转的宽高布局，
 *    所以先按包围盒尺寸算出中心差，用 translate 补回去；
 * 2. 绕自身中心旋转（`transform-origin: 50% 50%`）。绕左上角旋转在 θ=180° 时
 *    会整整偏移一个自身尺寸，这也是"位置和方向都对不上"的典型症状。
 */
function rotationParts(node: NodeSnapshot, options: { stage?: boolean } = {}): string[] {
  if (options.stage) return [];
  // 有完整矩阵时直接用矩阵：它同时带旋转、翻转和位移，比单独一个角度精确。
  if (node.transform) {
    const [a, b, c, d, e, f] = node.transform.map(value => px(value));
    return [`transform:matrix(${a}, ${b}, ${c}, ${d}, ${e}, ${f})`, 'transform-origin:0 0'];
  }
  const rotation = node.rotation;
  if (typeof rotation !== 'number' || Math.abs(rotation) <= 0.001) return [];
  const radians = (Math.abs(rotation) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const boxWidth = node.w * cos + node.h * sin;
  const boxHeight = node.w * sin + node.h * cos;
  const dx = (boxWidth - node.w) / 2;
  const dy = (boxHeight - node.h) / 2;
  const shift = Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01 ? `translate(${px(dx)}px, ${px(dy)}px) ` : '';
  return [`transform:${shift}rotate(${px(-rotation)}deg)`, 'transform-origin:50% 50%'];
}

/** 圆角与父级裁剪：普通图层与文本图层共用；圆角 CSS 只有 `src/css.ts` 一份实现。 */
function clipParts(node: NodeSnapshot): string[] {
  const parts: string[] = [];
  const radius = borderRadiusCss(node);
  if (radius) parts.push(radius);
  if (node.clipsContent) parts.push('overflow:hidden');
  return parts;
}

/** 已支持的图层混合模式写成 CSS；若已提升到祖先蒙版容器，内层不再重复写 mix-blend-mode。 */
function blendModeParts(node: NodeSnapshot, liftedBlend?: string): string[] {
  const css = layerBlendCss(node.blendMode);
  if (!css || css === liftedBlend) return [];
  return [`mix-blend-mode:${css}`];
}

/** 图层级不透明度：仅在小于 1 时写出，避免给全不透明图层额外创建 stacking context。 */
function opacityParts(node: NodeSnapshot): string[] {
  if (typeof node.opacity === 'number' && Number.isFinite(node.opacity) && node.opacity < 1) {
    return [`opacity:${fixed(clampAlpha(node.opacity), 3)}`];
  }
  return [];
}

/** 容器显式设为 NORMAL（区别于 PASS_THROUGH 或缺省）时隔离内部混合，与 Figma 语义一致。 */
function isolationParts(node: NodeSnapshot): string[] {
  if (node.blendMode === 'NORMAL' && node.children.length > 0 && !node.isFlat) {
    return ['isolation:isolate'];
  }
  return [];
}

/** 普通图层的行内样式：几何、圆角／裁剪、旋转、混合模式、隔离、不透明度、背景、描边投影与模糊。 */
function layerStyle(
  node: NodeSnapshot,
  colors: ColorRegistry,
  options: { stage?: boolean; background?: Background; liftedBlend?: string } = {}
): string {
  const parts = [
    ...positionParts(node),
    ...clipParts(node),
    ...rotationParts(node, options),
    ...blendModeParts(node, options.liftedBlend),
    ...isolationParts(node),
    ...opacityParts(node),
    ...(options.background ?? backgroundFor(node, colors)).parts,
    ...boxShadowParts(node, colors),
    ...filterParts(node)
  ];
  return parts.join(';');
}

/** 隐藏层保留结构，但默认不显示；单独写属性，方便后续按图层打开。 */
function hiddenAttribute(node: NodeSnapshot): string {
  return node.visible ? '' : ' data-hidden="1"';
}

/**
 * 字体变量登记表：同一个 family 只分配一个 `--font-NN`，
 * 值集中在样式表顶部声明，文本图层只引用变量。
 */
type FontRegistry = Map<string, { name: string; family: string }>;

function fontVariable(fonts: FontRegistry, family: string): string {
  const key = family.trim().toLowerCase();
  const existing = fonts.get(key);
  if (existing) return existing.name;
  const name = `--font-${String(fonts.size + 1).padStart(2, '0')}`;
  fonts.set(key, { name, family });
  return name;
}

/** CSS 字符串字面量：字体族名可能含引号或反斜杠，必须转义。 */
function cssString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ')}"`;
}

/** 行内 style 属性里的字体名用单引号，避免双引号提前闭合 HTML 属性。 */
function cssStringSingle(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\a ')}'`;
}

/** Figma 的行高单位：像素写 px，百分比原样给 CSS，AUTO 用 normal。 */
function lineHeightCss(text: SnapshotText): string {
  const lineHeight = text.lineHeight;
  if (!lineHeight || lineHeight.unit === 'AUTO' || typeof lineHeight.value !== 'number' || !Number.isFinite(lineHeight.value)) {
    return 'normal';
  }
  return lineHeight.unit === 'PERCENT' ? `${fixed(lineHeight.value, 3)}%` : `${px(lineHeight.value)}px`;
}

/** Figma 的百分比字距是相对字号的比例，CSS 只支持长度，换算成 px。 */
function letterSpacingCss(text: SnapshotText): string | null {
  const spacing = text.letterSpacing;
  if (!spacing || !Number.isFinite(spacing.value) || Math.abs(spacing.value) < 0.001) return null;
  const value = spacing.unit === 'PERCENT' ? (spacing.value / 100) * text.fontSize : spacing.value;
  return `letter-spacing:${px(value)}px`;
}

/** 文本颜色：优先 text.color，退化到文本节点自己的第一个纯色填充（不是背景色）。 */
function textColorOf(node: NodeSnapshot): SnapshotRGBA | null {
  const text = node.text;
  if (text?.color) return text.color;
  const fill = node.fill;
  if (fill && fill.type === 'SOLID') return { ...fill.color, a: fill.opacity ?? 1 };
  return null;
}

/**
 * 文本图层：渲染成真实可选文本。
 *
 * 文本节点的 fills 是字色而不是盒背景，因此这里不写 background、描边与 box-shadow；
 * 位置尺寸仍按设计稿写死，字体由字体包按 family 匹配，没匹配上时带 data-font-missing。
 * 原文始终写进 data-text，改结构后仍能还原文案。
 */
/**
 * 文本在设计稿里是不是单行：没有显式换行，且节点高度只装得下一行。
 *
 * 设计稿用的是设计字体，导出时可能落到更宽的兜底字体；这时单行标题一旦按盒宽换行，
 * 观感会比溢出更糟（Figma 里它明明是完整一行）。行高未知时按 1.2 倍字号估算。
 */
function isSingleLineText(node: NodeSnapshot, text: SnapshotText): boolean {
  const characters = typeof text.characters === 'string' ? text.characters : '';
  if (characters.length === 0 || characters.includes('\n')) return false;
  const fontSize = Number.isFinite(text.fontSize) && text.fontSize > 0 ? text.fontSize : 0;
  const height = Number.isFinite(node.h) && node.h > 0 ? node.h : 0;
  if (fontSize <= 0 || height <= 0) return false;
  const lineHeight = text.lineHeight;
  const lineHeightPx =
    lineHeight?.unit === 'PIXELS' && typeof lineHeight.value === 'number' && lineHeight.value > 0
      ? lineHeight.value
      : lineHeight?.unit === 'PERCENT' && typeof lineHeight.value === 'number' && lineHeight.value > 0
        ? (fontSize * lineHeight.value) / 100
        : fontSize * 1.2;
  if (lineHeightPx <= 0) return false;
  return height < lineHeightPx * 1.6;
}

/** 文本图层：渲染成真实可选文本。 */
function renderTextLayer(node: NodeSnapshot, ctx: RenderContext): string {
  const { depth, state, effectivelyVisible, liftedBlend } = ctx;
  if (!node.visible) state.hiddenLayers.push(node.name);
  state.layers += 1;
  recordDegradedFill(node, state);
  recordBlendAndCompat(node, state, effectivelyVisible);
  const text = node.text as SnapshotText;
  const assignment = state.fontPlan.assignments[node.id];
  // 宽度随文字走的节点在 Figma 里不换行：字体比设计稿宽时必须溢出而不是折行。
  const autoWidth = text.autoResize === 'WIDTH_AND_HEIGHT';
  const truncate = text.autoResize === 'TRUNCATE';
  // 设计稿里本来就是单行的标题也不该折行：字体比设计稿宽时，折行比溢出更难看出问题。
  const singleLine = isSingleLineText(node, text);
  const nowrap = autoWidth || truncate || singleLine;
  const parts = [
    ...positionParts(node),
    'overflow:visible',
    nowrap ? 'white-space:pre' : 'white-space:pre-wrap',
    ...(autoWidth ? ['width:auto'] : []),
    ...rotationParts(node),
    ...blendModeParts(node, liftedBlend),
    ...opacityParts(node)
  ];
  if (truncate) {
    parts.push('overflow:hidden');
    parts.push('text-overflow:ellipsis');
  }

  if (assignment?.embedded) {
    parts.push(`font-family:var(${fontVariable(state.fontVariables, assignment.family)}), sans-serif`);
  } else {
    const family = assignment?.family || text.fontFamily || 'sans-serif';
    parts.push(`font-family:${cssStringSingle(family)}, sans-serif`);
  }
  if (Number.isFinite(text.fontSize) && text.fontSize > 0) parts.push(`font-size:${px(text.fontSize)}px`);
  parts.push(`line-height:${lineHeightCss(text)}`);
  parts.push(`font-weight:${assignment?.weight ?? styleWeight(text.fontStyle ?? '')}`);
  if (assignment?.italic) parts.push('font-style:italic');
  const letterSpacing = letterSpacingCss(text);
  if (letterSpacing) parts.push(letterSpacing);
  if (text.align === 'CENTER') parts.push('text-align:center');
  else if (text.align === 'RIGHT') parts.push('text-align:right');
  else if (text.align === 'JUSTIFIED') parts.push('text-align:justify');
  // Figma 的垂直对齐只有 TOP／CENTER／BOTTOM；默认 TOP 不需要 flex。
  if (text.verticalAlign === 'CENTER' || text.verticalAlign === 'BOTTOM') {
    parts.push('display:flex');
    parts.push('flex-direction:column');
    parts.push(`justify-content:${text.verticalAlign === 'CENTER' ? 'center' : 'flex-end'}`);
  }
  if (text.textCase === 'UPPER') parts.push('text-transform:uppercase');
  else if (text.textCase === 'LOWER') parts.push('text-transform:lowercase');
  else if (text.textCase === 'TITLE') parts.push('text-transform:capitalize');
  const color = textColorOf(node);
  if (color) parts.push(`color:var(${colorVariable(state.colors, color)})`);
  if (node.stroke && node.stroke.weight > 0) {
    const strokeVar = solidColorVariable(state.colors, node.stroke.paint);
    // CSS -webkit-text-stroke 始终居中描边；OUTSIDE 配合 paint-order:stroke fill 用 2× 线宽让填充盖住内半边，
    // 外露部分恰好等于设计稿描边宽度且不吃字。
    if (node.stroke.align === 'OUTSIDE') {
      parts.push(`-webkit-text-stroke:${px(node.stroke.weight * 2)}px var(${strokeVar})`);
      parts.push('paint-order:stroke fill');
    } else {
      parts.push(`-webkit-text-stroke:${px(node.stroke.weight)}px var(${strokeVar})`);
    }
  }
  const textShadows = (node.effects ?? [])
    .filter((effect): effect is SnapshotShadowEffect => effect.type === 'DROP_SHADOW')
    .map(effect => {
      const shadowVar = colorVariable(state.colors, effect.color);
      return `${px(effect.offsetX)}px ${px(effect.offsetY)}px ${px(Math.max(0, effect.radius))}px var(${shadowVar})`;
    });
  if (textShadows.length > 0) parts.push(`text-shadow:${textShadows.join(', ')}`);

  const missing =
    assignment?.missingFamily !== undefined ? ` data-font-missing="${escapeHtml(assignment.missingFamily)}"` : '';
  return renderElement({
    node,
    depth,
    className: 'layer layer-text',
    style: parts.join(';'),
    attributes: `${missing} data-text="${escapeHtml(text.characters)}"`,
    rawText: escapeHtml(text.characters)
  });
}

type MaskRegistry = Map<string, { name: string; uri: string }>;

function maskVariable(masks: MaskRegistry, svg: string): string {
  const existing = masks.get(svg);
  if (existing) return existing.name;
  const name = `--mask-${String(masks.size + 1).padStart(2, '0')}`;
  masks.set(svg, { name, uri: `url("data:image/svg+xml,${encodeURIComponent(svg)}")` });
  return name;
}

/** 校验蒙版形状是否非空有效（支持矢量路径集合与布尔组合，#104／#105）。 */
function hasValidMaskShape(shape: SnapshotMaskShape | undefined): boolean {
  if (!shape) return false;
  if (shape.kind === 'paths') return shape.paths.length > 0;
  if (shape.kind === 'boolean') {
    return shape.children.length > 0 && shape.children.every(child => hasValidMaskShape(child.shape));
  }
  return false;
}

/** 只有可见且带有效轮廓的 ALPHA 蒙版才在生成器里生成 DOM 蒙版容器。 */
function isActiveAlphaMask(node: NodeSnapshot): boolean {
  return (
    node.visible === true &&
    node.isMask === true &&
    node.maskType === 'ALPHA' &&
    hasValidMaskShape(node.maskShape)
  );
}

type MaskSvgContext = {
  defs: string[];
  nextId: number;
  minX: number;
  minY: number;
  boxW: number;
  boxH: number;
};

function wrapMaskChild(child: SnapshotMaskChild, inner: string): string {
  if (child.transform) {
    const [a, b, c, d, e, f] = child.transform.map(value => fixed(value, 4));
    return `<g transform="matrix(${a} ${b} ${c} ${d} ${e} ${f})">${inner}</g>`;
  }
  if (Math.abs(child.x) > 1e-4 || Math.abs(child.y) > 1e-4) {
    return `<g transform="translate(${fixed(child.x, 3)} ${fixed(child.y, 3)})">${inner}</g>`;
  }
  return inner;
}

function renderMaskShapeMarkup(
  shape: SnapshotMaskShape,
  ctx: MaskSvgContext,
  fillColor: '#fff' | '#000' = '#fff'
): string {
  if (shape.kind === 'paths') {
    return shape.paths
      .map(entry => {
        const fillRule = entry.windingRule === 'EVENODD' ? 'evenodd' : 'nonzero';
        return `<path d="${escapeHtml(entry.data)}" fill="${fillColor}" fill-rule="${fillRule}"/>`;
      })
      .join('');
  }

  const children = shape.children;
  if (children.length === 0) return '';

  const maskAttrs = `maskUnits="userSpaceOnUse" x="${fixed(ctx.minX, 3)}" y="${fixed(ctx.minY, 3)}" width="${fixed(ctx.boxW, 3)}" height="${fixed(ctx.boxH, 3)}"`;
  const fullWhiteRect = `<rect x="${fixed(ctx.minX, 3)}" y="${fixed(ctx.minY, 3)}" width="${fixed(ctx.boxW, 3)}" height="${fixed(ctx.boxH, 3)}" fill="#fff"/>`;

  if (shape.operation === 'UNION') {
    return children
      .map(child => wrapMaskChild(child, renderMaskShapeMarkup(child.shape, ctx, fillColor)))
      .join('');
  }

  if (shape.operation === 'SUBTRACT') {
    const base = wrapMaskChild(children[0], renderMaskShapeMarkup(children[0].shape, ctx, fillColor));
    if (children.length === 1) return base;
    const cutters = children
      .slice(1)
      .map(child => wrapMaskChild(child, renderMaskShapeMarkup(child.shape, ctx, '#000')))
      .join('');
    const id = `bm-${ctx.nextId++}`;
    ctx.defs.push(`<mask id="${id}" ${maskAttrs}>${fullWhiteRect}${cutters}</mask>`);
    return `<g mask="url(#${id})">${base}</g>`;
  }

  if (shape.operation === 'INTERSECT') {
    let current = wrapMaskChild(children[0], renderMaskShapeMarkup(children[0].shape, ctx, fillColor));
    for (let i = 1; i < children.length; i += 1) {
      const clipShape = wrapMaskChild(children[i], renderMaskShapeMarkup(children[i].shape, ctx, '#fff'));
      const id = `bm-${ctx.nextId++}`;
      ctx.defs.push(`<mask id="${id}" ${maskAttrs}>${clipShape}</mask>`);
      current = `<g mask="url(#${id})">${current}</g>`;
    }
    return current;
  }

  // EXCLUDE (XOR): 逐项折叠 A ⊕ B = (A \ B) ∪ (B \ A)。
  const renderExcludePair = (
    leftWhite: string,
    leftBlack: string,
    rightWhite: string,
    rightBlack: string
  ): string => {
    const idA = `bm-${ctx.nextId++}`;
    const idB = `bm-${ctx.nextId++}`;
    ctx.defs.push(`<mask id="${idA}" ${maskAttrs}>${fullWhiteRect}${rightBlack}</mask>`);
    ctx.defs.push(`<mask id="${idB}" ${maskAttrs}>${fullWhiteRect}${leftBlack}</mask>`);
    return `<g mask="url(#${idA})">${leftWhite}</g><g mask="url(#${idB})">${rightWhite}</g>`;
  };
  let accWhite = wrapMaskChild(children[0], renderMaskShapeMarkup(children[0].shape, ctx, fillColor));
  let accBlack = wrapMaskChild(children[0], renderMaskShapeMarkup(children[0].shape, ctx, '#000'));
  for (let i = 1; i < children.length; i += 1) {
    const nextWhite = wrapMaskChild(children[i], renderMaskShapeMarkup(children[i].shape, ctx, fillColor));
    const nextBlack = wrapMaskChild(children[i], renderMaskShapeMarkup(children[i].shape, ctx, '#000'));
    const combinedWhite = renderExcludePair(accWhite, accBlack, nextWhite, nextBlack);
    if (i < children.length - 1) {
      const nextWhiteAsBlack = wrapMaskChild(children[i], renderMaskShapeMarkup(children[i].shape, ctx, '#000'));
      const accWhiteAsBlack = accBlack;
      accBlack = renderExcludePair(accWhiteAsBlack, accBlack, nextWhiteAsBlack, nextBlack);
    }
    accWhite = combinedWhite;
  }
  return accWhite;
}

/** 估算蒙版形状的坐标覆盖范围，确保布尔 SVG <mask> 的 maskUnits 覆盖全部子路径。 */
function maskShapeBounds(mask: NodeSnapshot): { minX: number; minY: number; boxW: number; boxH: number } {
  let minX = 0;
  let minY = 0;
  let maxX = Math.max(0.001, mask.w);
  let maxY = Math.max(0.001, mask.h);
  const expand = (shape: SnapshotMaskShape | undefined, ox: number, oy: number): void => {
    if (!shape || shape.kind !== 'boolean') return;
    for (const child of shape.children) {
      const cx = ox + child.x;
      const cy = oy + child.y;
      minX = Math.min(minX, cx);
      minY = Math.min(minY, cy);
      maxX = Math.max(maxX, cx + child.w);
      maxY = Math.max(maxY, cy + child.h);
      expand(child.shape, cx, cy);
    }
  };
  expand(mask.maskShape, 0, 0);
  return { minX, minY, boxW: Math.max(0.001, maxX - minX), boxH: Math.max(0.001, maxY - minY) };
}

/** 把矢量或布尔蒙版的形状拼成白色填充的 SVG，供 CSS mask-image (mask-mode: alpha) 使用。 */
function buildMaskSvg(
  mask: NodeSnapshot,
  parentW: number,
  parentH: number
): { svg: string; posX: number; posY: number; sizeW: number; sizeH: number } {
  const bounds = maskShapeBounds(mask);
  const ctx: MaskSvgContext = { defs: [], nextId: 1, ...bounds };
  const shapeMarkup = mask.maskShape ? renderMaskShapeMarkup(mask.maskShape, ctx, '#fff') : '';
  const defsMarkup = ctx.defs.length > 0 ? `<defs>${ctx.defs.join('')}</defs>` : '';

  if (mask.transform) {
    const [a, b, c, d, e, f] = mask.transform.map(value => fixed(value, 4));
    const vw = Math.max(0.001, parentW);
    const vh = Math.max(0.001, parentH);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fixed(vw, 3)} ${fixed(vh, 3)}" width="${fixed(vw, 3)}" height="${fixed(vh, 3)}">${defsMarkup}<g transform="matrix(${a} ${b} ${c} ${d} ${e} ${f})">${shapeMarkup}</g></svg>`;
    return { svg, posX: 0, posY: 0, sizeW: vw, sizeH: vh };
  }

  const mw = Math.max(0.001, mask.w);
  const mh = Math.max(0.001, mask.h);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fixed(mw, 3)} ${fixed(mh, 3)}" width="${fixed(mw, 3)}" height="${fixed(mh, 3)}">${defsMarkup}${shapeMarkup}</svg>`;
  return { svg, posX: mask.x, posY: mask.y, sizeW: mw, sizeH: mh };
}

type RenderState = {
  /** 实际写进 HTML 的图层元素数（含 stage 与隐藏层）。 */
  layers: number;
  /** 保留结构但不显示的图层；顺序与 DOM 一致。 */
  hiddenLayers: string[];
  /** 没有任何可见内容、不写进导出稿的空容器（#66）；顺序与图层树一致。 */
  skippedLayers: string[];
  /** 被整块贴图的图层与触发原因（#65）。 */
  flatLayers: { name: string; reason: string }[];
  /** CSS 还原不了的填充被近似时逐层点名（#67）。 */
  degradedPaints: { name: string; reason: string }[];
  /** 已逐层保留的混合模式图层（#103），按文档顺序。 */
  blendLayers: { id: string; name: string; mode: string; css: string }[];
  /** 逐层兼容缺项（#103）；隐藏层（含隐藏祖先）不计。 */
  compatIssues: { id?: string; name: string; reason: string; kind: 'compat' | 'model' }[];
  /** 已保留为静态 CSS mask wrapper 的蒙版（#104／#105）。 */
  maskLayers: MaskLayerReport[];
  /** 渲染过程中登记的颜色变量。 */
  colors: ColorRegistry;
  /** 渲染过程中登记的 SVG 蒙版变量（#104）。 */
  masks: MaskRegistry;
  /** 文本节点的字面分配与未匹配字族（#64）。 */
  fontPlan: FontPlan;
  /** 渲染过程中登记的字体变量（#64）。 */
  fontVariables: FontRegistry;
  /** 这一屏内嵌的图片素材表（#63）。 */
  assets: AssetTable;
  /** 按 nodeId 索引的已校验 3D 模型（#106）。 */
  modelsById: Map<string, PreparedModel>;
  /** 按 nodeId 索引的 3D 模型失败原因（#106）。 */
  modelFailuresById: Map<string, ModelIssue>;
  /** 实际挂在 DOM 图层上的模型（按渲染顺序收集，写入 #model-payload）。 */
  usedModels: PreparedModel[];
  /** 报告与元数据里的模型层清单（#106）。 */
  modelLayers: ModelLayerReport[];
  /** 可见模型层的失败清单（进入 issues 并置 complete=false）。 */
  visibleModelFailures: ModelIssue[];
};

/** 递归渲染图层时共享的上下文，避免多层函数透传零散位置参数。 */
type RenderContext = {
  depth: number;
  state: RenderState;
  effectivelyVisible: boolean;
  liftedBlend?: string;
};

/**
 * 空容器图层：FRAME／GROUP 没有任何子层，自己也没有填充、图片、描边、效果或文本，
 * 写进导出稿只会得到一个空 div，对观感没有任何贡献。
 *
 * 只跳过「可见的空容器」：不可见图层要保留结构（之后做交互时可直接打开），
 * 有子层的容器即使自己没有填充也要保留（子层可能溢出容器显示）。
 */
function isEmptyContainer(node: NodeSnapshot): boolean {
  if (!node.visible) return false;
  if (node.kind !== 'FRAME' && node.kind !== 'GROUP') return false;
  if (node.isFlat) return false;
  if (node.children.length > 0) return false;
  if (node.fill || (node.fills && node.fills.length > 0)) return false;
  if (node.imageHash || node.stroke || node.text || node.model) return false;
  return !(node.effects && node.effects.length > 0);
}

/** 整块贴图的报告原因；缺省时也不能让报告里出现空字符串。 */
function flatReasonOf(node: NodeSnapshot): string {
  return node.flatReason && node.flatReason.trim() ? node.flatReason : '整块贴图';
}

/** 整块贴图层的标记：AI 与人在导出稿里都能看出这里内部不可拆。 */
function flatAttributes(node: NodeSnapshot): string {
  if (!node.isFlat) return '';
  return ` data-flat="1" data-flat-reason="${escapeHtml(flatReasonOf(node))}"`;
}

/** 已支持的图层混合模式标记（#103）：便于脚本与 AI 定位动效光效层。 */
function blendAttribute(node: NodeSnapshot): string {
  const css = layerBlendCss(node.blendMode);
  return css ? ` data-blend="${escapeHtml(css)}"` : '';
}

function layerClass(node: NodeSnapshot, base: string): string {
  return node.isFlat ? `${base} ${base}-flat` : base;
}

/** 图层在父 Frame 里的对齐方式；MIN/MIN 是默认值，不写进 HTML。 */
function constraintAttributes(node: NodeSnapshot): string {
  const parts: string[] = [];
  if (node.constraintH && node.constraintH !== 'MIN') parts.push(`data-ch="${node.constraintH}"`);
  if (node.constraintV && node.constraintV !== 'MIN') parts.push(`data-cv="${node.constraintV}"`);
  // 组按 Figma 的行为整体缩放子层，而不是逐个套约束。
  if (node.kind === 'GROUP') parts.push('data-kind="GROUP"');
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

/** 统一组装一个图层元素：opening、行内样式、内部标记与 closing（stage／图层／文本共用）。 */
function renderElement(options: {
  node: NodeSnapshot;
  depth: number;
  className: string;
  style: string;
  /** 文本层额外属性：`data-font-missing` 与 `data-text`。 */
  attributes?: string;
  /** 元素内部的标记：背景、图片、虚线、子层。 */
  inner?: string[];
  /** 文本正文；直接拼在 opening 之后，避免换行被 `pre-wrap` 渲染出来。 */
  rawText?: string;
}): string {
  const indent = '  '.repeat(options.depth);
  const opening = `${indent}<div class="${options.className}" data-layer="${escapeHtml(options.node.name)}" data-node-id="${escapeHtml(options.node.id)}"${hiddenAttribute(options.node)}${flatAttributes(options.node)}${blendAttribute(options.node)}${constraintAttributes(options.node)}${options.attributes ?? ''} style="${options.style}">`;
  if (options.rawText !== undefined) return `${opening}${options.rawText}</div>`;
  const inner = options.inner ?? [];
  if (inner.length === 0) return `${opening}</div>`;
  return [opening, ...inner, `${indent}</div>`].join('\n');
}

/** 判断图层自身是否绘制可见像素（而非纯结构容器如旋转点 Frame）。 */
function isPaintedNode(node: NodeSnapshot): boolean {
  if (node.isFlat) return true;
  if (node.fill || (node.fills && node.fills.length > 0)) return true;
  if (node.imageHash || node.text || node.model) return true;
  if (node.stroke && node.stroke.weight > 0) return true;
  return Boolean(node.effects && node.effects.length > 0);
}

type MaskBlendPlan =
  | { kind: 'none' }
  | { kind: 'lift'; css: string }
  | { kind: 'mixed'; blockedLayers: { id: string; name: string; css: string }[] };

/**
 * 分析被蒙版包裹的子树内混合模式分布（#105）：
 * CSS `mask-image` 会建立隔离 stacking context，子层 `mix-blend-mode` 看不到蒙版外的底图。
 * - 若所有可见绘制层共用同一种支持的混合模式（如自动购买边框内的两层 COLOR_DODGE 高光），
 *   把该 `mix-blend-mode` 提升到静态 `.layer-mask` 本身，内层不再重复写，即可同时保裁切与外部混合；
 * - 若同一蒙版子树内混用普通绘制层与混合绘制层（或多种不同混合模式），无法单层提升，
 *   按受影响的混合层记 compatIssues，绝不静默丢弃外部混合语义。
 */
function analyzeMaskBlend(targets: NodeSnapshot[]): MaskBlendPlan {
  const blendModes = new Set<string>();
  let hasNormalPainted = false;
  const blendedLayers: { id: string; name: string; css: string }[] = [];

  const walk = (node: NodeSnapshot, inheritedBlend: string | null): void => {
    if (!node.visible) return;
    if (isActiveAlphaMask(node)) return;
    const ownCss = layerBlendCss(node.blendMode);
    const effective = ownCss ?? inheritedBlend;
    if (ownCss) {
      blendedLayers.push({ id: node.id, name: node.name, css: ownCss });
    }
    if (isPaintedNode(node)) {
      if (effective) blendModes.add(effective);
      else hasNormalPainted = true;
    }
    if (node.isFlat) return;
    for (const child of node.children) walk(child, effective);
  };

  for (const target of targets) walk(target, null);
  if (blendModes.size === 0) return { kind: 'none' };
  if (blendModes.size === 1 && !hasNormalPainted) {
    return { kind: 'lift', css: [...blendModes][0] };
  }
  return { kind: 'mixed', blockedLayers: blendedLayers };
}

/**
 * 按 Figma 同级蒙版作用域渲染子层列表（#104／#105）：
 * - 蒙版前的兄弟不受影响；
 * - 遇到可见矢量／布尔 Alpha 蒙版时，不把它画成前景，而是开启一个静态 `.layer-mask` 包住后续同级，
 *   直到父级结束或遇到下一个可见蒙版；
 * - 隐藏蒙版不生效，照常保留隐藏结构。
 */
function renderChildren(parent: NodeSnapshot, ctx: RenderContext): string[] {
  const { depth, state, effectivelyVisible, liftedBlend } = ctx;
  const output: string[] = [];
  let active: { mask: NodeSnapshot; targets: NodeSnapshot[] } | null = null;

  const flushMask = (): void => {
    if (!active) return;
    const { mask, targets } = active;
    active = null;
    const blendPlan = analyzeMaskBlend(targets);
    const wrapperBlend = blendPlan.kind === 'lift' ? blendPlan.css : undefined;
    if (blendPlan.kind === 'mixed' && effectivelyVisible) {
      for (const layer of blendPlan.blockedLayers) {
        state.compatIssues.push({
          id: layer.id,
          name: layer.name,
          reason: `图层混合模式「${layer.css}」位于蒙版「${mask.name}」内且与其它混合模式混用，CSS 蒙版隔离导致无法直接与蒙版外底图混合`,
          kind: 'compat'
        });
      }
    }
    const childCtx: RenderContext = {
      depth: depth + 1,
      state,
      effectivelyVisible,
      liftedBlend: wrapperBlend ?? liftedBlend
    };
    const rendered = targets
      .map(target => renderLayer(target, childCtx))
      .filter(Boolean);
    if (rendered.length === 0) return;

    const maskEntry: MaskLayerReport = {
      id: mask.id,
      name: mask.name,
      maskType: mask.maskType || 'ALPHA'
    };
    if (mask.maskShape?.kind === 'boolean') maskEntry.booleanOperation = mask.maskShape.operation;
    if (wrapperBlend) maskEntry.blendMode = wrapperBlend;
    state.maskLayers.push(maskEntry);

    const { svg, posX, posY, sizeW, sizeH } = buildMaskSvg(mask, parent.w, parent.h);
    const variable = maskVariable(state.masks, svg);
    const wrapW = Math.max(parent.w, posX + sizeW);
    const wrapH = Math.max(parent.h, posY + sizeH);
    const styleParts = [
      'position:absolute',
      'left:0px',
      'top:0px',
      `width:${px(wrapW)}px`,
      `height:${px(wrapH)}px`,
      ...(wrapperBlend ? [`mix-blend-mode:${wrapperBlend}`] : []),
      `mask-image:var(${variable})`,
      `-webkit-mask-image:var(${variable})`,
      `mask-position:${px(posX)}px ${px(posY)}px`,
      `-webkit-mask-position:${px(posX)}px ${px(posY)}px`,
      `mask-size:${px(sizeW)}px ${px(sizeH)}px`,
      `-webkit-mask-size:${px(sizeW)}px ${px(sizeH)}px`,
      'mask-repeat:no-repeat',
      '-webkit-mask-repeat:no-repeat',
      'mask-mode:alpha',
      '-webkit-mask-source-type:alpha'
    ];
    const indent = '  '.repeat(depth);
    const maskType = mask.maskType || 'ALPHA';
    const opAttr = mask.maskShape?.kind === 'boolean' ? ` data-mask-op="${escapeHtml(mask.maskShape.operation)}"` : '';
    const blendAttr = wrapperBlend ? ` data-mask-blend="${escapeHtml(wrapperBlend)}"` : '';
    output.push(
      [
        `${indent}<div class="layer-mask" data-mask-id="${escapeHtml(mask.id)}" data-mask-layer="${escapeHtml(mask.name)}" data-mask-type="${escapeHtml(maskType)}"${opAttr}${blendAttr} style="${styleParts.join(';')}">`,
        ...rendered,
        `${indent}</div>`
      ].join('\n')
    );
  };

  for (const child of parent.children) {
    if (isActiveAlphaMask(child)) {
      flushMask();
      active = { mask: child, targets: [] };
      continue;
    }
    if (active) {
      active.targets.push(child);
    } else {
      const rendered = renderLayer(child, ctx);
      if (rendered) output.push(rendered);
    }
  }
  flushMask();
  return output;
}

/** 普通图层与 stage 共用的内部标记：背景、图片填充、虚线描边、子层。 */
function elementInnerMarkup(node: NodeSnapshot, ctx: RenderContext, background: Background): string[] {
  const { depth, state } = ctx;
  const indent = '  '.repeat(depth + 1);
  const image = imageFillMarkup(node, state.assets, indent);
  // 整块贴图的子树已经烘进位图；虚线描边对整块贴图层没有意义（位图里已经画好）。
  const dashed = node.isFlat ? null : dashedStrokeMarkup(node, state.colors);
  const children = node.isFlat ? [] : renderChildren(node, { ...ctx, depth: depth + 1 });
  return [
    ...(background.markup ? [background.markup] : []),
    ...(image ? [image] : []),
    ...(dashed ? [dashed] : []),
    ...children
  ];
}

/** 填充降级必须进报告，不许静默；隐藏层没有观感，不记缺项。 */
function recordDegradedFill(node: NodeSnapshot, state: RenderState): void {
  if (!node.fillDegraded || !node.visible) return;
  state.degradedPaints.push({ name: node.name, reason: node.fillDegraded });
}

/** 3D 模型层的属性、canvas 与可见诊断占位（#106）。 */
function prepareModelLayer(
  node: NodeSnapshot,
  ctx: RenderContext
): { attributes: string; extraInner: string[]; classSuffix: string } | null {
  const { depth, state, effectivelyVisible } = ctx;
  if (node.isFlat) return null;
  const prepared = state.modelsById.get(node.id);
  const failure = state.modelFailuresById.get(node.id);
  if (!prepared && !failure && !node.model) return null;

  const indent = '  '.repeat(depth + 1);
  if (prepared) {
    const hasAnimations = prepared.animations.length > 0;
    const selectedIndex = chooseAnimation(prepared.animations, prepared.settings.animation);
    const chosen = selectedIndex >= 0 ? prepared.animations[selectedIndex] : null;
    const animation = chosen ? { index: chosen.index, name: chosen.name, duration: chosen.duration } : null;
    state.usedModels.push(prepared);
    state.modelLayers.push({
      id: node.id,
      name: node.name,
      file: prepared.file,
      state: animation ? 'playing' : 'static',
      hasAnimations,
      animation,
      animations: prepared.animations
    });
    const fileAttr = prepared.file ? ` data-model-file="${escapeHtml(prepared.file)}"` : '';
    const animAttr = animation
      ? ` data-model-animation-index="${animation.index}" data-model-animation="${escapeHtml(animation.name)}"`
      : '';
    const attributes =
      ` data-model="1" data-model-state="pending" data-model-has-animations="${hasAnimations ? '1' : '0'}"` +
      ` data-model-animations="${prepared.animations.length}"${animAttr}${fileAttr}`;
    const extraInner = [
      `${indent}<canvas class="model-canvas" data-width="${px(node.w)}" data-height="${px(node.h)}" hidden></canvas>`,
      `${indent}<div class="model-diagnostic" role="status" hidden></div>`
    ];
    return { attributes, extraInner, classSuffix: ' layer-model' };
  }

  const issue: ModelIssue = failure ?? {
    nodeId: node.id,
    name: node.name,
    category: 'missing',
    reason: '模型数据未提供，已降级为预览图'
  };
  state.modelLayers.push({
    id: node.id,
    name: node.name,
    file: node.model?.file,
    state: 'error',
    hasAnimations: false,
    animation: null,
    animations: [],
    reason: issue.reason
  });
  if (effectivelyVisible) state.visibleModelFailures.push(issue);
  const fileAttr = node.model?.file ? ` data-model-file="${escapeHtml(node.model.file)}"` : '';
  const attributes =
    ` data-model="1" data-model-state="error" data-model-has-animations="0" data-model-animations="0"` +
    `${fileAttr} data-model-error="${escapeHtml(issue.reason)}"`;
  const extraInner = [
    `${indent}<div class="model-diagnostic" role="status">3D 模型降级（预览图）：${escapeHtml(issue.reason)}</div>`
  ];
  return { attributes, extraInner, classSuffix: ' layer-model' };
}

/**
 * 登记一个渲染层的混合模式事实（#103）。
 *
 * - 支持的模式写进了 `mix-blend-mode`，无论可见与否都记入 blendLayers（隐藏层可随时打开）；
 * - 不支持的模式保持 DOM 普通渲染，只有该层「有效可见」（自己与祖先都可见）才记 compat；
 * - 主线程发现的该层兼容缺项（例如效果 blendMode）同样只在有效可见时计入。
 * 这里不往任何祖先加 isolation／transform／opacity：那会切断子层对外部 backdrop 的混合。
 */
function recordBlendAndCompat(
  node: NodeSnapshot,
  state: RenderState,
  effectivelyVisible: boolean
): void {
  const mode = node.blendMode;
  if (isAbnormalBlendMode(mode) && typeof mode === 'string') {
    const css = layerBlendCss(mode);
    if (css) {
      state.blendLayers.push({ id: node.id, name: node.name, mode, css });
    } else if (effectivelyVisible) {
      state.compatIssues.push({
        id: node.id,
        name: node.name,
        reason: `图层混合模式「${mode}」暂不支持，已按普通混合渲染`,
        kind: 'compat'
      });
    }
  }
  if (!effectivelyVisible) return;
  for (const issue of node.compatIssues ?? []) {
    state.compatIssues.push({ id: node.id, name: node.name, reason: issue.reason, kind: 'compat' });
  }
}

/** 自定义矢量轮廓节点（如十字加号、箭头图标）用内联 SVG 渲染，避免退化成实心矩形块。 */
function isInlineVectorLayer(node: NodeSnapshot): boolean {
  return (
    !node.isFlat &&
    !node.imageHash &&
    !node.text &&
    !node.model &&
    node.children.length === 0 &&
    Array.isArray(node.vectorPaths) &&
    node.vectorPaths.length > 0
  );
}

function vectorFillCss(node: NodeSnapshot, colors: ColorRegistry): string {
  const fills = node.fills && node.fills.length > 0 ? node.fills : node.fill ? [node.fill] : [];
  if (fills.length === 0) return 'none';
  const top = fills[fills.length - 1];
  if (top.type === 'SOLID') return `var(${solidColorVariable(colors, top)})`;
  if (top.stops.length > 0) {
    const stop = top.stops[0];
    return `var(${colorVariable(colors, { ...stop.color, a: stop.color.a * (top.opacity ?? 1) })})`;
  }
  return 'none';
}

function renderInlineVectorSvg(node: NodeSnapshot, colors: ColorRegistry, indent: string): string {
  const w = Math.max(1, node.w);
  const h = Math.max(1, node.h);
  const fill = vectorFillCss(node, colors);
  const stroke = node.stroke && node.stroke.weight > 0 ? node.stroke : null;
  const strokeAttrs = stroke
    ? ` stroke="${escapeHtml(`var(${solidColorVariable(colors, stroke.paint)})`)}" stroke-width="${px(stroke.weight)}" stroke-linejoin="round"${
        stroke.dashPattern && stroke.dashPattern.length > 0
          ? ` stroke-dasharray="${stroke.dashPattern.map(px).join(' ')}"`
          : ''
      }`
    : '';
  const paths = (node.vectorPaths ?? [])
    .map(path => {
      const rule = path.windingRule === 'EVENODD' ? 'evenodd' : 'nonzero';
      return `<path d="${escapeHtml(path.data)}" fill="${escapeHtml(fill)}" fill-rule="${rule}"${strokeAttrs}/>`;
    })
    .join('');
  return `${indent}<svg class="layer-svg" viewBox="0 0 ${px(w)} ${px(h)}" width="100%" height="100%" aria-hidden="true" style="display:block;overflow:visible">${paths}</svg>`;
}

function renderLayer(node: NodeSnapshot, ctx: RenderContext): string {
  const { depth, state, liftedBlend } = ctx;
  // 空容器不产出任何可见内容，跳过它并在报告里点名（#66）；隐藏层与有子层的容器不走这条路。
  if (isEmptyContainer(node)) {
    state.skippedLayers.push(node.name);
    return '';
  }
  const nodeCtx: RenderContext = {
    ...ctx,
    effectivelyVisible: ctx.effectivelyVisible && node.visible
  };
  // 真实文本是 #64 的主路径；整块贴图优先于逐层还原（#65）。
  if (!node.isFlat && node.text) return renderTextLayer(node, nodeCtx);
  if (!node.visible) state.hiddenLayers.push(node.name);
  if (node.isFlat) state.flatLayers.push({ name: node.name, reason: flatReasonOf(node) });
  state.layers += 1;
  recordDegradedFill(node, state);
  recordBlendAndCompat(node, state, nodeCtx.effectivelyVisible);
  if (isInlineVectorLayer(node)) {
    const styleNode: NodeSnapshot = { ...node, fill: null, fills: [], stroke: undefined };
    const svg = renderInlineVectorSvg(node, state.colors, '  '.repeat(depth + 1));
    return renderElement({
      node,
      depth,
      className: layerClass(node, 'layer'),
      style: layerStyle(styleNode, state.colors, { liftedBlend }),
      inner: [svg]
    });
  }
  const background = backgroundFor(node, state.colors, '  '.repeat(depth + 1));
  const modelPart = prepareModelLayer(node, nodeCtx);
  const inner = elementInnerMarkup(node, nodeCtx, background);
  if (modelPart) inner.push(...modelPart.extraInner);
  return renderElement({
    node,
    depth,
    className: `${layerClass(node, 'layer')}${modelPart ? modelPart.classSuffix : ''}`,
    style: layerStyle(node, state.colors, { background, liftedBlend }),
    attributes: modelPart?.attributes,
    inner
  });
}

/** 一屏：固定设计尺寸的 stage 加它下面的全部图层。 */
function renderStage(root: NodeSnapshot, state: RenderState): string {
  state.layers += 1;
  if (!root.visible) state.hiddenLayers.push(root.name);
  if (root.isFlat) state.flatLayers.push({ name: root.name, reason: flatReasonOf(root) });
  // stage 的位置固定为 0,0，其余字段（名字、节点 ID、可见性、整块贴图）与选区帧一致。
  const stage = { ...root, x: 0, y: 0 };
  const depth = 4;
  // 根帧自己的混合模式（若有）与兼容缺项也按根帧可见性登记，避免根层漏报。
  recordBlendAndCompat(stage, state, root.visible);
  const background = backgroundFor(stage, state.colors, '  '.repeat(depth + 1));
  // 位置与尺寸交给 CSS 变量：画布切比例时只改 --canvas-*，这里的图层坐标一律不动。
  const place = [
    'left:calc((var(--canvas-width) - var(--design-width)) / 2)',
    'top:calc((var(--canvas-height) - var(--design-height)) / 2)',
    'width:var(--design-width)',
    'height:var(--design-height)'
  ].join(';');
  const stageCtx: RenderContext = { depth, state, effectivelyVisible: root.visible };
  const layerIndent = '  '.repeat(depth + 1);
  return renderElement({
    node: stage,
    depth,
    className: layerClass(root, 'stage'),
    style: `${layerStyle(stage, state.colors, { stage: true, background })};${place}`,
    inner: [
      `${layerIndent}<div class="vfx-layer vfx-layer-bg" data-vfx-layer="bg" aria-hidden="true"></div>`,
      ...elementInnerMarkup(stage, stageCtx, background),
      `${layerIndent}<div class="vfx-layer vfx-layer-fg" data-vfx-layer="fg" aria-hidden="true"></div>`,
      `${layerIndent}<div class="vfx-layer vfx-layer-light" data-vfx-layer="light" aria-hidden="true"></div>`
    ]
  });
}

/**
 * 顶部注释：整段固化提示词的纯文本原样写进一个 HTML 注释块。
 *
 * 注释里不能出现两个连续连字符，因此文案由测试守着（`promptText` 不能含 `--`）；
 * 面板「复制提示词」复用的是同一个 `promptText`，复制内容与这里逐字一致。
 */
function renderPromptComment(version: string): string {
  return [
    `<!-- ================ 固化提示词 ${version} 开始 ================ -->`,
    '<!--',
    promptText(version),
    '-->',
    `<!-- ================ 固化提示词 ${version} 结束 ================ -->`
  ].join('\n');
}

type MetadataInput = {
  root: NodeSnapshot;
  roots: NodeSnapshot[];
  meta: ExportMeta;
  layers: number;
  fonts: EmbeddedFont[];
  assets: number;
  flatLayers: { name: string; reason: string }[];
  blendLayers: { id: string; name: string; mode: string; css: string }[];
  maskLayers: MaskLayerReport[];
  compatIssues: { id?: string; name: string; reason: string; kind: 'compat' | 'model' }[];
  modelLayers: ModelLayerReport[];
  issues: ReportIssue[];
  issueCounts: Record<ReportIssueKind, number>;
  hiddenLayers: string[];
  skippedLayers: string[];
  complete: boolean;
  vfxRuntime: VfxRuntimeKind | null;
  assetIndex: AssetIndexEntry[];
  components: ComponentCatalogEntry[];
  componentLibrary: ComponentLibrarySummary;
};

/** 末尾元数据：只写文件自身的事实，不写 Figma 链接。 */
function renderMetadata(input: MetadataInput): string {
  const {
    root,
    roots,
    meta,
    layers,
    fonts,
    assets,
    flatLayers,
    blendLayers,
    maskLayers,
    compatIssues,
    modelLayers,
    issues,
    issueCounts,
    hiddenLayers,
    skippedLayers,
    complete,
    vfxRuntime,
    assetIndex,
    components,
    componentLibrary
  } = input;
  const metadata = {
    schemaVersion: 1,
    promptVersion: meta.promptVersion,
    vfxRuntime,
    vfxFilters: vfxRuntime ? [...PIXI_VFX_FILTERS] : [],
    sourceName: meta.sourceName,
    pageName: meta.pageName,
    frame: { name: root.name, width: root.w, height: root.h },
    screens: roots.map((screen, index) => ({
      index: index + 1,
      id: screen.id,
      name: screen.name,
      width: screen.w,
      height: screen.h
    })),
    exportedAt: meta.exportedAt,
    // 接手文件的人不用回 Figma 也能知道这次导出是不是完整、哪些层没画出来。
    complete,
    layers,
    assets,
    // 素材目录：按变量名映射语义图层名与像素尺寸，方便 AI 直接复用原稿素材。
    assetIndex,
    // 关联主组件／变体库目录：对应 <template id="export-components"> 中的惰性原稿节点。
    componentLibrary,
    components,
    // 整块贴图层：告诉接手的人哪些元素内部不可拆，以及为什么。
    flatLayers: flatLayers.map(layer => ({ name: layer.name, reason: layer.reason })),
    // 已逐层保留的混合模式：#103 写进 mix-blend-mode 的图层（id／name／原模式／CSS 值）。
    blendLayers: blendLayers.map(layer => ({ ...layer })),
    // 已保留的蒙版：蒙版节点自身不在 DOM 前景，而是作为静态 .layer-mask 裁切后续同级。
    maskLayers,
    // 兼容缺项：按层点名，和报告 issues 里的 compat 项是同一批事实。
    compatIssues: compatIssues.map(issue => ({ ...issue })),
    issues: issues.map(issue => ({ ...issue })),
    issueCounts: { ...issueCounts },
    // 3D 模型层（#106／#107）：记录每个模型的渲染状态与动画摘要；运行期失败会就地回写。
    modelLayers: modelLayers.map(layer => ({
      id: layer.id,
      name: layer.name,
      ...(layer.file ? { file: layer.file } : {}),
      state: layer.state,
      hasAnimations: layer.hasAnimations,
      animation: layer.animation ?? null,
      animations: layer.animations.map(anim => ({ index: anim.index, name: anim.name, duration: anim.duration })),
      ...(layer.reason ? { reason: layer.reason } : {})
    })),
    // 隐藏层保留结构但默认不显示；跳过层是没有可见输出、根本没写进稿子的空容器。
    hiddenLayers,
    skippedLayers,
    // 字体清单只写 family/style 与是否兜底，不写字体文件来源路径。
    fonts: fonts.map(font => ({ family: font.family, style: font.style, fallback: font.fallback === true }))
  };
  // JSON 里把 < 转义，避免出现 </script> 提前结束标签。
  const json = JSON.stringify(metadata, null, 2).replace(/</g, '\\u003c');
  const indented = json.split('\n').map(line => `  ${line}`).join('\n');
  return `  <script type="application/json" id="export-metadata">\n${indented}\n  </script>`;
}

/** 同一 family + style 只声明一次 @font-face；字体字节来自运行时子集化结果。 */
function embeddedFontFaces(fonts: EmbeddedFont[]): string {
  const seen = new Set<string>();
  const rules: string[] = [];
  for (const font of fonts) {
    const key = `${font.family.trim().toLowerCase()}\u0000${font.style.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push(
      [
        '  @font-face {',
        `    font-family: ${cssString(font.family)};`,
        `    src: url(data:font/ttf;base64,${font.base64}) format("truetype");`,
        `    font-weight: ${Math.max(1, Math.min(1000, Math.round(font.weight || 400)))};`,
        `    font-style: ${font.italic ? 'italic' : 'normal'};`,
        '  }'
      ].join('\n')
    );
  }
  return rules.join('\n');
}

function styleSheet(
  width: number,
  height: number,
  colors: ColorRegistry,
  fontVariables: FontRegistry,
  fonts: EmbeddedFont[],
  assetDeclarations: string[] = [],
  masks: MaskRegistry = new Map()
): string {
  const colorDeclarations = [...colors.values()]
    .map(({ name, css }) => `    ${name}: ${css};`)
    .join('\n');
  const maskDeclarations = [...masks.values()]
    .map(({ name, uri }) => `    ${name}: ${uri};`)
    .join('\n');
  const fontDeclarations = [...fontVariables.values()]
    .map(({ name, family }) => `    ${name}: ${cssString(family)};`)
    .join('\n');
  const fontFaces = embeddedFontFaces(fonts);
  return `
  :root {
    color-scheme: dark;
    /* 设计尺寸：这一屏的基准分辨率，缩放脚本按它换算。 */
    --design-width: ${px(width)}px;
    --design-height: ${px(height)}px;
    /* 画布尺寸：默认等于设计尺寸，切比例时只改这两个变量。 */
    --canvas-width: ${px(width)}px;
    --canvas-height: ${px(height)}px;
    /* 右侧工具区宽度；窄窗口由媒体查询收窄。 */
    --rail-width: 320px;
    --rail: #1d1d21;
    --rail-block: #242429;
${assetDeclarations.length > 0 ? `    /* 内嵌素材：同一张图只声明一次，元素只通过变量引用。 */\n${assetDeclarations.join('\n')}` : ''}
${maskDeclarations ? `    /* 内嵌矢量蒙版：静态容器通过变量引用，蒙版节点自身不作为前景渲染。 */\n${maskDeclarations}` : ''}
    /* 设计稿颜色：同一颜色只声明一次，元素只通过变量引用。 */
${colorDeclarations ? colorDeclarations : '    /* 这屏没有用到需要变量化的颜色。 */'}
    /* 设计稿字体：文本图层只引用字体变量，变量指向内嵌的字体家族。 */
${fontDeclarations ? fontDeclarations : '    /* 这屏没有内嵌字体，文本用系统字体名渲染。 */'}
    --canvas: #17171a;
    --ink: #f2f2f4;
    --muted: #a3a3ac;
    --panel: rgba(22, 22, 26, .94);
    --line: rgba(255, 255, 255, .16);
    --accent: #80caff;
    /* 画布边框与悬浮态的颜色也只在变量里声明一次。 */
    --stage-ring: rgba(255, 255, 255, .08);
    --stage-shadow: rgba(0, 0, 0, .35);
    --hover: rgba(255, 255, 255, .1);
    --hover-soft: rgba(255, 255, 255, .06);
  }
${fontFaces ? `${fontFaces}\n` : ''}  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    background: var(--canvas);
    color: var(--ink);
    font: 13px/1.5 system-ui, "Microsoft YaHei", "PingFang SC", sans-serif;
    display: flex;
  }
  /* 展示区：只负责把整幅画布等比缩放并居中，工具区占右边一条。 */
  .viewport {
    position: relative; flex: 1 1 auto; min-width: 0;
    display: flex; overflow: hidden; padding: 16px;
  }
  .screen { position: relative; flex: none; margin: auto; }
  .screen[hidden] { display: none; }
  /* 画布：按当前比例变换尺寸；设计稿在画布内居中，多出来的部分就是画布底色。 */
  .canvas {
    position: absolute; top: 0; left: 0; transform-origin: 0 0;
    width: var(--canvas-width); height: var(--canvas-height);
    background: var(--canvas);
    box-shadow: 0 0 0 1px var(--stage-ring), 0 18px 48px var(--stage-shadow);
  }
  .stage {
    position: absolute; transform-origin: 0 0;
    left: calc((var(--canvas-width) - var(--design-width)) / 2);
    top: calc((var(--canvas-height) - var(--design-height)) / 2);
    width: var(--design-width); height: var(--design-height);
  }
  /* 隐藏图层保留结构、默认不显示；移除 data-hidden 即可重新显示。 */
  [data-hidden="1"] { display: none; }
  /* 图片填充层铺满所属图层：图层靠行内绝对定位，填充层没有尺寸就会整张不可见。
     旋转或矩阵填充的内层元素自带行内定位，这里只管外层。 */
  .fill-image { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
  .fill-image[hidden] { display: none; }
  /* 3D 模型层（#106）：canvas 铺满原图层框；失败降级时显示可见诊断条。 */
  .model-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; pointer-events: none; }
  .model-canvas[hidden] { display: none; }
  /* 特效挂载层（ADR-0004／ADR-0005）：默认空态隐藏、不拦截交互，随 stage 比例重排自动同步尺寸。 */
  .vfx-layer { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
  .vfx-layer-light { mix-blend-mode: screen; z-index: 4; }
  .vfx-layer:empty { display: none; }
  .vfx-layer > canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; pointer-events: none; }
  .model-diagnostic {
    position: absolute; left: 8px; right: 8px; bottom: 8px; padding: 6px 8px;
    border-radius: 6px; background: rgba(189, 41, 21, 0.92); color: #fff;
    font-size: 12px; line-height: 1.4; pointer-events: none; overflow-wrap: anywhere;
  }
  .model-diagnostic[hidden] { display: none; }
  /* 右侧工具区：只放调试辅助，不参与设计展示。 */
  .rail {
    flex: 0 0 var(--rail-width); height: 100%;
    display: flex; flex-direction: column; gap: 12px;
    padding: 12px; overflow: auto;
    background: var(--rail); border-left: 1px solid var(--line);
  }
  body.rail-collapsed .rail { display: none; }
  .rail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .rail-title { font-size: 12px; font-weight: 650; color: var(--muted); }
  .rail-block {
    display: flex; flex-direction: column; gap: 8px;
    padding: 10px; border: 1px solid var(--line); border-radius: 8px;
    background: var(--rail-block);
  }
  .rail-block > h2 { margin: 0; font-size: 12px; font-weight: 650; color: var(--accent); }
  /* 空的工具位不占视觉：AI 往里面加控件之后才会显示出来。 */
  .rail-block[data-rail="tools"]:empty { display: none; }
  .rail button {
    min-height: 28px; padding: 0 10px; border: 1px solid var(--line); border-radius: 6px;
    background: transparent; color: var(--ink); font: inherit; cursor: pointer;
  }
  .rail button:hover { background: var(--hover); }
  .rail button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
  .ratio-group { display: flex; gap: 6px; flex-wrap: wrap; }
  .ratio-group button { flex: 1 1 0; }
  .screen-tabs { display: flex; flex-direction: column; gap: 4px; max-height: 180px; overflow: auto; }
  .screen-tab { text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .light-panel {
    border: 1px solid var(--line); border-radius: 6px; padding: 0; background: var(--hover-soft);
  }
  .light-panel[hidden] { display: none; }
  .light-panel > summary {
    padding: 6px 10px; font-size: 12px; font-weight: 600; color: var(--accent);
    cursor: pointer; user-select: none; display: flex; align-items: center; justify-content: space-between;
  }
  .light-panel > summary span { font-size: 11px; font-weight: 400; color: var(--muted); }
  .light-body { display: grid; gap: 8px; padding: 8px 10px; border-top: 1px solid var(--line); font-size: 12px; }
  .light-toggle { display: flex; align-items: center; gap: 6px; cursor: pointer; }
  .light-presets { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
  .light-presets button { min-height: 24px; padding: 0 4px; font-size: 11px; }
  .light-sliders { display: grid; gap: 6px; }
  .light-slider-row { display: grid; grid-template-columns: 58px 1fr 34px; align-items: center; gap: 6px; font-size: 11px; }
  .light-slider-row output { text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
  .light-slider-row input[type="range"] { width: 100%; margin: 0; accent-color: var(--accent); }
  .light-emitters { display: flex; flex-wrap: wrap; gap: 4px; max-height: 96px; overflow: auto; }
  .light-emitter-chip {
    display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px;
    border: 1px solid var(--line); border-radius: 4px; background: transparent;
    color: var(--ink); font-size: 11px; cursor: pointer; max-width: 100%;
  }
  .light-emitter-chip:hover { border-color: var(--accent); color: var(--accent); }
  .light-emitter-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .light-empty { color: var(--muted); font-size: 11px; margin: 0; }
  .rail-prompt-toggle { text-align: left; }
  .rail-prompt-toggle[aria-expanded="true"] { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
  .rail-prompt-body {
    max-height: 260px; overflow: auto; padding: 8px 10px;
    border: 1px solid var(--line); border-top: 0;
    border-radius: 0 0 6px 6px; font-size: 12px;
  }
  .rail-prompt-body h3 { margin: 12px 0 4px; font-size: 12px; color: var(--accent); }
  .rail-prompt-body ul { margin: 0; padding-left: 18px; }
  .rail-prompt-body li { margin: 3px 0; }
  /* 收起后靠这个按钮把工具区叫回来。 */
  .rail-open {
    position: fixed; top: 12px; right: 12px; z-index: 3; display: none;
    min-height: 28px; padding: 0 10px; border: 1px solid var(--line); border-radius: 6px;
    background: var(--rail-block); color: var(--ink); font: inherit; cursor: pointer;
  }
  body.rail-collapsed .rail-open { display: block; }
  @media (max-width: 900px) { :root { --rail-width: 240px; } }
  @media (max-width: 700px) {
    .rail { flex-basis: 56px; padding: 8px; align-items: center; }
    .rail .rail-block { display: none; }
    .rail-title { display: none; }
  }
`;
}

const SCRIPT = `
(function () {
  var rootStyle = getComputedStyle(document.documentElement);
  function cssNumber(name) {
    return parseFloat(rootStyle.getPropertyValue(name)) || 0;
  }

  var viewport = document.getElementById('viewport');
  var screens = Array.prototype.slice.call(document.querySelectorAll('.screen'));
  var screenTabs = Array.prototype.slice.call(document.querySelectorAll('.screen-tab'));
  var ratioButtons = Array.prototype.slice.call(document.querySelectorAll('.ratio'));
  var activeScreenIndex = 0;
  var activeRatio = null;

  function designSizeOf(screen) {
    if (!screen) return { w: cssNumber('--design-width'), h: cssNumber('--design-height') };
    var w = parseFloat(screen.getAttribute('data-design-width')) || cssNumber('--design-width');
    var h = parseFloat(screen.getAttribute('data-design-height')) || cssNumber('--design-height');
    return { w: w, h: h };
  }

  function currentDesign() {
    return designSizeOf(screens[activeScreenIndex] || screens[0]);
  }

  function isPortrait(design) {
    return design.w > 0 && design.h > 0 && design.w < design.h;
  }

  // 比例按钮写的是横向比例，竖屏设计稿自动镜像（16:9 → 9:16）。
  function ratioValue(name, design) {
    var parts = String(name).split(':');
    var value = Number(parts[0]) / Number(parts[1]);
    if (!Number.isFinite(value) || value <= 0) return 0;
    return isPortrait(design) ? 1 / value : value;
  }

  function ratioLabel(name, design) {
    if (!isPortrait(design)) return name;
    var parts = String(name).split(':');
    return parts[1] + ':' + parts[0];
  }

  // 画布尺寸：保证设计稿完整显示，向所需方向补齐。
  function canvasFor(ratio, design) {
    if (!ratio || design.w <= 0 || design.h <= 0) return { w: design.w, h: design.h };
    var designRatio = design.w / design.h;
    return designRatio > ratio
      ? { w: design.w, h: design.w / ratio }
      : { w: design.h * ratio, h: design.h };
  }

  function availableSize() {
    var style = getComputedStyle(viewport);
    return {
      width: viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      height: viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    };
  }

  function layout() {
    var available = availableSize();
    screens.forEach(function (screen) {
      if (screen.hidden) return;
      var canvas = screen.querySelector('.canvas');
      if (!canvas) return;
      var width = canvas.offsetWidth || 1;
      var height = canvas.offsetHeight || 1;
      var scale = Math.min(available.width / width, available.height / height);
      if (!Number.isFinite(scale) || scale <= 0) scale = 1;
      screen.style.width = width * scale + 'px';
      screen.style.height = height * scale + 'px';
      canvas.style.transform = 'scale(' + scale + ')';
    });
  }

  // Figma 的约束：切比例时按每个图层自己的对齐方式重排，等价于在 Figma 里改根节点尺寸。
  var BASE = [];
  function registerBaseNodes(scope) {
    if (!scope || !scope.querySelectorAll) return;
    Array.prototype.forEach.call(scope.querySelectorAll('[data-node-id]'), function (el) {
      el.__baseIndex = BASE.length;
      BASE.push({
        el: el,
        x: parseFloat(el.style.left) || 0,
        y: parseFloat(el.style.top) || 0,
        w: parseFloat(el.style.width) || 0,
        h: parseFloat(el.style.height) || 0,
        // 自适应宽度的文本写的是 width:auto；重排时必须原样保留，否则会被改成 0px。
        autoW: el.style.width === 'auto',
        autoH: el.style.height === 'auto',
        transform: el.style.transform || ''
      });
    });
  }
  registerBaseNodes(document);

  function matrixOf(text) {
    var hit = /matrix\\(([^)]+)\\)/.exec(text || '');
    if (!hit) return null;
    var parts = hit[1].split(',').map(function (value) { return parseFloat(value) || 0; });
    return parts.length === 6 ? parts : null;
  }

  function writeGeometry(base, x, y, w, h, scaleX, scaleY) {
    var el = base.el;
    var matrix = base.transform ? matrixOf(base.transform) : null;
    if (matrix) {
      el.style.transform =
        'matrix(' + matrix[0] * scaleX + ', ' + matrix[1] + ', ' + matrix[2] + ', ' +
        matrix[3] * scaleY + ', ' + (matrix[4] + x) + ', ' + (matrix[5] + y) + ')';
      return;
    }
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.width = base.autoW ? 'auto' : w + 'px';
    el.style.height = base.autoH ? 'auto' : h + 'px';
  }

  /** 把 parent 的子层按 delta 重排；尺寸变了的子层继续往下递归。 */
  function relayout(parent, dw, dh, scaleX, scaleY) {
    Array.prototype.forEach.call(parent.children, function (child) {
      var base = typeof child.__baseIndex === 'number' ? BASE[child.__baseIndex] : null;
      if (!base) {
        if (child.classList && child.classList.contains('layer-mask')) {
          relayout(child, dw, dh, scaleX, scaleY);
        }
        return;
      }
      var ch = child.getAttribute('data-ch') || 'MIN';
      var cv = child.getAttribute('data-cv') || 'MIN';
      var x = base.x;
      var y = base.y;
      var w = base.w;
      var h = base.h;
      if (ch === 'STRETCH') w = base.w + dw;
      else if (ch === 'MAX') x = base.x + dw;
      else if (ch === 'CENTER') x = base.x + dw / 2;
      else if (ch === 'SCALE') { x = base.x * scaleX; w = base.w * scaleX; }
      if (cv === 'STRETCH') h = base.h + dh;
      else if (cv === 'MAX') y = base.y + dh;
      else if (cv === 'CENTER') y = base.y + dh / 2;
      else if (cv === 'SCALE') { y = base.y * scaleY; h = base.h * scaleY; }
      var childScaleX = base.w > 0 ? w / base.w : 1;
      var childScaleY = base.h > 0 ? h / base.h : 1;
      writeGeometry(base, x, y, w, h, childScaleX, childScaleY);
      // 从 BASE（初始基准）重算每个子层，所以递归是幂等的：无论当前 DOM 停在哪个
      // 中间状态，最终几何只由根 stage 的画布差决定。子层尺寸没变时 dw/dh = 0，孙层
      // 重算结果等于基准（等于整体跟随平移），不会双重位移。
      if (child.children && child.children.length > 0) {
        // SCALE 相对直接父层；祖先的比例不能继续累乘到未变尺寸的后代。
        relayout(child, w - base.w, h - base.h, childScaleX, childScaleY);
      }
    });
  }

  /** 切到目标画布：画布与当前屏 stage 一起变成目标尺寸，内容按约束重排。 */
  function applyCanvas(width, height) {
    var design = currentDesign();
    document.documentElement.style.setProperty('--design-width', design.w + 'px');
    document.documentElement.style.setProperty('--design-height', design.h + 'px');
    document.documentElement.style.setProperty('--canvas-width', width + 'px');
    document.documentElement.style.setProperty('--canvas-height', height + 'px');
    var screen = screens[activeScreenIndex] || screens[0];
    var stage = screen ? screen.querySelector('.stage') : null;
    if (stage) {
      stage.style.width = width + 'px';
      stage.style.height = height + 'px';
      // stage 已经等于画布大小，不能再按「画布比设计稿大」去居中，否则会整体偏移半个差值。
      stage.style.left = '0px';
      stage.style.top = '0px';
      relayout(stage, width - design.w, height - design.h, design.w > 0 ? width / design.w : 1, design.h > 0 ? height / design.h : 1);
    }
    layout();
    if (screen && stage) {
      document.dispatchEvent(new CustomEvent('stagechange', {
        detail: {
          index: activeScreenIndex + 1,
          screen: screen,
          stage: stage,
          width: width,
          height: height,
          designWidth: design.w,
          designHeight: design.h
        }
      }));
    }
  }

  function syncRatioButtons() {
    var design = currentDesign();
    ratioButtons.forEach(function (button) {
      var name = button.getAttribute('data-ratio');
      button.textContent = ratioLabel(name, design);
      button.setAttribute('aria-pressed', String(activeRatio === name));
    });
  }

  function setActiveScreen(index) {
    if (screens.length === 0) return;
    var next = ((index % screens.length) + screens.length) % screens.length;
    activeScreenIndex = next;
    screens.forEach(function (screen, idx) {
      screen.hidden = idx !== next;
    });
    screenTabs.forEach(function (tab, idx) {
      tab.setAttribute('aria-pressed', String(idx === next));
    });
    var design = currentDesign();
    var canvas = canvasFor(activeRatio ? ratioValue(activeRatio, design) : 0, design);
    syncRatioButtons();
    applyCanvas(canvas.w, canvas.h);
    document.dispatchEvent(new CustomEvent('screenchange', { detail: { index: next + 1 } }));
  }

  var keyboardBound = false;
  function ensureKeyboardNav() {
    if (keyboardBound || screens.length <= 1) return;
    keyboardBound = true;
    window.addEventListener('keydown', function (event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      var target = event.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setActiveScreen(activeScreenIndex - 1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setActiveScreen(activeScreenIndex + 1);
      }
    });
  }

  function bindScreenTabs() {
    screenTabs = Array.prototype.slice.call(document.querySelectorAll('.screen-tab'));
    screenTabs.forEach(function (tab, idx) {
      tab.onclick = function () { setActiveScreen(idx); };
    });
  }

  function syncScreenTabsUi() {
    var metaBlock = document.querySelector('[data-rail="meta"]');
    if (!metaBlock || screens.length <= 1) return;
    var tabsBox = metaBlock.querySelector('.screen-tabs');
    var heading = tabsBox ? tabsBox.previousElementSibling : null;
    if (!tabsBox) {
      heading = document.createElement('h2');
      tabsBox = document.createElement('div');
      tabsBox.className = 'screen-tabs';
      tabsBox.setAttribute('role', 'group');
      tabsBox.setAttribute('aria-label', '屏切换');
      metaBlock.insertBefore(tabsBox, metaBlock.firstChild);
      metaBlock.insertBefore(heading, tabsBox);
    }
    if (heading && heading.tagName === 'H2') {
      heading.textContent = '屏切换（' + screens.length + ' 屏）';
    }
    tabsBox.innerHTML = '';
    var origNum = 0;
    screens.forEach(function (screen, idx) {
      screen.setAttribute('data-screen-index', String(idx + 1));
      var name = screen.getAttribute('data-screen-name') || ('屏 ' + (idx + 1));
      var design = designSizeOf(screen);
      var isInteractive = screen.getAttribute('data-screen-kind') === 'interactive';
      if (!isInteractive) origNum += 1;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'screen-tab';
      btn.setAttribute('data-screen-target', String(idx + 1));
      btn.setAttribute('aria-pressed', String(idx === activeScreenIndex));
      btn.title = name + ' · ' + design.w + ' × ' + design.h;
      btn.textContent = isInteractive ? '★ ' + name : origNum + '. ' + name;
      tabsBox.appendChild(btn);
    });
    bindScreenTabs();
    ensureKeyboardNav();
  }

  bindScreenTabs();
  ensureKeyboardNav();

  ratioButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      var name = button.getAttribute('data-ratio');
      // 再点当前档位 = 回到原始尺寸。
      activeRatio = activeRatio === name ? null : name;
      var design = currentDesign();
      var canvas = canvasFor(activeRatio ? ratioValue(activeRatio, design) : 0, design);
      syncRatioButtons();
      applyCanvas(canvas.w, canvas.h);
    });
  });
  syncRatioButtons();

  // 工具区收起后，展示区占满窗口；比例保持不变。
  var body = document.body;
  var collapse = document.getElementById('rail-collapse');
  var open = document.getElementById('rail-open');
  function setRailCollapsed(collapsed) {
    body.classList.toggle('rail-collapsed', collapsed);
    layout();
  }
  if (collapse) collapse.addEventListener('click', function () { setRailCollapsed(true); });
  if (open) open.addEventListener('click', function () { setRailCollapsed(false); });

  // 说明区块默认折叠，在区块内部滚动。
  var promptToggle = document.getElementById('prompt-toggle');
  var promptBody = document.getElementById('prompt-body');
  if (promptToggle && promptBody) {
    promptToggle.addEventListener('click', function () {
      var next = promptToggle.getAttribute('aria-expanded') !== 'true';
      promptToggle.setAttribute('aria-expanded', String(next));
      promptBody.hidden = !next;
    });
  }

  window.addEventListener('resize', layout);
  layout();

  // 只读特效桥（ADR-0004）：暴露素材 URL／图片加载、图层设计坐标与画布变更订阅，静态打开零开销。
  function screenDescriptor(screen, idx) {
    var stage = screen ? screen.querySelector('.stage') : null;
    var design = designSizeOf(screen);
    return {
      index: idx + 1,
      name: screen ? (screen.getAttribute('data-screen-name') || '') : '',
      screen: screen,
      stage: stage,
      bgMount: stage ? stage.querySelector(':scope > [data-vfx-layer="bg"]') : null,
      fgMount: stage ? stage.querySelector(':scope > [data-vfx-layer="fg"]') : null,
      lightMount: stage ? stage.querySelector(':scope > [data-vfx-layer="light"]') : null,
      designWidth: design.w,
      designHeight: design.h,
      width: stage ? (parseFloat(stage.style.width) || stage.offsetWidth || design.w) : design.w,
      height: stage ? (parseFloat(stage.style.height) || stage.offsetHeight || design.h) : design.h,
      active: idx === activeScreenIndex
    };
  }

  function resolveLayerElement(ref) {
    if (!ref) return null;
    if (typeof ref === 'object' && ref.nodeType === 1) return ref;
    var key = String(ref);
    var active = screens[activeScreenIndex] || screens[0];
    var scopes = active ? [active, document] : [document];
    for (var s = 0; s < scopes.length; s += 1) {
      var scope = scopes[s];
      var list = scope.querySelectorAll('[data-node-id]');
      for (var i = 0; i < list.length; i += 1) {
        if (list[i].getAttribute('data-node-id') === key) return list[i];
      }
      var named = scope.querySelectorAll('[data-layer]');
      for (var j = 0; j < named.length; j += 1) {
        if (named[j].getAttribute('data-layer') === key) return named[j];
      }
    }
    return null;
  }

  var ASSET_VAR_RE = new RegExp('-' + '-asset-\\\\d+');
  function extractAssetVarFromStyle(text) {
    var hit = ASSET_VAR_RE.exec(text || '');
    return hit ? hit[0] : null;
  }

  function isNodeHiddenWithin(node, root) {
    var cur = node;
    while (cur && cur !== root) {
      if (cur.hidden || (cur.getAttribute && cur.getAttribute('data-hidden') === '1')) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function hasBlendWithin(node, root) {
    var cur = node;
    while (cur && cur !== root) {
      if (cur.getAttribute && cur.getAttribute('data-blend')) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function getAssetVar(ref) {
    if (!ref) return null;
    if (typeof ref === 'string') {
      var direct = extractAssetVarFromStyle(ref);
      if (direct) return direct;
    }
    var el = resolveLayerElement(ref);
    if (!el) return null;
    var own = extractAssetVarFromStyle(el.getAttribute('style'));
    if (own) return own;
    var fill = el.querySelector(':scope > .fill-image, :scope > .fill-image > *');
    if (fill) {
      var fromFill = extractAssetVarFromStyle(fill.getAttribute('style'));
      if (fromFill) return fromFill;
    }
    var allFills = el.querySelectorAll('.fill-image');
    var fallbackVisibleBlend = null;
    var fallbackHidden = null;
    for (var i = 0; i < allFills.length; i += 1) {
      var item = allFills[i];
      var hit = extractAssetVarFromStyle(item.getAttribute('style')) || extractAssetVarFromStyle(item.innerHTML);
      if (!hit) continue;
      if (isNodeHiddenWithin(item, el)) {
        if (!fallbackHidden) fallbackHidden = hit;
        continue;
      }
      if (hasBlendWithin(item, el)) {
        if (!fallbackVisibleBlend) fallbackVisibleBlend = hit;
        continue;
      }
      return hit;
    }
    return fallbackVisibleBlend || fallbackHidden;
  }

  function unwrapCssUrl(raw) {
    var trimmed = String(raw || '').trim();
    var match = /^url\\(\\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\\s*\\)$/i.exec(trimmed);
    if (!match) return null;
    var value = (match[1] || match[2] || match[3] || '').trim();
    return value || null;
  }

  function getAssetUrl(ref) {
    var variable = getAssetVar(ref);
    if (!variable) return null;
    var raw = getComputedStyle(document.documentElement).getPropertyValue(variable);
    return unwrapCssUrl(raw);
  }

  function loadImage(ref) {
    var url = getAssetUrl(ref);
    if (!url) return Promise.reject(new Error('未找到对应的内嵌图片素材'));
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片素材解码失败')); };
      img.src = url;
    });
  }

  function getLayerRect(ref) {
    var el = resolveLayerElement(ref);
    if (!el) return null;
    var stage = el.closest ? el.closest('.stage') : null;
    if (!stage) return null;
    var stageBox = stage.getBoundingClientRect();
    var elBox = el.getBoundingClientRect();
    var stageW = parseFloat(stage.style.width) || stage.offsetWidth || 1;
    var stageH = parseFloat(stage.style.height) || stage.offsetHeight || 1;
    var scaleX = stageBox.width > 0 ? stageBox.width / stageW : 1;
    var scaleY = stageBox.height > 0 ? stageBox.height / stageH : 1;
    return {
      el: el,
      id: el.getAttribute('data-node-id') || '',
      name: el.getAttribute('data-layer') || '',
      x: (elBox.left - stageBox.left) / scaleX,
      y: (elBox.top - stageBox.top) / scaleY,
      width: elBox.width / scaleX,
      height: elBox.height / scaleY,
      visible: el.getAttribute('data-hidden') !== '1' && !el.hidden,
      assetVar: getAssetVar(el)
    };
  }

  function createInteractiveScreen(options) {
    var opts = options || {};
    var origScreens = screens.filter(function (s) { return s.getAttribute('data-screen-kind') !== 'interactive'; });
    var baseIdx = Math.max(0, (Number(opts.baseScreenIndex) || 1) - 1);
    var base = origScreens[baseIdx] || screens[0];
    if (!base || !viewport) return null;
    var clone = base.cloneNode(true);
    var name = String(opts.name || '交互体验');
    clone.setAttribute('data-screen-kind', 'interactive');
    clone.setAttribute('data-screen-name', name);
    clone.hidden = true;
    var canvas = clone.querySelector('.canvas');
    if (canvas && canvas.id === 'canvas') canvas.removeAttribute('id');
    // 克隆含 3D 模型的屏时重置模型状态并换上全新 canvas，交由 glb-runtime 重新挂载独立 WebGL2 上下文。
    Array.prototype.forEach.call(clone.querySelectorAll('[data-model="1"]'), function (modelEl) {
      modelEl.setAttribute('data-model-state', 'pending');
      var oldCanvas = modelEl.querySelector('canvas.model-canvas');
      if (oldCanvas) {
        var freshCanvas = document.createElement('canvas');
        freshCanvas.className = 'model-canvas';
        freshCanvas.setAttribute('aria-hidden', 'true');
        oldCanvas.replaceWith(freshCanvas);
      }
      var preview = modelEl.querySelector('.fill-image');
      if (preview) preview.hidden = false;
    });
    var prepend = opts.prepend !== false;
    if (prepend && viewport.firstElementChild) {
      viewport.insertBefore(clone, viewport.firstElementChild);
    } else {
      viewport.appendChild(clone);
    }
    screens = Array.prototype.slice.call(document.querySelectorAll('.screen'));
    registerBaseNodes(clone);
    var insertedIdx = screens.indexOf(clone);
    if (opts.activate !== false) {
      activeScreenIndex = insertedIdx;
      syncScreenTabsUi();
      setActiveScreen(insertedIdx);
    } else {
      if (prepend) activeScreenIndex += 1;
      syncScreenTabsUi();
    }
    document.dispatchEvent(new CustomEvent('screenadded', { detail: { index: insertedIdx + 1, screen: clone } }));
    return screenDescriptor(clone, insertedIdx);
  }

  var cachedMeta = null;
  function readExportMetadata() {
    if (cachedMeta) return cachedMeta;
    var node = document.getElementById('export-metadata');
    if (!node) return null;
    try { cachedMeta = JSON.parse(node.textContent || '{}'); } catch (e) { cachedMeta = null; }
    return cachedMeta;
  }

  function listAssets() {
    var meta = readExportMetadata();
    return meta && Array.isArray(meta.assetIndex) ? meta.assetIndex.slice() : [];
  }

  function componentEntries() {
    var tpl = document.getElementById('export-components');
    if (!tpl || !tpl.content) return [];
    return Array.prototype.slice.call(tpl.content.querySelectorAll('.export-component-entry'));
  }

  function listComponents() {
    return componentEntries().map(function (entry) {
      return {
        setName: entry.getAttribute('data-component-set') || '',
        setId: entry.getAttribute('data-component-set-id') || '',
        variantName: entry.getAttribute('data-component-variant') || '',
        nodeId: entry.getAttribute('data-component-id') || '',
        source: entry.getAttribute('data-component-source') || 'main',
        width: parseFloat(entry.getAttribute('data-design-width')) || 0,
        height: parseFloat(entry.getAttribute('data-design-height')) || 0
      };
    });
  }

  function cloneComponent(query) {
    var entries = componentEntries();
    if (entries.length === 0 || !query) return null;
    var hit = null;
    if (typeof query === 'object') {
      var qId = query.nodeId ? String(query.nodeId) : '';
      var qSet = query.setName ? String(query.setName) : '';
      var qVar = query.variantName ? String(query.variantName) : '';
      for (var i = 0; i < entries.length; i += 1) {
        var e = entries[i];
        if (qId && e.getAttribute('data-component-id') !== qId) continue;
        if (qSet && e.getAttribute('data-component-set') !== qSet) continue;
        if (qVar && e.getAttribute('data-component-variant') !== qVar) continue;
        hit = e;
        break;
      }
      if (!hit && (qSet || qVar)) {
        var qSetLo = qSet.toLowerCase();
        var qVarLo = qVar.toLowerCase();
        for (var j = 0; j < entries.length; j += 1) {
          var ej = entries[j];
          var sLo = (ej.getAttribute('data-component-set') || '').toLowerCase();
          var vLo = (ej.getAttribute('data-component-variant') || '').toLowerCase();
          if (qSetLo && sLo.indexOf(qSetLo) === -1) continue;
          if (qVarLo && vLo.indexOf(qVarLo) === -1) continue;
          hit = ej;
          break;
        }
      }
    } else {
      var key = String(query);
      var keyLo = key.toLowerCase();
      for (var a = 0; a < entries.length; a += 1) {
        if (entries[a].getAttribute('data-component-id') === key) { hit = entries[a]; break; }
      }
      if (!hit) {
        for (var b = 0; b < entries.length; b += 1) {
          var eb = entries[b];
          var full = (eb.getAttribute('data-component-set') || '') + '/' + (eb.getAttribute('data-component-variant') || '');
          if (full === key || eb.getAttribute('data-component-variant') === key || eb.getAttribute('data-component-set') === key) {
            hit = eb;
            break;
          }
        }
      }
      if (!hit) {
        for (var c = 0; c < entries.length; c += 1) {
          var ec = entries[c];
          var fullLo = ((ec.getAttribute('data-component-set') || '') + '/' + (ec.getAttribute('data-component-variant') || '')).toLowerCase();
          if (fullLo.indexOf(keyLo) !== -1) { hit = ec; break; }
        }
      }
    }
    if (!hit || !hit.firstElementChild) return null;
    return hit.firstElementChild.cloneNode(true);
  }

  function onStageChange(listener) {
    if (typeof listener !== 'function') return function () {};
    var wrapped = function (event) { listener(event.detail); };
    document.addEventListener('stagechange', wrapped);
    return function () { document.removeEventListener('stagechange', wrapped); };
  }

  function onScreenChange(listener) {
    if (typeof listener !== 'function') return function () {};
    var wrapped = function (event) { listener(event.detail); };
    document.addEventListener('screenchange', wrapped);
    return function () { document.removeEventListener('screenchange', wrapped); };
  }

  var lightController = typeof window.__CREATE_OPTICAL_LIGHT_CONTROLLER__ === 'function'
    ? window.__CREATE_OPTICAL_LIGHT_CONTROLLER__({
        getActiveScreen: function () { return screenDescriptor(screens[activeScreenIndex] || screens[0], activeScreenIndex); },
        getLayerRect: getLayerRect,
        loadImage: loadImage,
        onStageChange: onStageChange,
        onScreenChange: onScreenChange
      })
    : null;

  (function bindLightPanel() {
    var panel = document.getElementById('light-panel');
    if (!panel || !lightController) return;
    var badge = document.getElementById('light-badge');
    var enabledBox = document.getElementById('light-enabled');
    var emittersBox = document.getElementById('light-emitters');
    var copyBtn = document.getElementById('light-copy-config');
    var presetBtns = Array.prototype.slice.call(panel.querySelectorAll('[data-light-preset]'));
    var sliders = Array.prototype.slice.call(panel.querySelectorAll('input[data-light-param]'));

    function syncPanel() {
      var active = lightController.isActivated();
      panel.hidden = !active;
      if (!active) return;
      var cfg = lightController.getConfig();
      var list = lightController.list();
      if (badge) badge.textContent = (cfg.enabled ? '开' : '关') + ' · ' + list.length + ' 项';
      if (enabledBox) enabledBox.checked = cfg.enabled;
      presetBtns.forEach(function (btn) {
        btn.setAttribute('aria-pressed', String(btn.getAttribute('data-light-preset') === cfg.preset));
      });
      sliders.forEach(function (input) {
        var key = input.getAttribute('data-light-param');
        var val = cfg[key];
        if (typeof val === 'number') {
          input.value = String(val);
          var out = input.nextElementSibling;
          if (out) out.textContent = key === 'streakAngle' ? Math.round(val) + '°' : val.toFixed(2);
        }
      });
      if (emittersBox) {
        emittersBox.innerHTML = '';
        if (list.length === 0) {
          var empty = document.createElement('p');
          empty.className = 'light-empty';
          empty.textContent = '当前无活跃发光体（休眠）';
          emittersBox.appendChild(empty);
        } else {
          list.forEach(function (item) {
            var chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'light-emitter-chip';
            chip.title = item.id + '（' + item.mode + ' / ' + (item.kind === 'pulse' ? '脉冲' : '常驻') + '）';
            var dot = document.createElement('span');
            dot.className = 'light-emitter-dot';
            dot.style.background = item.color;
            chip.appendChild(dot);
            chip.appendChild(document.createTextNode(item.id));
            chip.addEventListener('mouseenter', function () { lightController.highlight(item.id); });
            chip.addEventListener('mouseleave', function () { lightController.highlight(null); });
            chip.addEventListener('focus', function () { lightController.highlight(item.id); });
            chip.addEventListener('blur', function () { lightController.highlight(null); });
            emittersBox.appendChild(chip);
          });
        }
      }
    }

    if (enabledBox) {
      enabledBox.addEventListener('change', function () { lightController.setEnabled(enabledBox.checked); });
    }
    presetBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        lightController.setPreset(btn.getAttribute('data-light-preset'));
      });
    });
    sliders.forEach(function (input) {
      input.addEventListener('input', function () {
        var patch = {};
        patch[input.getAttribute('data-light-param')] = parseFloat(input.value);
        lightController.configure(patch);
      });
    });
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var text = JSON.stringify(lightController.getConfig(), null, 2);
        var done = function () {
          var prev = copyBtn.textContent;
          copyBtn.textContent = '已复制参数';
          setTimeout(function () { copyBtn.textContent = prev; }, 1400);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () { done(); });
        } else {
          try {
            var area = document.createElement('textarea');
            area.value = text;
            area.style.position = 'fixed';
            area.style.top = '-999px';
            document.body.appendChild(area);
            area.select();
            document.execCommand('copy');
            document.body.removeChild(area);
          } catch (e) {}
          done();
        }
      });
    }
    lightController.subscribe(syncPanel);
    syncPanel();
  })();

  window.__EXPORT_VFX__ = Object.freeze({
    runtime: typeof window.PIXI === 'object' && window.PIXI ? 'pixi-v8' : null,
    filters: window.PIXI_FILTERS ? Object.keys(window.PIXI_FILTERS) : [],
    light: lightController,
    getScreens: function () { return screens.map(screenDescriptor); },
    getActiveScreen: function () { return screenDescriptor(screens[activeScreenIndex] || screens[0], activeScreenIndex); },
    createInteractiveScreen: createInteractiveScreen,
    listAssets: listAssets,
    listComponents: listComponents,
    cloneComponent: cloneComponent,
    getAssetVar: getAssetVar,
    getAssetUrl: getAssetUrl,
    loadImage: loadImage,
    getLayerRect: getLayerRect,
    onStageChange: onStageChange,
    onScreenChange: onScreenChange
  });
})();
`.trim();

/**
 * 超大素材的运行时：Chromium 会丢弃超过约 2MB 的单个 CSS 声明值，
 * 这类素材不进样式表，而是放在 JSON 里，由这段脚本拼成 Blob URL 注入变量。
 * Blob URL 属于本文档自身，不产生任何外部请求。
 */
const ASSET_RUNTIME = `
(function () {
  var node = document.getElementById('asset-payload');
  if (!node) return;
  var items = JSON.parse(node.textContent || '[]');
  for (var i = 0; i < items.length; i += 1) {
    var item = items[i];
    var binary = atob(item.base64);
    var bytes = new Uint8Array(binary.length);
    for (var j = 0; j < binary.length; j += 1) bytes[j] = binary.charCodeAt(j);
    var url = URL.createObjectURL(new Blob([bytes], { type: item.mime }));
    document.documentElement.style.setProperty(item.variable, 'url("' + url + '")');
  }
})();
`.trim();

/** 超大素材的 JSON 载荷；`<` 转义，避免出现 `</script>` 提前结束标签。 */
function renderAssetPayload(payload: { variable: string; mime: string; base64: string }[]): string[] {
  const json = JSON.stringify(payload).replace(/</g, '\\u003c');
  return [
    `  <script type="application/json" id="asset-payload">${json}</script>`,
    `  <script>\n${ASSET_RUNTIME}\n  </script>`
  ];
}

/** 离线 PixiJS v8 + 精选 pixi-filters v6 特效运行时（ADR-0004）；按需内嵌进单文件 HTML。 */
function renderPixiVfxRuntime(): string[] {
  const runtime = (typeof __PIXI_VFX_RUNTIME_SOURCE__ === 'string' ? __PIXI_VFX_RUNTIME_SOURCE__ : '')
    .replace(/<\/script/gi, '<\\/script');
  if (!runtime) return [];
  return [`  <script id="pixi-vfx-runtime">\n${runtime}\n  </script>`];
}

/** 3D 模型的离线载荷与 WebGL2 运行时（#106／#107）；仅当本屏有已验证的模型时内嵌。 */
function renderModelPayload(models: PreparedModel[]): string[] {
  const payload = models.map(model => ({
    nodeId: model.nodeId,
    name: model.name,
    file: model.file,
    glbBase64: model.glbBase64,
    files: model.files,
    settings: model.settings,
    selectedAnimation: chooseAnimation(model.animations, model.settings.animation),
    animations: model.animations.map(anim => ({ index: anim.index, name: anim.name, duration: anim.duration }))
  }));
  const json = JSON.stringify(payload).replace(/</g, '\\u003c');
  const runtime = (typeof __GLB_RUNTIME_SOURCE__ === 'string' ? __GLB_RUNTIME_SOURCE__ : '')
    .replace(/<\/script/gi, '<\\/script');
  return [
    `  <script type="application/json" id="model-payload">${json}</script>`,
    `  <script>\n${runtime}\n  </script>`
  ];
}

/**
 * 右侧工具区（#68）：只放调试辅助，不参与设计展示。
 *
 * 里面固定两个区块：
 * - `data-rail="meta"`：插件自带的比例切换与说明；
 * - `data-rail="tools"`：留给 AI 与后续交互的落点，新增控件一律写在这里。
 */
function renderToolRail(version: string, roots: NodeSnapshot[]): string {
  const sections = PROMPT_SECTIONS.map(section =>
    [
      '          <section>',
      `            <h3>${escapeHtml(section.title)}</h3>`,
      '            <ul>',
      ...section.lines.map(line => `              <li>${escapeHtml(line)}</li>`),
      '            </ul>',
      '          </section>'
    ].join('\n')
  );
  const screenSwitcher =
    roots.length > 1
      ? [
          `      <h2>屏切换（${roots.length} 屏）</h2>`,
          '      <div class="screen-tabs" role="group" aria-label="屏切换">',
          ...roots.map(
            (screen, idx) =>
              `        <button type="button" class="screen-tab" data-screen-target="${idx + 1}" aria-pressed="${idx === 0 ? 'true' : 'false'}" title="${escapeHtml(screen.name)} · ${px(screen.w)} × ${px(screen.h)}">${idx + 1}. ${escapeHtml(screen.name)}</button>`
          ),
          '      </div>'
        ]
      : [];
  return [
    '  <aside class="rail" id="tool-rail" aria-label="工具区">',
    '    <div class="rail-head">',
    '      <span class="rail-title">工具区</span>',
    '      <button type="button" id="rail-collapse">收起</button>',
    '    </div>',
    '    <section class="rail-block" data-rail="meta">',
    ...screenSwitcher,
    '      <h2>画布比例</h2>',
    '      <div class="ratio-group" role="group" aria-label="画布比例">',
    '        <button type="button" class="ratio" data-ratio="16:9" aria-pressed="false">16:9</button>',
    '        <button type="button" class="ratio" data-ratio="21:9" aria-pressed="false">21:9</button>',
    '        <button type="button" class="ratio" data-ratio="4:3" aria-pressed="false">4:3</button>',
    '      </div>',
    '      <details class="light-panel" id="light-panel" hidden>',
    '        <summary>光感增强 <span id="light-badge"></span></summary>',
    '        <div class="light-body">',
    '          <label class="light-toggle"><input type="checkbox" id="light-enabled" checked>开启光感增强</label>',
    '          <div class="light-presets" role="group" aria-label="光感预设">',
    '            <button type="button" data-light-preset="subtle" aria-pressed="true">克制日常</button>',
    '            <button type="button" data-light-preset="gacha" aria-pressed="false">抽卡爆发</button>',
    '            <button type="button" data-light-preset="cinematic" aria-pressed="false">电影光感</button>',
    '          </div>',
    '          <div class="light-sliders">',
    '            <label class="light-slider-row"><span>总强度</span><input type="range" data-light-param="intensity" min="0" max="2" step="0.05" value="0.72"><output>0.72</output></label>',
    '            <label class="light-slider-row"><span>扩散衰减</span><input type="range" data-light-param="spread" min="0.4" max="2.2" step="0.05" value="1.00"><output>1.00</output></label>',
    '            <label class="light-slider-row"><span>镜头拉丝</span><input type="range" data-light-param="streakIntensity" min="0" max="1" step="0.02" value="0.14"><output>0.14</output></label>',
    '            <label class="light-slider-row"><span>拉丝角度</span><input type="range" data-light-param="streakAngle" min="-45" max="45" step="1" value="0"><output>0°</output></label>',
    '            <label class="light-slider-row"><span>边缘色散</span><input type="range" data-light-param="chromatic" min="0" max="1" step="0.02" value="0.18"><output>0.18</output></label>',
    '          </div>',
    '          <div class="light-emitters" id="light-emitters"></div>',
    '          <button type="button" id="light-copy-config">复制当前参数</button>',
    '        </div>',
    '      </details>',
    `      <button type="button" class="rail-prompt-toggle" id="prompt-toggle" aria-expanded="false" aria-controls="prompt-body">说明（固化提示词 ${escapeHtml(version)}）</button>`,
    '      <div class="rail-prompt-body" id="prompt-body" hidden>',
    ...sections,
    '      </div>',
    '    </section>',
    '    <section class="rail-block" data-rail="tools"><!-- AI：后续新增的辅助按钮、开关、状态切换一律写在这里，不要放进展示区，也不要浮在画布上。 --></section>',
    '  </aside>',
    '  <button type="button" class="rail-open" id="rail-open">工具区</button>'
  ].join('\n');
}

/** 渲染惰性关联组件库 `<template id="export-components">` 与对应元数据目录。 */
function renderComponentLibrary(
  components: ComponentBundleEntry[],
  state: RenderState
): { templateLines: string[]; catalog: ComponentCatalogEntry[]; summary: ComponentLibrarySummary } {
  const skipped: string[] = [];
  if (components.length === 0) {
    return { templateLines: [], catalog: [], summary: { sets: 0, variants: 0, skipped } };
  }
  const isolatedState: RenderState = {
    layers: 0,
    hiddenLayers: [],
    skippedLayers: [],
    flatLayers: [],
    degradedPaints: [],
    blendLayers: [],
    compatIssues: [],
    maskLayers: [],
    colors: state.colors,
    masks: state.masks,
    fontPlan: state.fontPlan,
    fontVariables: state.fontVariables,
    assets: state.assets,
    modelsById: state.modelsById,
    modelFailuresById: state.modelFailuresById,
    usedModels: [],
    modelLayers: [],
    visibleModelFailures: []
  };

  const entryLines: string[] = [];
  const catalog: ComponentCatalogEntry[] = [];
  const setKeys = new Set<string>();

  const collectSummary = (node: NodeSnapshot): { assetVars: string[]; layerNames: string[] } => {
    const assetVars: string[] = [];
    const layerNames: string[] = [];
    const walk = (n: NodeSnapshot): void => {
      if (n.imageHash) {
        const asset = state.assets.entries.get(n.imageHash);
        if (asset && assetVars.indexOf(asset.variable) === -1) assetVars.push(asset.variable);
      }
      if (n.name && layerNames.length < 16 && layerNames.indexOf(n.name) === -1) {
        layerNames.push(n.name);
      }
      for (const child of n.children ?? []) walk(child);
    };
    walk(node);
    return { assetVars, layerNames };
  };

  for (const item of components) {
    const normalized: NodeSnapshot = { ...item.snapshot, x: 0, y: 0, visible: true };
    const rendered = renderLayer(normalized, { depth: 3, state: isolatedState, effectivelyVisible: true });
    if (!rendered) continue;
    setKeys.add(item.setId || item.setName);
    const setIdAttr = item.setId ? ` data-component-set-id="${escapeHtml(item.setId)}"` : '';
    entryLines.push(
      `    <div class="export-component-entry" data-component-set="${escapeHtml(item.setName)}"${setIdAttr} data-component-variant="${escapeHtml(item.variantName)}" data-component-id="${escapeHtml(item.nodeId)}" data-component-source="${escapeHtml(item.source)}" data-design-width="${px(normalized.w)}" data-design-height="${px(normalized.h)}">`,
      rendered,
      '    </div>'
    );
    const { assetVars, layerNames } = collectSummary(normalized);
    catalog.push({
      setName: item.setName,
      ...(item.setId ? { setId: item.setId } : {}),
      variantName: item.variantName,
      nodeId: item.nodeId,
      source: item.source,
      width: normalized.w,
      height: normalized.h,
      assets: assetVars,
      layers: layerNames
    });
  }

  const templateLines =
    entryLines.length > 0
      ? ['  <template id="export-components">', ...entryLines, '  </template>']
      : [];
  return {
    templateLines,
    catalog,
    summary: { sets: setKeys.size, variants: catalog.length, skipped }
  };
}

export function generateExport(input: GenerateInput): GeneratedExport {
  const roots = input.roots && input.roots.length > 0 ? input.roots : [input.root];
  const root = roots[0];
  const { meta } = input;
  const components = input.components ?? [];
  const allTrees = components.length > 0 ? [...roots, ...components.map(entry => entry.snapshot)] : roots;
  const combinedRoot: NodeSnapshot =
    allTrees.length === 1
      ? allTrees[0]
      : {
          id: '__screens__',
          name: '',
          kind: 'GROUP',
          x: 0,
          y: 0,
          w: root.w,
          h: root.h,
          visible: true,
          fill: null,
          children: allTrees
        };
  const fontPlan = planFonts(combinedRoot, input.fonts ?? []);
  const assets = buildAssetTable(combinedRoot, input.assets, input.missingAssets);
  const modelsById = new Map<string, PreparedModel>();
  for (const model of input.models ?? []) modelsById.set(model.nodeId, model);
  const modelFailuresById = new Map<string, ModelIssue>();
  for (const failure of input.modelFailures ?? []) modelFailuresById.set(failure.nodeId, failure);
  const state: RenderState = {
    layers: 0,
    hiddenLayers: [],
    skippedLayers: [],
    flatLayers: [],
    degradedPaints: [],
    blendLayers: [],
    compatIssues: [],
    maskLayers: [],
    colors: new Map(),
    masks: new Map(),
    fontPlan,
    fontVariables: new Map(),
    assets,
    modelsById,
    modelFailuresById,
    usedModels: [],
    modelLayers: [],
    visibleModelFailures: []
  };
  const version = meta.promptVersion || PROMPT_VERSION;
  const embedVfxRuntime = input.embedVfxRuntime === true;
  const vfxRuntime: VfxRuntimeKind | null = embedVfxRuntime ? 'pixi-v8' : null;

  // 逐屏渲染：颜色、蒙版、字体与素材变量跨屏共享去重；多屏明细自动带上屏名前缀。
  const multiScreen = roots.length > 1;
  const screenSections: string[] = [];
  for (let i = 0; i < roots.length; i += 1) {
    const screenRoot = roots[i];
    const hiddenStart = state.hiddenLayers.length;
    const skippedStart = state.skippedLayers.length;
    const flatStart = state.flatLayers.length;
    const degradedStart = state.degradedPaints.length;
    const blendStart = state.blendLayers.length;
    const compatStart = state.compatIssues.length;
    const maskStart = state.maskLayers.length;
    const modelLayerStart = state.modelLayers.length;
    const modelFailStart = state.visibleModelFailures.length;

    const stageHtml = renderStage(screenRoot, state);

    if (multiScreen) {
      const prefix = `${screenRoot.name} / `;
      for (let j = hiddenStart; j < state.hiddenLayers.length; j += 1) state.hiddenLayers[j] = prefix + state.hiddenLayers[j];
      for (let j = skippedStart; j < state.skippedLayers.length; j += 1) state.skippedLayers[j] = prefix + state.skippedLayers[j];
      for (let j = flatStart; j < state.flatLayers.length; j += 1) state.flatLayers[j].name = prefix + state.flatLayers[j].name;
      for (let j = degradedStart; j < state.degradedPaints.length; j += 1) state.degradedPaints[j].name = prefix + state.degradedPaints[j].name;
      for (let j = blendStart; j < state.blendLayers.length; j += 1) state.blendLayers[j].name = prefix + state.blendLayers[j].name;
      for (let j = compatStart; j < state.compatIssues.length; j += 1) state.compatIssues[j].name = prefix + state.compatIssues[j].name;
      for (let j = maskStart; j < state.maskLayers.length; j += 1) state.maskLayers[j].name = prefix + state.maskLayers[j].name;
      for (let j = modelLayerStart; j < state.modelLayers.length; j += 1) state.modelLayers[j].name = prefix + state.modelLayers[j].name;
      for (let j = modelFailStart; j < state.visibleModelFailures.length; j += 1) state.visibleModelFailures[j].name = prefix + state.visibleModelFailures[j].name;
    }

    const canvasIdAttr = i === 0 ? ' id="canvas"' : '';
    const hiddenAttr = i === 0 ? '' : ' hidden';
    screenSections.push(
      `    <section class="screen" data-screen-name="${escapeHtml(screenRoot.name)}" data-screen-index="${i + 1}" data-design-width="${px(screenRoot.w)}" data-design-height="${px(screenRoot.h)}"${hiddenAttr}>`,
      `      <div class="canvas"${canvasIdAttr}>`,
      stageHtml,
      '      </div>',
      '    </section>'
    );
  }

  // 关联主组件与同族变体：共用样式与素材表，独立渲染进惰性 <template>，不污染展示屏图层统计。
  const componentLib = renderComponentLibrary(components, state);
  const componentLibrary: ComponentLibrarySummary = {
    sets: componentLib.summary.sets,
    variants: componentLib.summary.variants,
    skipped: [...(input.componentSkipped ?? []), ...componentLib.summary.skipped]
  };

  // 未挂在图层节点上的独立模型失败（例如调用方直接传入）：同样记入失败清单。
  const recordedFailureIds = new Set(state.visibleModelFailures.map(item => item.nodeId));
  const recordedLayerIds = new Set(state.modelLayers.map(item => item.id));
  for (const failure of input.modelFailures ?? []) {
    if (!recordedLayerIds.has(failure.nodeId) && !recordedFailureIds.has(failure.nodeId)) {
      state.visibleModelFailures.push(failure);
      state.modelLayers.push({
        id: failure.nodeId,
        name: failure.name,
        state: 'error',
        hasAnimations: false,
        animation: null,
        animations: [],
        reason: failure.reason
      });
    }
  }

  // 缺项由六份清单一次性派生：素材、节点导出、填充降级、字体子集化失败、兼容性缺项、3D 模型失败。
  // 「未匹配字族」只在面板报告里列出（#59），不算缺项；同一批数据不再反复过滤。
  const issueCounts: Record<ReportIssueKind, number> = { asset: 0, node: 0, paint: 0, font: 0, compat: 0, model: 0 };
  const issues: ReportIssue[] = [];
  const addIssue = (kind: ReportIssueKind, name: string, reason: string): void => {
    issues.push({ kind, name, reason });
    issueCounts[kind] += 1;
  };
  for (const item of assets.missingAssets) addIssue('asset', item.name, item.reason);
  for (const item of assets.nodeExportFailures) addIssue('node', item.name, item.reason);
  for (const item of state.degradedPaints) addIssue('paint', item.name, item.reason);
  for (const failure of input.fontFailures ?? []) {
    addIssue(
      'font',
      failure.family || failure.style || '字体',
      `字体子集化失败，已降级为系统字体：${failure.reason}`
    );
  }
  const compatIssues: { id?: string; name: string; reason: string; kind: 'compat' | 'model' }[] = [];
  for (const item of state.compatIssues) {
    compatIssues.push(item);
    addIssue('compat', item.name, item.reason);
  }
  for (const item of input.compatIssues ?? []) {
    const kind = item.kind === 'model' ? 'model' : 'compat';
    const entry: { id?: string; name: string; reason: string; kind: 'compat' | 'model' } = {
      name: item.name,
      reason: item.reason,
      kind
    };
    if (item.id) entry.id = item.id;
    compatIssues.push(entry);
    addIssue(kind, item.name, item.reason);
  }
  for (const failure of state.visibleModelFailures) addIssue('model', failure.name, failure.reason);
  const complete = issues.length === 0;

  const usedFamilies = new Set([...state.fontVariables.values()].map(entry => entry.family.trim().toLowerCase()));
  const usedFonts = (input.fonts ?? []).filter(font => usedFamilies.has(font.family.trim().toLowerCase()));
  const style = styleSheet(root.w, root.h, state.colors, state.fontVariables, usedFonts, assets.declarations, state.masks);
  const docTitle = multiScreen
    ? `${escapeHtml(root.name)} 等 ${roots.length} 屏 · 选区导出 HTML`
    : `${escapeHtml(root.name)} · 选区导出 HTML`;

  const html = [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${docTitle}</title>`,
    renderPromptComment(version),
    `<style>\n${style}\n</style>`,
    ...(assets.payload.length > 0 ? renderAssetPayload(assets.payload) : []),
    '</head>',
    '<body>',
    '  <main class="viewport" id="viewport">',
    ...screenSections,
    '  </main>',
    renderToolRail(version, roots),
    ...componentLib.templateLines,
    '  <!-- ================ 变更记录（每次改动追加一条：日期 / 改了什么 / 为什么） ================ -->',
    `  <!-- ${version} / ${meta.exportedAt} / 由「选区导出 HTML」插件从 Figma 首次导出。 -->`,
    ...(embedVfxRuntime ? renderPixiVfxRuntime() : []),
    `<script>\n${SCRIPT}\n</script>`,
    renderMetadata({
      root,
      roots,
      meta,
      layers: state.layers,
      fonts: usedFonts,
      assets: assets.count,
      flatLayers: state.flatLayers,
      blendLayers: state.blendLayers,
      maskLayers: state.maskLayers,
      compatIssues,
      modelLayers: state.modelLayers,
      issues,
      issueCounts,
      hiddenLayers: state.hiddenLayers,
      skippedLayers: state.skippedLayers,
      complete,
      vfxRuntime,
      assetIndex: assets.index,
      components: componentLib.catalog,
      componentLibrary
    }),
    ...(state.usedModels.length > 0 ? renderModelPayload(state.usedModels) : []),
    '</body>',
    '</html>',
    ''
  ].join('\n');

  return {
    html,
    report: {
      screens: roots.length,
      layers: state.layers,
      assets: assets.count,
      bytes: new TextEncoder().encode(html).length,
      complete,
      issues,
      issueCounts,
      blendLayers: state.blendLayers,
      flatLayers: state.flatLayers,
      downscaled: assets.downscaled,
      // 未匹配字族只在面板报告里列出，不算缺项（#59 口径）。
      missingFonts: fontPlan.missingFonts,
      missingAssets: assets.missingAssets,
      nodeExportFailures: assets.nodeExportFailures,
      degradedPaints: state.degradedPaints,
      maskLayers: state.maskLayers,
      compatIssues,
      modelLayers: state.modelLayers,
      modelFailures: state.visibleModelFailures,
      hiddenLayers: state.hiddenLayers,
      skippedLayers: state.skippedLayers,
      vfxRuntime,
      componentLibrary
    }
  };
}
