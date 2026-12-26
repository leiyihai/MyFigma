import type {
  ComponentBundleEntry,
  ComponentBundleSource,
  CssMatrix,
  ExportMeta,
  NodeKind,
  NodeSnapshot,
  SnapshotBooleanOperation,
  SnapshotCompatIssue,
  SnapshotEffect,
  SnapshotFill,
  SnapshotGradientFill,
  SnapshotMaskChild,
  SnapshotMaskShape,
  SnapshotModelRef,
  SnapshotRGBA,
  SnapshotStroke,
  SnapshotText,
  SnapshotTransform,
  SnapshotVectorPath
} from './src/generator';
import type { ModelIssue, ModelSource } from './src/models';
import { styleWeight } from './src/fonts';
import { collectImageUsages } from './src/assets';
import { planFlatten, type FlatEffectFacts, type FlatNodeFacts, type FlatPaintFacts } from './src/flat';
import {
  isAbnormalBlendMode,
  isCssGradient,
  isGradientCategory,
  isNormalBlendMode,
  isUnsupportedGradient,
  paintCategory
} from './src/paint';
import { PROMPT_VERSION } from './src/prompt';

/**
 * 选区导出 HTML（#60，父规格 #59）：主线程只读画布。
 *
 * 选区必须恰好是一个 Frame：空选、多选、Group 或普通图层都只回一句
 *「请只选一个 Frame」，不做包围盒合成、也不递归找 Frame。
 *
 * 合法选区时把 Frame 子树拍成可序列化快照交给 UI：几何（相对父图层的 x／y／w／h）、
 * 图层名、节点 ID、可见性、填充（图片填充只带 hash、缩放模式、裁切矩阵与平铺倍数）。
 * HTML 拼装、缩放脚本、提示词与元数据都在 UI 线程的纯函数生成器里完成
 *（`src/generator.ts`），主线程不碰 DOM，也不写任何 Figma 数据。
 *
 * 图片字节也在主线程取（`figma.getImageByHash(hash).getBytesAsync()`）：按 hash 去重后
 * 分批把 `Uint8Array` 发给 UI，单张失败只记缺项（#63）。解码、降采样与 base64 编码需要
 * 浏览器能力，留在 UI 线程。文本节点在这里拍成 `text` 快照（原文、字体、字号、行高、字距、
 * 对齐、字色，见 #64），字体匹配与子集化在 UI 线程完成。
 *
 * 整块贴图（#65）：先按 `src/flat.ts` 的纯函数规则决定哪些图层整体成位图，命中的子树在
 * 快照里收成一个 `FLAT` 节点（带 `isFlat`／`flatReason`／合成用的 `imageHash`），子树不再
 * 展开；位图由 `node.exportAsync({ format: 'PNG', contentsOnly: false })` 连同父级背景导出，
 * 以 `flat:<node id>` 的假 hash 混进 #63 的素材管线。最终合成不透明底由 UI 线程用 canvas
 * 完成。导出不写 plugin data、不建对象、不改选区。
 */

type PluginMessage = { type?: string; includeComponents?: boolean };

type SelectionFrameInfo = { id: string; name: string; width: number; height: number };

type SelectionState =
  | { state: 'ready'; frame: SelectionFrameInfo; frames: SelectionFrameInfo[] }
  | { state: 'invalid'; reason: 'empty' | 'group' | 'not-frame' | 'mixed'; message: string };

type FillInfo = {
  fills: SnapshotFill[];
  fill: SnapshotFill | null;
  imageHash?: string;
  imageScaleMode?: string;
  /** CROP 的裁切矩阵、TILE 的缩放倍数与图片旋转角（#63）。 */
  imageTransform?: SnapshotTransform;
  imageScalingFactor?: number;
  imageRotation?: number;
  /** 角度／菱形渐变被近似成纯色时的降级原因；报告里要写明，不许静默。 */
  fillDegraded?: string;
};

/** 分批发给 UI 的一张素材：消息里只放纯对象与 Uint8Array。 */
type AssetMessageItem = {
  hash: string;
  name: string;
  width: number;
  height: number;
  bytes: Uint8Array;
  /** 整块贴图的位图（#65）；UI 要在 canvas 上铺不透明底后重编码。 */
  flat?: boolean;
  /** 整块贴图的合成底色，十六进制；从 boundary 自身填充推导，不是不透明纯色时是近似色。 */
  background?: string;
};

/** 一次整块贴图导出任务：目标节点、假 hash 与合成底色（无可见填充的透明子树不铺底）。 */
type FlatAssetTask = { hash: string; node: SceneNode; background?: string };
/**
 * 缺项消息（#66）：素材取字节失败与节点位图导出失败分开标，
 * 让面板与报告能说清「缺的是一张图」还是「这个节点没导出成功」。
 */
type MissingAssetMessage = {
  hash: string;
  name: string;
  reason: string;
  kind: 'asset' | 'node';
};

/** 单个素材批次的上限：超大的设计稿也不会把几兆字节塞进一条消息。 */
const ASSET_BATCH_BYTES = 2 * 1024 * 1024;
const ASSET_BATCH_ITEMS = 16;

const INVALID_SELECTION = '请选择一个或多个 Frame';

/** Pigma 3D 共享插件数据的命名空间与键（#106，只读）。 */
const PIGMA_NAMESPACE = 'ligma';
const PIGMA_KEY_SETTINGS = '3d';
const PIGMA_KEY_MODEL_COUNT = '3d-model';
const PIGMA_KEY_MODEL_PREFIX = '3d-model-';
const MAX_MODEL_CHUNKS = 4096;

/** 只读读取共享插件数据；节点不支持或读取异常时返回空串，绝不写入源稿。 */
function readSharedData(node: SceneNode, namespace: string, key: string): string {
  const getter = (node as Partial<{ getSharedPluginData: (ns: string, k: string) => string }>).getSharedPluginData;
  if (typeof getter !== 'function') return '';
  try {
    const value = getter.call(node, namespace, key);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

function hasPigmaModel(node: SceneNode): boolean {
  return readSharedData(node, PIGMA_NAMESPACE, PIGMA_KEY_SETTINGS).trim().length > 0;
}

/** 快照上的最小模型引用：只标明它是模型层与文件名（若可读），大块字节单独发给 UI。 */
function readModelRef(node: SceneNode): SnapshotModelRef | undefined {
  const raw = readSharedData(node, PIGMA_NAMESPACE, PIGMA_KEY_SETTINGS).trim();
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { file?: unknown } | null;
    if (parsed && typeof parsed === 'object' && typeof parsed.file === 'string' && parsed.file.length > 0) {
      return { file: parsed.file };
    }
  } catch {
    // JSON 损坏会在 postModels 里记为 parse 失败；快照仍标记 model，避免被当成普通图片静默通过。
  }
  return {};
}

/** 整块贴图位图的假 hash 前缀；真实图片 hash 不会带这个前缀。 */
const FLAT_HASH_PREFIX = 'flat:';

/** 父级没有任何可读颜色时，用导出稿画布底色合成整块位图。 */
const DEFAULT_FLAT_BACKGROUND = '#17171a';

figma.showUI(__html__, { width: 360, height: 620, themeColors: true });

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** 跨线程／跨运行时的错误也能拿到可读原因，不依赖 `instanceof Error`。 */
function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

function childrenOf(node: SceneNode): SceneNode[] {
  const children = (node as Partial<ChildrenMixin>).children;
  return Array.isArray(children) ? children : [];
}

/** 颜色转 `#rrggbb`；合成整块位图时只关心底色，不写 alpha。 */
function hexColor(color: RGB | RGBA): string {
  const channel = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(finite(value) * 255))).toString(16).padStart(2, '0');
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/** 图层的可见填充；判定与取值都只看可见项。 */
function visibleFills(node: SceneNode): Paint[] {
  const paints = (node as Partial<GeometryMixin>).fills;
  if (!Array.isArray(paints)) return [];
  return paints.filter((paint: Paint) => paint.visible !== false);
}

/** 四种渐变的联合类型；用于让 TS 在分类判定后能读到 `gradientStops`。 */
type GradientPaintOf = Extract<
  Paint,
  { type: 'GRADIENT_LINEAR' | 'GRADIENT_RADIAL' | 'GRADIENT_ANGULAR' | 'GRADIENT_DIAMOND' }
>;

function isGradientPaint(paint: Paint): paint is GradientPaintOf {
  return isGradientCategory(paintCategory(paint.type));
}

/** 单个填充的代表色：纯色取自己，渐变取第一个色标；图片与视频没有单一底色。 */
function paintHexColor(paint: Paint): string | null {
  if (paint.type === 'SOLID') return hexColor(paint.color);
  if (isGradientPaint(paint)) {
    const stop = paint.gradientStops[0];
    return stop ? hexColor(stop.color) : null;
  }
  return null;
}

/** 角度／菱形渐变被近似成纯色时，报告里必须写明的降级原因。 */
const GRADIENT_DEGRADED_REASON = '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色';

/** 整块贴图的合成底色，以及它是不是近似色；color 为 null 表示透明子树保留透明通道。 */
type FlatBackground = { color: string | null; approximate: boolean };

/**
 * 整块贴图的合成底色：**从 boundary 节点自身的填充推导**，不再取父级链的第一个填充色。
 *
 * - 自身有不透明纯色填充：直接用该纯色。
 * - 自身有渐变等其它可见填充：取可解析近似色并标记「背景为近似色」。
 * - 自身无可见填充（透明子树，如被动态层保护降级后的独立图标／宝箱项）：返回 `color: null`，
 *   导出透明 PNG，避免把画布背后无关背景烤进位图或铺出黑块残影。
 */
/** 整块贴图导出默认 2× 清晰度（高分屏与缩放视口不发糊）；超 4096px 时按上限等比收敛。 */
const FLAT_EXPORT_SCALE = 2;
const FLAT_MAX_DIMENSION = 4096;

/** 非矩形矢量／形状节点（如独立布尔勾选图标）保留透明通道，不铺矩形实心底色。 */
const NON_BOX_FLAT_TYPES = new Set([
  'BOOLEAN_OPERATION',
  'VECTOR',
  'STAR',
  'POLYGON',
  'LINE',
  'ELLIPSE',
  'TEXT'
]);

function flatBackground(node: SceneNode): FlatBackground {
  if (NON_BOX_FLAT_TYPES.has(node.type)) return { color: null, approximate: false };
  const paints = visibleFills(node);
  if (paints.length === 0) return { color: null, approximate: false };
  for (const paint of paints) {
    if (paint.type === 'SOLID' && (paint.opacity ?? 1) >= 0.999) {
      return { color: hexColor(paint.color), approximate: false };
    }
  }
  for (const paint of paints) {
    const color = paintHexColor(paint);
    if (color) return { color, approximate: true };
  }
  return { color: null, approximate: false };
}

/** 这一层的填充能否完全不透明地铺满自身，用来判断它能不能当整块贴图边界。 */
function hasOpaqueBackground(node: SceneNode): boolean {
  if (node.type !== 'FRAME') return false;
  return visibleFills(node).some((paint: Paint) => {
    if ((paint.opacity ?? 1) < 0.999) return false;
    if (paint.type === 'SOLID') return true;
    if (isGradientPaint(paint)) {
      return paint.gradientStops.length > 0 && paint.gradientStops.every(stop => stop.color.a >= 0.999);
    }
    return false;
  });
}

type MaskInspection = {
  supported: boolean;
  maskType: string;
  maskShape?: SnapshotMaskShape;
  compatReason?: string;
};

/** 读取矢量节点的 vectorPaths：跳过空路径，只保留纯数据以便跨线程序列化。 */
function readVectorPaths(node: SceneNode): SnapshotVectorPath[] {
  const raw = (node as Partial<{ vectorPaths: readonly { windingRule?: unknown; data?: unknown }[] }>).vectorPaths;
  if (!Array.isArray(raw)) return [];
  const paths: SnapshotVectorPath[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry.data !== 'string' || !entry.data.trim()) continue;
    const rule = entry.windingRule;
    const windingRule: SnapshotVectorPath['windingRule'] =
      rule === 'EVENODD' || rule === 'NONE' || rule === 'NONZERO' ? rule : 'NONZERO';
    paths.push({ windingRule, data: entry.data });
  }
  return paths;
}

const BOOLEAN_OPS = new Set<SnapshotBooleanOperation>(['UNION', 'SUBTRACT', 'INTERSECT', 'EXCLUDE']);

function readBooleanOp(node: SceneNode): SnapshotBooleanOperation | null {
  const op = (node as Partial<BooleanOperationNode>).booleanOperation;
  return typeof op === 'string' && BOOLEAN_OPS.has(op as SnapshotBooleanOperation)
    ? (op as SnapshotBooleanOperation)
    : null;
}

/**
 * 递归从布尔组合节点提取可序列化的蒙版形状（#105）。
 * Figma 布尔节点自身的 vectorPaths 往往为 null，此时从可见子矢量（或嵌套布尔）提取轮廓，
 * 并把子层坐标相对布尔节点原点归一（Figma 布尔子层的 x/y/relativeTransform 位于父 Frame 坐标系）。
 */
function readBooleanMaskShape(node: SceneNode): { shape?: SnapshotMaskShape; reason?: string } {
  const ownPaths = readVectorPaths(node);
  if (ownPaths.length > 0) {
    return { shape: { kind: 'paths', paths: ownPaths } };
  }
  const op = readBooleanOp(node);
  if (!op) {
    const rawOp = (node as Partial<BooleanOperationNode>).booleanOperation ?? 'UNKNOWN';
    return { reason: `布尔组合蒙版（${String(rawOp)}）操作类型暂不支持` };
  }
  const visibleChildren = childrenOf(node).filter(child => child.visible !== false);
  if (visibleChildren.length === 0) {
    return { reason: `布尔组合蒙版（${op}）缺少可见子轮廓，无法还原` };
  }
  const origin: CoordOffset = { x: finite(node.x), y: finite(node.y) };
  const resultChildren: SnapshotMaskChild[] = [];
  for (const child of visibleChildren) {
    let childShape: SnapshotMaskShape;
    if (child.type === 'BOOLEAN_OPERATION') {
      const nested = readBooleanMaskShape(child);
      if (!nested.shape) return { reason: nested.reason };
      childShape = nested.shape;
    } else {
      const paths = readVectorPaths(child);
      if (paths.length === 0) {
        return {
          reason: `布尔组合蒙版（${op}）包含非矢量或缺少 vectorPaths 的子层「${child.name}」（${child.type}），无法还原`
        };
      }
      childShape = { kind: 'paths', paths };
    }
    const entry: SnapshotMaskChild = {
      x: finite(child.x) - origin.x,
      y: finite(child.y) - origin.y,
      w: finite(child.width),
      h: finite(child.height),
      shape: childShape
    };
    const matrix = readCssTransform(child, origin);
    if (matrix) entry.transform = matrix;
    resultChildren.push(entry);
  }
  return { shape: { kind: 'boolean', operation: op, children: resultChildren } };
}

/**
 * 检查蒙版节点：#104 支持矢量 Alpha 蒙版，#105 支持布尔组合 Alpha 蒙版（从子矢量路径构建，
 * 不走会返回 1×1 透明图的 exportAsync）。非 ALPHA 蒙版或缺少轮廓的蒙版记入 compatReason，
 * 由调用方按可见性决定是否报缺项。
 */
function inspectMask(node: SceneNode): MaskInspection | null {
  if ((node as { isMask?: unknown }).isMask !== true) return null;
  const rawType = (node as { maskType?: unknown }).maskType;
  const maskType = typeof rawType === 'string' && rawType ? rawType : 'ALPHA';
  if (maskType !== 'ALPHA') {
    return {
      supported: false,
      maskType,
      compatReason: `蒙版类型「${maskType}」暂不支持，仅支持 ALPHA 矢量／布尔蒙版`
    };
  }
  if (node.type === 'BOOLEAN_OPERATION') {
    const parsed = readBooleanMaskShape(node);
    if (!parsed.shape) {
      return {
        supported: false,
        maskType,
        compatReason: parsed.reason ?? '布尔组合蒙版无法还原，已降级处理'
      };
    }
    return {
      supported: true,
      maskType,
      maskShape: parsed.shape
    };
  }
  const paths = readVectorPaths(node);
  if (paths.length === 0) {
    return {
      supported: false,
      maskType,
      compatReason: '矢量 Alpha 蒙版缺少 vectorPaths 轮廓，无法还原'
    };
  }
  return {
    supported: true,
    maskType,
    maskShape: { kind: 'paths', paths }
  };
}

/**
 * 把 Figma 节点压成整块贴图判定需要的最小事实树（#65）：填充有哪几种、效果有哪些、
 * 混合模式／蒙版／旋转／不透明背景。判定规则本身在 `src/flat.ts` 里，是纯函数。
 */
function collectFlatFacts(
  node: SceneNode,
  nodesById: Map<string, SceneNode>
): FlatNodeFacts {
  nodesById.set(node.id, node);

  const paints: FlatPaintFacts[] = [];
  const fills = (node as Partial<GeometryMixin>).fills;
  if (Array.isArray(fills)) {
    for (const paint of fills) {
      if (paint.visible === false) continue;
      const fact: FlatPaintFacts = { type: paint.type };
      // 混合模式判定与整块贴图共用 `src/paint.ts` 的同一份谓词。
      if (!isNormalBlendMode(paint.blendMode)) fact.blendMode = paint.blendMode;
      if (paint.type === 'IMAGE' && Array.isArray(paint.filters) && paint.filters.length > 0) fact.hasFilters = true;
      paints.push(fact);
    }
  }

  const effects: FlatEffectFacts[] = [];
  const rawEffects = (node as Partial<BlendMixin>).effects;
  if (Array.isArray(rawEffects)) {
    for (const effect of rawEffects) {
      if (effect.visible === false) continue;
      const fact: FlatEffectFacts = { type: effect.type };
      if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') {
        if (effect.blurType === 'NORMAL' || effect.blurType === 'PROGRESSIVE') fact.blurType = effect.blurType;
      }
      effects.push(fact);
    }
  }

  const mask = inspectMask(node);

  const facts: FlatNodeFacts = {
    id: node.id,
    name: node.name,
    type: node.type,
    visible: node.visible !== false,
    paints,
    effects,
    opaque: hasOpaqueBackground(node),
    children: childrenOf(node).map(child => collectFlatFacts(child, nodesById))
  };
  if (hasPigmaModel(node)) facts.hasModel = true;
  const blendMode = (node as Partial<BlendMixin>).blendMode;
  if (typeof blendMode === 'string') facts.blendMode = blendMode;
  if (mask) {
    facts.isMask = true;
    if (mask.supported) facts.supportedMask = true;
  }
  const rotation = finite((node as Partial<LayoutMixin>).rotation);
  if (Math.abs(rotation) > 0.001) facts.rotation = rotation;
  return facts;
}

function readRgba(color: RGBA | RGB): SnapshotRGBA {
  const alpha = 'a' in color ? finite(color.a) : 1;
  return { r: finite(color.r), g: finite(color.g), b: finite(color.b), a: alpha };
}

function readTransform(transform: Transform): SnapshotTransform {
  return [
    [finite(transform[0][0]), finite(transform[0][1]), finite(transform[0][2])],
    [finite(transform[1][0]), finite(transform[1][1]), finite(transform[1][2])]
  ];
}

/**
 * 单个 Figma 填充转快照。
 *
 * 纯色、线性渐变、径向渐变原样保留；角度／菱形渐变无法用 CSS 还原，按首个色标
 * 近似成纯色，但调用方必须把降级原因写进报告（`readFills` 会置 `fillDegraded`），
 * 不许静默降级。
 */
function paintToFill(paint: Paint): SnapshotFill | null {
  if (paint.type === 'SOLID') {
    const { r, g, b } = paint.color;
    return { type: 'SOLID', color: { r, g, b }, opacity: paint.opacity ?? 1 };
  }
  if (isGradientPaint(paint) && isCssGradient(paintCategory(paint.type))) {
    if (paint.gradientStops.length === 0) return null;
    const gradient: SnapshotGradientFill = {
      type: paint.type === 'GRADIENT_RADIAL' ? 'GRADIENT_RADIAL' : 'GRADIENT_LINEAR',
      gradientTransform: readTransform(paint.gradientTransform),
      stops: paint.gradientStops.map(stop => ({ position: finite(stop.position), color: readRgba(stop.color) })),
      opacity: paint.opacity ?? 1
    };
    return gradient;
  }
  if (isGradientPaint(paint) && isUnsupportedGradient(paintCategory(paint.type))) {
    const stop = paint.gradientStops[0];
    if (!stop) return null;
    const color = readRgba(stop.color);
    return { type: 'SOLID', color, opacity: color.a * (paint.opacity ?? 1) };
  }
  return null;
}

/** 全部可见填充：图片只留 hash、缩放模式与裁切参数（#63 负责内嵌），其余按 Figma 数组顺序保留。 */
function readFills(node: SceneNode): FillInfo {
  const paints = (node as Partial<GeometryMixin>).fills;
  if (!Array.isArray(paints)) return { fills: [], fill: null };
  const fills: SnapshotFill[] = [];
  const info: FillInfo = { fills, fill: null };
  for (const paint of paints) {
    if (paint.visible === false) continue;
    if (paint.type === 'IMAGE') {
      if (!info.imageHash) {
        info.imageHash = paint.imageHash ?? undefined;
        info.imageScaleMode = paint.scaleMode;
        info.imageTransform = paint.imageTransform ? readTransform(paint.imageTransform) : undefined;
        if (typeof paint.scalingFactor === 'number' && Number.isFinite(paint.scalingFactor)) {
          info.imageScalingFactor = paint.scalingFactor;
        }
        if (typeof paint.rotation === 'number' && Number.isFinite(paint.rotation)) {
          info.imageRotation = paint.rotation;
        }
      }
      continue;
    }
    // 角度／菱形渐变无法用 CSS 还原：即便这一层因为 #dom 覆盖没被整块贴图，
    // 也要把「按首色标近似」的降级记进报告，绝不静默。
    if (isUnsupportedGradient(paintCategory(paint.type))) info.fillDegraded = GRADIENT_DEGRADED_REASON;
    const fill = paintToFill(paint);
    if (fill) fills.push(fill);
  }
  info.fill = fills[0] ?? null;
  return info;
}

/** 描边粗细：逐边不同（mixed）时取四边的平均值，避免整条描边消失。 */
function strokeWeightOf(node: SceneNode): number {
  const weight = (node as Partial<MinimalStrokesMixin>).strokeWeight;
  if (typeof weight === 'number' && Number.isFinite(weight)) return weight;
  const sides = node as Partial<IndividualStrokesMixin>;
  const weights = [sides.strokeTopWeight, sides.strokeRightWeight, sides.strokeBottomWeight, sides.strokeLeftWeight]
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (weights.length === 0) return 0;
  return weights.reduce((sum, value) => sum + value, 0) / weights.length;
}

/** 只取第一条可见纯色描边；渐变描边无法用 CSS 边框表达，留给后续票。 */
function readStroke(node: SceneNode): SnapshotStroke | null {
  const strokes = (node as Partial<GeometryMixin>).strokes;
  if (!Array.isArray(strokes)) return null;
  const paint = strokes.find(entry => entry.visible !== false);
  if (!paint || paint.type !== 'SOLID') return null;
  const weight = strokeWeightOf(node);
  if (weight <= 0) return null;
  const geometry = node as Partial<GeometryMixin>;
  const align = geometry.strokeAlign;
  const dashPattern = Array.isArray(geometry.dashPattern) ? geometry.dashPattern.map(value => finite(value)) : [];
  return {
    paint: { type: 'SOLID', color: { r: paint.color.r, g: paint.color.g, b: paint.color.b }, opacity: paint.opacity ?? 1 },
    weight,
    align: align === 'OUTSIDE' || align === 'CENTER' ? align : 'INSIDE',
    dashPattern,
    cap: typeof geometry.strokeCap === 'string' ? geometry.strokeCap : 'BUTT',
    join: typeof geometry.strokeJoin === 'string' ? geometry.strokeJoin : 'MITER'
  };
}

/** 圆角：逐角半径优先，四角相同时再给一个简写值。 */
function readCorners(node: SceneNode): { cornerRadius?: number; cornerRadii?: [number, number, number, number] } {
  const candidate = node as Partial<RectangleCornerMixin & CornerMixin>;
  const radii = [candidate.topLeftRadius, candidate.topRightRadius, candidate.bottomRightRadius, candidate.bottomLeftRadius];
  if (radii.every(value => typeof value === 'number' && Number.isFinite(value))) {
    const corners = radii.map(value => Math.max(0, finite(value))) as [number, number, number, number];
    const result: { cornerRadius?: number; cornerRadii?: [number, number, number, number] } = { cornerRadii: corners };
    if (corners.every(radius => Math.abs(radius - corners[0]) < 0.001)) result.cornerRadius = corners[0];
    return result;
  }
  if (typeof candidate.cornerRadius === 'number' && Number.isFinite(candidate.cornerRadius)) {
    return { cornerRadius: Math.max(0, candidate.cornerRadius) };
  }
  return {};
}

/**
 * 效果：投影、内阴影与普通模糊转快照；同时检查可见效果自身是否带非普通混合模式（#103）。
 * 噪点、纹理、玻璃与渐进模糊无法用 CSS 表达，本票不还原：#65 会让它们整块贴图。
 */
function readEffects(node: SceneNode): { effects: SnapshotEffect[]; compatIssues: SnapshotCompatIssue[] } {
  const effects = (node as Partial<BlendMixin>).effects;
  if (!Array.isArray(effects)) return { effects: [], compatIssues: [] };
  const result: SnapshotEffect[] = [];
  const compatIssues: SnapshotCompatIssue[] = [];
  for (const effect of effects) {
    if (effect.visible === false) continue;
    const effectBlend = (effect as { blendMode?: unknown }).blendMode;
    if (isAbnormalBlendMode(effectBlend) && typeof effectBlend === 'string') {
      compatIssues.push({
        reason: `效果「${effect.type}」的混合模式「${effectBlend}」无法用 CSS 单独还原，已按普通混合渲染`,
        feature: 'blend'
      });
    }
    if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
      result.push({
        type: effect.type,
        color: readRgba(effect.color),
        offsetX: finite(effect.offset?.x),
        offsetY: finite(effect.offset?.y),
        radius: finite(effect.radius),
        spread: finite(effect.spread ?? 0)
      });
      continue;
    }
    if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') {
      if (effect.blurType === 'PROGRESSIVE') continue;
      result.push({ type: effect.type, radius: finite(effect.radius) });
    }
  }
  return { effects: result, compatIssues };
}

function kindOf(node: SceneNode, imageHash?: string): NodeKind {
  if (node.type === 'FRAME' || node.type === 'COMPONENT') return 'FRAME';
  if (node.type === 'GROUP') return 'GROUP';
  if (node.type === 'TEXT') return 'TEXT';
  if (imageHash) return 'IMAGE';
  return 'VECTOR';
}

/** 混合样式时取第一段的排版值；getStyledTextSegments 只在确实出现 mixed 时调用。 */
type StyledSegment = {
  fontName?: FontName;
  fontSize?: number;
  lineHeight?: LineHeight;
  letterSpacing?: LetterSpacing;
  textCase?: TextCase;
};

function firstStyledSegment(text: TextNode): StyledSegment | null {
  try {
    const segments = text.getStyledTextSegments([
      'fontName',
      'fontSize',
      'lineHeight',
      'letterSpacing',
      'textCase'
    ]) as unknown as StyledSegment[];
    return segments[0] ?? null;
  } catch {
    return null;
  }
}

/** 文本颜色取第一个可见纯色填充；文本节点的 fills 是字色，不是盒背景。 */
function readTextColor(text: TextNode): SnapshotRGBA | null {
  const paints = (text as Partial<GeometryMixin>).fills;
  if (!Array.isArray(paints)) return null;
  for (const paint of paints) {
    if (paint.visible === false || paint.type !== 'SOLID') continue;
    const color = readRgba(paint.color);
    return { ...color, a: color.a * (paint.opacity ?? 1) };
  }
  return null;
}

/**
 * 文本节点快照（#64）：原文、字体、字号、行高、字距、对齐、字色与大小写。
 * 字体属性可能是 figma.mixed（同一文本里多种样式），此时取第一段的样式，原文保持不变。
 */
function readText(node: SceneNode): SnapshotText | null {
  if (node.type !== 'TEXT') return null;
  const text = node;
  const mixed = figma.mixed;
  const needsSegment =
    text.fontName === mixed ||
    text.fontSize === mixed ||
    text.lineHeight === mixed ||
    text.letterSpacing === mixed ||
    text.textCase === mixed;
  const segment = needsSegment ? firstStyledSegment(text) : null;

  // Figma 的混合样式用 unique symbol 表达，TS 不会跨属性比较自动收窄，这里显式断言。
  const fontName = (text.fontName === mixed ? segment?.fontName : text.fontName) as FontName | undefined;
  const fontStyle = fontName?.style ?? '';
  const fontSizeRaw = (text.fontSize === mixed ? segment?.fontSize : text.fontSize) as number | undefined;
  const lineHeightRaw = (text.lineHeight === mixed ? segment?.lineHeight : text.lineHeight) as LineHeight | undefined;
  const letterSpacingRaw = (text.letterSpacing === mixed ? segment?.letterSpacing : text.letterSpacing) as
    | LetterSpacing
    | undefined;
  const textCaseRaw = (text.textCase === mixed ? segment?.textCase : text.textCase) as TextCase | undefined;

  const snapshot: SnapshotText = {
    characters: typeof text.characters === 'string' ? text.characters : '',
    fontFamily: fontName?.family ?? '',
    fontStyle,
    fontWeight: styleWeight(fontStyle),
    fontSize: typeof fontSizeRaw === 'number' && Number.isFinite(fontSizeRaw) ? fontSizeRaw : 0
  };

  // 自动调整方式决定文本会不会换行：宽度随文字走（WIDTH_AND_HEIGHT）的节点在 Figma 里不折行。
  const autoResize = (text as Partial<TextNode>).textAutoResize;
  if (autoResize === 'NONE' || autoResize === 'WIDTH_AND_HEIGHT' || autoResize === 'HEIGHT' || autoResize === 'TRUNCATE') {
    snapshot.autoResize = autoResize;
  }

  if (lineHeightRaw) {
    snapshot.lineHeight =
      lineHeightRaw.unit === 'AUTO'
        ? { unit: 'AUTO' }
        : { unit: lineHeightRaw.unit, value: finite(lineHeightRaw.value) };
  }
  if (letterSpacingRaw && (letterSpacingRaw.unit === 'PIXELS' || letterSpacingRaw.unit === 'PERCENT')) {
    snapshot.letterSpacing = { unit: letterSpacingRaw.unit, value: finite(letterSpacingRaw.value) };
  }
  if (text.textAlignHorizontal === 'LEFT' || text.textAlignHorizontal === 'CENTER' || text.textAlignHorizontal === 'RIGHT' || text.textAlignHorizontal === 'JUSTIFIED') {
    snapshot.align = text.textAlignHorizontal;
  }
  if (text.textAlignVertical === 'TOP' || text.textAlignVertical === 'CENTER' || text.textAlignVertical === 'BOTTOM') {
    snapshot.verticalAlign = text.textAlignVertical;
  }
  if (textCaseRaw === 'ORIGINAL' || textCaseRaw === 'UPPER' || textCaseRaw === 'LOWER' || textCaseRaw === 'TITLE') {
    snapshot.textCase = textCaseRaw;
  }
  const color = readTextColor(text);
  if (color) snapshot.color = color;
  return snapshot;
}

const NINE_SLICE_SLICE_NAME = /^切片 ([1-3])-([1-3])$/;

/** Power-Slice 可能保留九片，也可能在单轴拉伸时只生成中间行／列的三片。 */
function markNineSliceChildren(snapshot: NodeSnapshot): void {
  const slices = snapshot.children.filter(child =>
    NINE_SLICE_SLICE_NAME.test(child.name) && child.imageHash && child.imageScaleMode === 'CROP'
  );
  if (slices.length !== 3 && slices.length !== 9) return;
  if (!slices.every(child => child.imageHash === slices[0].imageHash)) return;
  const positions = new Set(slices.map(child => child.name.replace('切片 ', '')));
  const fullGrid = positions.size === 9;
  const middleRow = ['2-1', '2-2', '2-3'].every(position => positions.has(position));
  const middleColumn = ['1-2', '2-2', '3-2'].every(position => positions.has(position));
  if (!fullGrid && !middleRow && !middleColumn) return;
  for (const slice of slices) slice.nineSlice = true;
}

const CONSTRAINT_VALUES = new Set(['MIN', 'CENTER', 'MAX', 'STRETCH', 'SCALE']);

/** 图层在父 Frame 里的对齐方式；读不到就当 MIN（Figma 的默认值）。 */
function readConstraint(value: unknown): 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE' | undefined {
  return typeof value === 'string' && CONSTRAINT_VALUES.has(value)
    ? (value as 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'SCALE')
    : undefined;
}

/** 把 Figma 的 constraints 写进快照：切画布比例时按它重排子层。 */
function applyConstraints(node: SceneNode, snapshot: NodeSnapshot): void {
  const constraints = (node as Partial<{ constraints: { horizontal?: unknown; vertical?: unknown } }>).constraints;
  if (!constraints) return;
  const horizontal = readConstraint(constraints.horizontal);
  const vertical = readConstraint(constraints.vertical);
  if (horizontal) snapshot.constraintH = horizontal;
  if (vertical) snapshot.constraintV = vertical;
}

/**
 * Figma GROUP 的直接子层 x/y 与 relativeTransform 平移量是相对 GROUP 的父坐标系，
 * 而不是相对 GROUP 自身。快照时对 GROUP 的直接子层减去 group.x/y，DOM 嵌套才不会双重偏移。
 */
type CoordOffset = { x: number; y: number };
const ZERO_OFFSET: CoordOffset = { x: 0, y: 0 };

/**
 * 图层的相对变换矩阵（#67 反馈）：Figma 把旋转、翻转与位移都放在 `relativeTransform` 里，
 * 只读 `rotation` 会丢掉水平／垂直翻转——被翻转过的实例 `rotation` 可能仍是 0，
 * 导出稿里方向就和设计稿对不上。返回 CSS `matrix(a, b, c, d, e, f)` 的顺序。
 */
function readCssTransform(node: SceneNode, offset: CoordOffset = ZERO_OFFSET): CssMatrix | undefined {
  const transform = (node as Partial<LayoutMixin>).relativeTransform as unknown;
  if (!Array.isArray(transform) || transform.length !== 2) return undefined;
  const [row0, row1] = transform as [[number, number, number], [number, number, number]];
  const [t00, t01, tx] = row0;
  const [t10, t11, ty] = row1;
  if (![t00, t01, tx, t10, t11, ty].every(value => typeof value === 'number' && Number.isFinite(value))) {
    return undefined;
  }
  const normalizedX = finite(node.x) - offset.x;
  const normalizedY = finite(node.y) - offset.y;
  const normalizedTx = tx - offset.x;
  const normalizedTy = ty - offset.y;
  // 恒等变换（位移等于 x／y）不需要矩阵，普通图层继续按 left／top 布局。
  const isIdentity =
    Math.abs(t00 - 1) < 1e-6 &&
    Math.abs(t01) < 1e-6 &&
    Math.abs(t10) < 1e-6 &&
    Math.abs(t11 - 1) < 1e-6 &&
    Math.abs(normalizedTx - normalizedX) < 0.01 &&
    Math.abs(normalizedTy - normalizedY) < 0.01;
  if (isIdentity) return undefined;
  return [t00, t10, t01, t11, normalizedTx, normalizedTy];
}

type RectBox = { x: number; y: number; width: number; height: number };

function readRect(raw: unknown): RectBox | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<RectBox>;
  if (
    typeof r.x !== 'number' || !Number.isFinite(r.x) ||
    typeof r.y !== 'number' || !Number.isFinite(r.y) ||
    typeof r.width !== 'number' || !Number.isFinite(r.width) || r.width <= 0 ||
    typeof r.height !== 'number' || !Number.isFinite(r.height) || r.height <= 0
  ) {
    return null;
  }
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

/**
 * 计算整块贴图在父坐标系中的实际渲染框：
 * `exportAsync({ contentsOnly: true, useAbsoluteBounds: false })` 会按 `absoluteRenderBounds`
 * 导出未裁剪的溢出子层（如超出容器顶边的宝箱盖、角色耳朵）和界外投影；未旋转节点同步把
 * 快照的 x/y/w/h 对齐到 `absoluteRenderBounds`，既不裁切溢出内容也不产生缩放偏移。
 */
function flatRenderFrame(
  node: SceneNode,
  offset: CoordOffset,
  hasTransform: boolean
): { x: number; y: number; w: number; h: number; expanded: boolean } {
  const baseX = finite(node.x) - offset.x;
  const baseY = finite(node.y) - offset.y;
  const baseW = finite(node.width);
  const baseH = finite(node.height);
  if (hasTransform) return { x: baseX, y: baseY, w: baseW, h: baseH, expanded: false };
  const box = readRect((node as Partial<{ absoluteBoundingBox: unknown }>).absoluteBoundingBox);
  const render = readRect((node as Partial<{ absoluteRenderBounds: unknown }>).absoluteRenderBounds);
  if (!box || !render) return { x: baseX, y: baseY, w: baseW, h: baseH, expanded: false };
  const dx = render.x - box.x;
  const dy = render.y - box.y;
  const expanded =
    Math.abs(dx) > 0.01 ||
    Math.abs(dy) > 0.01 ||
    Math.abs(render.width - baseW) > 0.01 ||
    Math.abs(render.height - baseH) > 0.01;
  return {
    x: baseX + dx,
    y: baseY + dy,
    w: render.width,
    h: render.height,
    expanded
  };
}

/**
 * 整块贴图节点的快照（#65）：子树收成一个 FLAT 节点，位图走 `flat:<id>` 的素材 hash。
 * 不保留填充与效果——它们已经烘进位图；未外扩时仍保留圆角、旋转与裁剪，外扩到
 * `absoluteRenderBounds` 时不再用原框圆角或裁剪切掉溢出部分。
 */
function flatSnapshot(node: SceneNode, reason: string, offset: CoordOffset = ZERO_OFFSET): NodeSnapshot {
  const rotation = finite((node as Partial<LayoutMixin>).rotation);
  const hasRotation = Math.abs(rotation) > 0.001;
  const matrix = readCssTransform(node, offset);
  const frame = flatRenderFrame(node, offset, hasRotation || Boolean(matrix));
  const snapshot: NodeSnapshot = {
    id: node.id,
    name: node.name,
    kind: 'FLAT',
    x: frame.x,
    y: frame.y,
    w: frame.w,
    h: frame.h,
    visible: node.visible !== false,
    fill: null,
    fills: [],
    isFlat: true,
    flatReason: reason,
    imageHash: `${FLAT_HASH_PREFIX}${node.id}`,
    imageScaleMode: 'FILL',
    children: []
  };
  if (hasRotation) snapshot.rotation = rotation;
  applyConstraints(node, snapshot);
  markNineSliceChildren(snapshot);
  if (matrix) snapshot.transform = matrix;
  if (!frame.expanded) {
    if ((node as Partial<BaseFrameMixin>).clipsContent === true) snapshot.clipsContent = true;
    const corners = readCorners(node);
    if (corners.cornerRadii) snapshot.cornerRadii = corners.cornerRadii;
    if (corners.cornerRadius !== undefined) snapshot.cornerRadius = corners.cornerRadius;
  }
  return snapshot;
}

/** 把一个图层拍成快照；坐标相对父图层，几何写死 px。命中整块贴图时只拍一层。 */
function snapshotNode(
  node: SceneNode,
  flatReasons: Map<string, string>,
  offset: CoordOffset = ZERO_OFFSET
): NodeSnapshot {
  const flatReason = flatReasons.get(node.id);
  if (flatReason !== undefined) return flatSnapshot(node, flatReason, offset);

  const { fills, fill, imageHash, imageScaleMode, imageTransform, imageScalingFactor, imageRotation, fillDegraded } =
    readFills(node);
  const childOffset: CoordOffset = node.type === 'GROUP' ? { x: finite(node.x), y: finite(node.y) } : ZERO_OFFSET;
  const snapshot: NodeSnapshot = {
    id: node.id,
    name: node.name,
    kind: kindOf(node, imageHash),
    x: finite(node.x) - offset.x,
    y: finite(node.y) - offset.y,
    w: finite(node.width),
    h: finite(node.height),
    visible: node.visible !== false,
    fill,
    fills,
    children: childrenOf(node).map(child => snapshotNode(child, flatReasons, childOffset))
  };
  if (imageHash) snapshot.imageHash = imageHash;
  if (imageScaleMode) snapshot.imageScaleMode = imageScaleMode;
  if (imageTransform) snapshot.imageTransform = imageTransform;
  if (imageScalingFactor !== undefined) snapshot.imageScalingFactor = imageScalingFactor;
  if (imageRotation !== undefined) snapshot.imageRotation = imageRotation;
  if (fillDegraded) snapshot.fillDegraded = fillDegraded;

  const compatIssues: SnapshotCompatIssue[] = [];
  const mask = inspectMask(node);
  if (mask) {
    snapshot.isMask = true;
    snapshot.maskType = mask.maskType;
    if (mask.maskShape) snapshot.maskShape = mask.maskShape;
    if (!mask.supported && mask.compatReason) {
      compatIssues.push({ reason: mask.compatReason, feature: 'mask' });
    }
  } else if (
    !imageHash &&
    snapshot.children.length === 0 &&
    (node.type === 'VECTOR' || node.type === 'STAR' || node.type === 'POLYGON' || node.type === 'LINE')
  ) {
    const paths = readVectorPaths(node);
    if (paths.length > 0) snapshot.vectorPaths = paths;
  }

  const text = readText(node);
  if (text) snapshot.text = text;

  const opacity = (node as Partial<BlendMixin>).opacity;
  if (typeof opacity === 'number' && Number.isFinite(opacity) && opacity < 1) {
    snapshot.opacity = Math.max(0, opacity);
  }

  const rotation = finite((node as Partial<LayoutMixin>).rotation);
  if (Math.abs(rotation) > 0.001) snapshot.rotation = rotation;
  const matrix = readCssTransform(node, offset);
  applyConstraints(node, snapshot);
  markNineSliceChildren(snapshot);
  if (matrix) snapshot.transform = matrix;
  if ((node as Partial<BaseFrameMixin>).clipsContent === true) snapshot.clipsContent = true;

  const corners = readCorners(node);
  if (corners.cornerRadii) snapshot.cornerRadii = corners.cornerRadii;
  if (corners.cornerRadius !== undefined) snapshot.cornerRadius = corners.cornerRadius;

  const blendMode = (node as Partial<BlendMixin>).blendMode;
  if (
    typeof blendMode === 'string' &&
    (isAbnormalBlendMode(blendMode) || (blendMode === 'NORMAL' && snapshot.children.length > 0))
  ) {
    snapshot.blendMode = blendMode;
  }

  const stroke = readStroke(node);
  if (stroke) snapshot.stroke = stroke;

  const { effects, compatIssues: effectCompatIssues } = readEffects(node);
  if (effects.length > 0) snapshot.effects = effects;
  compatIssues.push(...effectCompatIssues);
  if (compatIssues.length > 0) snapshot.compatIssues = compatIssues;

  const modelRef = readModelRef(node);
  if (modelRef) snapshot.model = modelRef;

  return snapshot;
}

/**
 * 多选 Frame 按画布坐标从左到右、从上到下排序：
 * 先按 y 升序分桶成行（y 落在当前行高度一半容差内归为同一行），行内再按 x 升序，保证严格传递性。
 */
function sortFramesByCanvas(nodes: readonly SceneNode[]): SceneNode[] {
  if (nodes.length <= 1) return [...nodes];
  const byY = [...nodes].sort((a, b) => {
    const dy = finite(a.y) - finite(b.y);
    if (Math.abs(dy) > 0.01) return dy;
    const dx = finite(a.x) - finite(b.x);
    if (Math.abs(dx) > 0.01) return dx;
    return a.id.localeCompare(b.id);
  });
  const rows: { anchorY: number; minH: number; items: SceneNode[] }[] = [];
  for (const node of byY) {
    const y = finite(node.y);
    const h = Math.max(1, finite(node.height));
    const last = rows[rows.length - 1];
    if (last && y - last.anchorY <= Math.min(last.minH, h) * 0.5) {
      last.items.push(node);
      if (h < last.minH) last.minH = h;
    } else {
      rows.push({ anchorY: y, minH: h, items: [node] });
    }
  }
  const result: SceneNode[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => {
      const dx = finite(a.x) - finite(b.x);
      if (Math.abs(dx) > 0.01) return dx;
      const dy = finite(a.y) - finite(b.y);
      if (Math.abs(dy) > 0.01) return dy;
      return a.id.localeCompare(b.id);
    });
    result.push(...row.items);
  }
  return result;
}

function inspectSelection(): SelectionState {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    return { state: 'invalid', reason: 'empty', message: `${INVALID_SELECTION}。当前没有选中任何对象。` };
  }
  if (selection.length === 1) {
    const node = selection[0];
    if (node.type === 'GROUP') {
      return {
        state: 'invalid', reason: 'group',
        message: `${INVALID_SELECTION}。当前选中的是组「${node.name}」，请在组内选中 Frame 再导出。`
      };
    }
    if (node.type !== 'FRAME') {
      return {
        state: 'invalid', reason: 'not-frame',
        message: `${INVALID_SELECTION}。当前选中的是「${node.name}」，它不是 Frame。`
      };
    }
    const frame: SelectionFrameInfo = { id: node.id, name: node.name, width: finite(node.width), height: finite(node.height) };
    return { state: 'ready', frame, frames: [frame] };
  }
  const nonFrames = selection.filter(node => node.type !== 'FRAME');
  if (nonFrames.length > 0) {
    const previewNames = nonFrames.slice(0, 3).map(node => `「${node.name}」`).join('、');
    const suffix = nonFrames.length > 3 ? ` 等 ${nonFrames.length} 个对象` : '';
    return {
      state: 'invalid',
      reason: 'mixed',
      message: `${INVALID_SELECTION}。当前选区混入了非 Frame 对象：${previewNames}${suffix}，请取消它们后再导出。`
    };
  }
  const sorted = sortFramesByCanvas(selection);
  const frames: SelectionFrameInfo[] = sorted.map(node => ({
    id: node.id,
    name: node.name,
    width: finite(node.width),
    height: finite(node.height)
  }));
  return { state: 'ready', frame: frames[0], frames };
}

const SELECTION_POLL_MS = 250;
let lastSelectionSignature: string | null = null;

function selectionSignature(): string | null {
  try {
    const page = figma.currentPage;
    if (!page) return null;
    const items = page.selection.map(
      node => `${node.id}:${node.type}:${node.name}:${Math.round(finite(node.width))}x${Math.round(finite(node.height))}`
    );
    return `${page.id}|${items.join(',')}`;
  } catch {
    return null;
  }
}

function postSelection(force = false): void {
  const signature = selectionSignature();
  if (!force && signature !== null && signature === lastSelectionSignature) return;
  lastSelectionSignature = signature;
  figma.ui.postMessage({ type: 'selection', ...inspectSelection() });
}

function exportMeta(): ExportMeta {
  return {
    sourceName: figma.root.name || '未命名文件',
    pageName: figma.currentPage.name,
    exportedAt: new Date().toISOString(),
    promptVersion: PROMPT_VERSION
  };
}

/**
 * 主线程取素材字节：图片按 hash 去重、分批发给 UI；整块贴图的位图在这里用
 * `exportAsync` 现场导出（#65）。单张失败只记缺项，不中断整次导出。
 */
async function postImageAssets(roots: NodeSnapshot[], flatTasks: Map<string, FlatAssetTask>): Promise<void> {
  const missing: MissingAssetMessage[] = [];
  let batch: AssetMessageItem[] = [];
  let batchBytes = 0;
  const flush = (): void => {
    if (batch.length === 0) return;
    figma.ui.postMessage({ type: 'assets', items: batch });
    batch = [];
    batchBytes = 0;
  };
  const enqueue = (item: AssetMessageItem): void => {
    batch.push(item);
    batchBytes += item.bytes.byteLength;
    if (batchBytes >= ASSET_BATCH_BYTES || batch.length >= ASSET_BATCH_ITEMS) flush();
  };

  const combinedRoot: NodeSnapshot = {
    id: '__roots__',
    name: '',
    kind: 'GROUP',
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    visible: true,
    fill: null,
    children: roots
  };
  for (const usage of collectImageUsages(combinedRoot)) {
    const flat = flatTasks.get(usage.hash);
    if (flat) {
      try {
        // contentsOnly: true 只导出该节点自身子树，不把画布背后无关图层烤进位图；
        // useAbsoluteBounds: false 按真实渲染包围盒导出，保留未裁剪的溢出子层（如宝箱盖、角色耳朵）与界外阴影，
        // 快照几何已通过 flatRenderFrame 与 absoluteRenderBounds 对齐，不会缩放偏移。
        const useAbsoluteBounds = Math.abs(finite((flat.node as Partial<LayoutMixin>).rotation)) > 0.001;
        const renderBox = !useAbsoluteBounds
          ? readRect((flat.node as Partial<{ absoluteRenderBounds: unknown }>).absoluteRenderBounds)
          : null;
        const baseW = renderBox ? renderBox.width : finite(flat.node.width);
        const baseH = renderBox ? renderBox.height : finite(flat.node.height);
        const maxDim = Math.max(baseW, baseH);
        const exportScale =
          maxDim > FLAT_MAX_DIMENSION / FLAT_EXPORT_SCALE
            ? Math.max(1, Math.floor((FLAT_MAX_DIMENSION / maxDim) * 100) / 100)
            : FLAT_EXPORT_SCALE;
        const bytes = await flat.node.exportAsync({
          format: 'PNG',
          constraint: { type: 'SCALE', value: exportScale },
          contentsOnly: true,
          useAbsoluteBounds
        });
        if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength === 0) {
          missing.push({ hash: usage.hash, name: usage.name, reason: '整块贴图导出结果为空', kind: 'node' });
          continue;
        }
        const assetItem: AssetMessageItem = {
          hash: usage.hash,
          name: usage.name,
          width: Math.round(baseW * exportScale),
          height: Math.round(baseH * exportScale),
          bytes,
          flat: true
        };
        if (flat.background) assetItem.background = flat.background;
        enqueue(assetItem);
      } catch (error) {
        missing.push({
          hash: usage.hash,
          name: usage.name,
          reason: `整块贴图导出失败：${errorMessage(error)}`,
          kind: 'node'
        });
      }
      continue;
    }

    try {
      const image = figma.getImageByHash(usage.hash);
      if (!image) {
        missing.push({ hash: usage.hash, name: usage.name, reason: 'Figma 里找不到这张图片', kind: 'asset' });
        continue;
      }
      const bytes = await image.getBytesAsync();
      // 消息里只允许 Uint8Array／纯对象；字节为空按缺项处理，避免产出空 data URI。
      if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength === 0) {
        missing.push({ hash: usage.hash, name: usage.name, reason: '图片字节为空', kind: 'asset' });
        continue;
      }
      let width = 0;
      let height = 0;
      try {
        const size = await image.getSizeAsync();
        width = finite(size?.width);
        height = finite(size?.height);
      } catch {
        // 读不到像素尺寸时交给 UI 解码测量，不影响内嵌。
      }
      enqueue({ hash: usage.hash, name: usage.name, width, height, bytes });
    } catch (error) {
      const reason = errorMessage(error);
      missing.push({ hash: usage.hash, name: usage.name, reason: `取图片字节失败：${reason}`, kind: 'asset' });
    }
  }
  flush();
  // 无论有没有素材都发结束标记：UI 靠它决定何时拼 HTML。
  figma.ui.postMessage({ type: 'assets-done', missing });
}

/**
 * 主线程只读提取 Pigma 3D 模型分块（#106），发给 UI 线程解包校验。
 * 单个模型设置损坏或分块计数无效时只记入失败清单，不抛出、不阻断其他图层。
 */
function postModels(root: SceneNode, flatReasons: Map<string, string>): void {
  const failures: ModelIssue[] = [];
  const walk = (node: SceneNode): void => {
    if (flatReasons.has(node.id)) return;
    const rawSettings = readSharedData(node, PIGMA_NAMESPACE, PIGMA_KEY_SETTINGS).trim();
    if (rawSettings) {
      let settings: unknown;
      try {
        settings = JSON.parse(rawSettings);
      } catch (error) {
        failures.push({
          nodeId: node.id,
          name: node.name,
          category: 'parse',
          reason: `模型设置（ligma/3d）JSON 无法解析：${errorMessage(error)}`
        });
        settings = null;
      }
      if (settings !== null) {
        const rawCount = readSharedData(node, PIGMA_NAMESPACE, PIGMA_KEY_MODEL_COUNT).trim();
        const chunkCount = Number(rawCount);
        if (!rawCount || !Number.isInteger(chunkCount) || chunkCount <= 0 || chunkCount > MAX_MODEL_CHUNKS) {
          failures.push({
            nodeId: node.id,
            name: node.name,
            category: 'missing',
            reason: `模型分块数量（ligma/3d-model）缺失或无效${rawCount ? `：${rawCount}` : ''}`
          });
        } else {
          const chunks: string[] = [];
          for (let i = 0; i < chunkCount; i += 1) {
            chunks.push(readSharedData(node, PIGMA_NAMESPACE, `${PIGMA_KEY_MODEL_PREFIX}${i}`));
          }
          const model: ModelSource = {
            nodeId: node.id,
            name: node.name,
            settings,
            chunks,
            chunkCount
          };
          figma.ui.postMessage({ type: 'model', model });
        }
      }
    }
    for (const child of childrenOf(node)) walk(child);
  };
  walk(root);
  if (failures.length > 0) {
    figma.ui.postMessage({ type: 'model-failures', failures });
  }
}

/** 关联主组件／变体打包上限：防止把超大公共组件库整包拖进单文件 HTML。 */
const MAX_BUNDLED_COMPONENTS = 80;
const MAX_VARIANTS_PER_SET = 32;

async function resolveMainComponent(node: SceneNode): Promise<ComponentNode | null> {
  if (node.type !== 'INSTANCE') return null;
  try {
    const candidate = node as Partial<{
      getMainComponentAsync?: () => Promise<ComponentNode | null>;
      mainComponent?: ComponentNode | null;
    }>;
    if (typeof candidate.getMainComponentAsync === 'function') {
      return await candidate.getMainComponentAsync();
    }
    return candidate.mainComponent ?? null;
  } catch {
    return null;
  }
}

function collectInstances(root: SceneNode, out: SceneNode[]): void {
  if (root.type === 'INSTANCE') out.push(root);
  for (const child of childrenOf(root)) collectInstances(child, out);
}

/**
 * 收集选区帧内组件实例关联的主组件与同族变体（只读）：
 * 1. 若主组件属于 COMPONENT_SET，打包该变体集下的全部兄弟变体（如品质 S/A/B/C、宝箱各状态）；
 * 2. 若主组件为独立 COMPONENT 且带 `/` 分组前缀，打包同父容器下同前缀兄弟组件；否则打包主组件自身；
 * 3. 对新发现变体做 1 跳嵌套实例扫描，按组件 ID 去重并受上限保护，不因远程库不可读而中断导出。
 */
async function collectRelatedComponents(
  roots: SceneNode[],
  flatTasks: Map<string, FlatAssetTask>
): Promise<{ components: ComponentBundleEntry[]; skipped: string[] }> {
  type PlannedComponent = {
    setName: string;
    setId: string;
    variantName: string;
    node: ComponentNode;
    source: ComponentBundleSource;
  };

  const planned: PlannedComponent[] = [];
  const seenComponentIds = new Set<string>();
  const seenSetIds = new Set<string>();
  const seenPrefixGroups = new Set<string>();
  const skipped: string[] = [];
  const skipOnce = (msg: string): void => {
    if (skipped.indexOf(msg) === -1) skipped.push(msg);
  };

  let limitHit = false;
  const enqueueComponent = (entry: PlannedComponent): boolean => {
    if (seenComponentIds.has(entry.node.id)) return false;
    if (planned.length >= MAX_BUNDLED_COMPONENTS) {
      if (!limitHit) {
        limitHit = true;
        skipOnce(`关联组件总数超过 ${MAX_BUNDLED_COMPONENTS} 上限，超出部分已省略`);
      }
      return false;
    }
    seenComponentIds.add(entry.node.id);
    planned.push(entry);
    return true;
  };

  const processInstances = async (instances: SceneNode[]): Promise<ComponentNode[]> => {
    const newlyAdded: ComponentNode[] = [];
    for (const inst of instances) {
      if (limitHit) break;
      const main = await resolveMainComponent(inst);
      if (!main) continue;
      const parent = main.parent as (BaseNode & Partial<ChildrenMixin> & { id?: string; name?: string }) | null;
      const isRemote = (main as Partial<{ remote?: boolean }>).remote === true;

      if (parent && parent.type === 'COMPONENT_SET') {
        const setId = parent.id || main.id;
        if (seenSetIds.has(setId)) continue;
        seenSetIds.add(setId);
        const setName = parent.name || main.name;
        const allVariants = childrenOf(parent as unknown as SceneNode).filter(
          (child): child is ComponentNode => child.type === 'COMPONENT'
        );
        let selected = allVariants;
        if (allVariants.length > MAX_VARIANTS_PER_SET) {
          selected = allVariants.slice(0, MAX_VARIANTS_PER_SET);
          if (!selected.some(v => v.id === main.id)) {
            selected = [main, ...selected.slice(0, MAX_VARIANTS_PER_SET - 1)];
          }
          skipOnce(`变体集「${setName}」共 ${allVariants.length} 个变体，已按上限打包前 ${MAX_VARIANTS_PER_SET} 个`);
        }
        for (const variant of selected) {
          if (
            enqueueComponent({
              setName,
              setId,
              variantName: variant.name,
              node: variant,
              source: 'set-variant'
            })
          ) {
            newlyAdded.push(variant);
          }
        }
        continue;
      }

      if (isRemote && !parent) {
        skipOnce(`远程组件「${main.name}」无法读取同族变体，已跳过`);
        continue;
      }

      const slashIdx = main.name.lastIndexOf('/');
      if (slashIdx > 0 && parent && parent.type !== 'DOCUMENT' && Array.isArray(parent.children)) {
        const prefix = main.name.slice(0, slashIdx + 1);
        const setName = main.name.slice(0, slashIdx);
        const groupKey = `${parent.id || ''}\u0000${prefix}`;
        if (seenPrefixGroups.has(groupKey)) continue;
        seenPrefixGroups.add(groupKey);
        const siblings = childrenOf(parent as unknown as SceneNode).filter(
          (child): child is ComponentNode => child.type === 'COMPONENT' && child.name.startsWith(prefix)
        );
        let selected = siblings.length > 0 ? siblings : [main];
        if (selected.length > MAX_VARIANTS_PER_SET) {
          selected = selected.slice(0, MAX_VARIANTS_PER_SET);
          if (!selected.some(v => v.id === main.id)) {
            selected = [main, ...selected.slice(0, MAX_VARIANTS_PER_SET - 1)];
          }
          skipOnce(`组件分组「${setName}」共 ${siblings.length} 个组件，已按上限打包前 ${MAX_VARIANTS_PER_SET} 个`);
        }
        for (const sibling of selected) {
          const variantName = sibling.name.startsWith(prefix) ? sibling.name.slice(prefix.length) || sibling.name : sibling.name;
          if (
            enqueueComponent({
              setName,
              setId: parent.id || '',
              variantName,
              node: sibling,
              source: sibling.id === main.id && selected.length === 1 ? 'main' : 'prefix-sibling'
            })
          ) {
            newlyAdded.push(sibling);
          }
        }
        continue;
      }

      if (
        enqueueComponent({
          setName: main.name,
          setId: '',
          variantName: main.name,
          node: main,
          source: 'main'
        })
      ) {
        newlyAdded.push(main);
      }
    }
    return newlyAdded;
  };

  const rootInstances: SceneNode[] = [];
  for (const root of roots) collectInstances(root, rootInstances);
  const firstHop = await processInstances(rootInstances);
  // 对首轮收集到的变体做 1 跳嵌套实例扫描，补齐未在首屏直接露面的子组件变体。
  if (!limitHit && firstHop.length > 0) {
    const nestedInstances: SceneNode[] = [];
    for (const comp of firstHop) {
      for (const child of childrenOf(comp)) collectInstances(child, nestedInstances);
    }
    if (nestedInstances.length > 0) await processInstances(nestedInstances);
  }

  const components: ComponentBundleEntry[] = [];
  for (const item of planned) {
    try {
      const nodesById = new Map<string, SceneNode>();
      const facts = collectFlatFacts(item.node, nodesById);
      const plan = planFlatten(facts);
      const flatReasons = new Map<string, string>();
      for (const target of plan.targets) {
        const targetNode = nodesById.get(target.id);
        if (!targetNode) {
          flatReasons.set(target.id, target.reason);
          continue;
        }
        const hash = `${FLAT_HASH_PREFIX}${target.id}`;
        const background = flatBackground(targetNode);
        const task: FlatAssetTask = { hash, node: targetNode };
        if (background.color) task.background = background.color;
        if (!flatTasks.has(hash)) flatTasks.set(hash, task);
        flatReasons.set(
          target.id,
          background.approximate && background.color
            ? `${target.reason}；背景为近似色（图层自身不是不透明纯色，用 ${background.color} 铺底）`
            : target.reason
        );
      }
      const snap = snapshotNode(item.node, flatReasons);
      // 归一化组件根坐标到 0,0，便于 AI 克隆后直接定位。
      snap.x = 0;
      snap.y = 0;
      delete snap.transform;
      components.push({
        setName: item.setName,
        ...(item.setId ? { setId: item.setId } : {}),
        variantName: item.variantName,
        nodeId: item.node.id,
        source: item.source,
        snapshot: snap
      });
    } catch (error) {
      skipOnce(`关联组件「${item.setName}/${item.variantName}」读取失败：${errorMessage(error)}`);
    }
  }
  return { components, skipped };
}

async function exportSelection(includeComponents = true): Promise<void> {
  const preview = inspectSelection();
  if (preview.state !== 'ready') {
    figma.ui.postMessage({ type: 'export-failed', message: preview.message });
    return;
  }
  try {
    // dynamic-page 下先确保当前页已加载，再读 Frame 子树。
    await figma.currentPage.loadAsync();
  } catch {
    figma.ui.postMessage({ type: 'export-failed', message: '当前页面还没加载完成，请等画布显示后重试。' });
    return;
  }
  const selection = figma.currentPage.selection;
  const sortedNodes = selection.length > 0 && selection.every(item => item.type === 'FRAME')
    ? sortFramesByCanvas(selection)
    : null;
  const selectionMatches =
    sortedNodes !== null &&
    sortedNodes.length === preview.frames.length &&
    sortedNodes.every((item, idx) => item.id === preview.frames[idx].id);
  if (!sortedNodes || !selectionMatches) {
    figma.ui.postMessage({
      type: 'export-failed',
      message: `${INVALID_SELECTION}。选区在导出前发生了变化，请重新选择后再导出。`
    });
    return;
  }
  const snapshots: NodeSnapshot[] = [];
  const flatTasks = new Map<string, FlatAssetTask>();
  const screenFlatReasons: Map<string, string>[] = [];
  let bundledComponents: ComponentBundleEntry[] = [];
  let componentSkipped: string[] = [];
  try {
    for (const node of sortedNodes) {
      // 先抽判定事实、跑纯函数规则，再拍快照：命中的子树收成 FLAT 节点，不再递归子层。
      const nodesById = new Map<string, SceneNode>();
      const facts = collectFlatFacts(node, nodesById);
      const plan = planFlatten(facts);
      const flatReasons = new Map<string, string>();
      for (const target of plan.targets) {
        const targetNode = nodesById.get(target.id);
        if (!targetNode) {
          flatReasons.set(target.id, target.reason);
          continue;
        }
        const hash = `${FLAT_HASH_PREFIX}${target.id}`;
        // 合成底色从 boundary 自身填充推导；无可见填充的透明子树保留透明通道，不铺不透明底。
        const background = flatBackground(targetNode);
        const task: FlatAssetTask = { hash, node: targetNode };
        if (background.color) task.background = background.color;
        flatTasks.set(hash, task);
        flatReasons.set(
          target.id,
          background.approximate && background.color
            ? `${target.reason}；背景为近似色（图层自身不是不透明纯色，用 ${background.color} 铺底）`
            : target.reason
        );
      }
      snapshots.push(snapshotNode(node, flatReasons));
      screenFlatReasons.push(flatReasons);
    }
    if (includeComponents) {
      const collected = await collectRelatedComponents(sortedNodes, flatTasks);
      bundledComponents = collected.components;
      componentSkipped = collected.skipped;
    }
    figma.ui.postMessage({
      type: 'snapshot',
      root: snapshots[0],
      roots: snapshots,
      components: bundledComponents,
      componentSkipped,
      meta: exportMeta()
    });
    for (let i = 0; i < sortedNodes.length; i += 1) {
      postModels(sortedNodes[i], screenFlatReasons[i]);
    }
  } catch (error) {
    const reason = errorMessage(error);
    figma.ui.postMessage({ type: 'export-failed', message: `读取图层时出错：${reason}` });
    return;
  }
  // 快照之后单独发素材字节：UI 收到 assets-done 才开始拼 HTML；组件库快照一并去重取图。
  const assetRoots = bundledComponents.length > 0
    ? [...snapshots, ...bundledComponents.map(entry => entry.snapshot)]
    : snapshots;
  await postImageAssets(assetRoots, flatTasks);
}

figma.on('selectionchange', () => { postSelection(); });
figma.on('currentpagechange', () => { postSelection(); });
// Pigma 控制台宿主（window.figma）不派发 selectionchange，用轻量只读轮询兜底并按签名去重。
if (typeof setInterval === 'function') {
  const selectionPoll = setInterval(() => {
    const signature = selectionSignature();
    if (signature !== null && signature !== lastSelectionSignature) postSelection();
  }, SELECTION_POLL_MS);
  if (typeof clearInterval === 'function') {
    figma.on('close', () => { clearInterval(selectionPoll); });
  }
}
void postSelection(true);

figma.ui.onmessage = async (message: PluginMessage): Promise<void> => {
  if (!message) return;
  if (message.type === 'ui-ready') {
    postSelection(true);
    return;
  }
  if (message.type === 'export') {
    await exportSelection(message.includeComponents !== false);
  }
};
