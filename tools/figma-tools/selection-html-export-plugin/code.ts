import type {
  ExportMeta,
  NodeKind,
  NodeSnapshot,
  SnapshotEffect,
  SnapshotFill,
  SnapshotGradientFill,
  SnapshotRGBA,
  SnapshotStroke,
  SnapshotText,
  SnapshotTransform
} from './src/generator';
import { styleWeight } from './src/fonts';
import { PROMPT_VERSION } from './src/prompt';

/**
 * 选区导出 HTML（#60，父规格 #59）：主线程只读画布。
 *
 * 选区必须恰好是一个 Frame：空选、多选、Group 或普通图层都只回一句
 *「请只选一个 Frame」，不做包围盒合成、也不递归找 Frame。
 *
 * 合法选区时把 Frame 子树拍成可序列化快照交给 UI：几何（相对父图层的 x／y／w／h）、
 * 图层名、节点 ID、可见性、第一个可见纯色填充（图片填充只带 hash 与缩放模式）。
 * HTML 拼装、缩放脚本、提示词与元数据都在 UI 线程的纯函数生成器里完成
 *（`src/generator.ts`），主线程不碰 DOM，也不写任何 Figma 数据。
 *
 * 本票只还原几何、图层名与纯色填充；渐变、描边、圆角、阴影、旋转、裁剪与隐藏层的
 * 显示控制留给 #62，素材与字体留给 #64。导出不写 plugin data、不建对象、不改选区。
 */

type PluginMessage = { type?: string };

type SelectionState =
  | { state: 'ready'; frame: { id: string; name: string; width: number; height: number } }
  | { state: 'invalid'; reason: 'empty' | 'multiple' | 'group' | 'not-frame'; message: string };

type FillInfo = {
  fills: SnapshotFill[];
  fill: SnapshotFill | null;
  imageHash?: string;
  imageScaleMode?: string;
};

const INVALID_SELECTION = '请只选一个 Frame';

figma.showUI(__html__, { width: 360, height: 620, themeColors: true });

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function childrenOf(node: SceneNode): SceneNode[] {
  const children = (node as Partial<ChildrenMixin>).children;
  return Array.isArray(children) ? children : [];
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
 * 单个 Figma 填充转快照：
 * 纯色、线性渐变、径向渐变原样保留；角度／菱形渐变暂不支持，用首个色标兜底为纯色。
 */
function paintToFill(paint: Paint): SnapshotFill | null {
  if (paint.type === 'SOLID') {
    const { r, g, b } = paint.color;
    return { type: 'SOLID', color: { r, g, b }, opacity: paint.opacity ?? 1 };
  }
  if (paint.type === 'GRADIENT_LINEAR' || paint.type === 'GRADIENT_RADIAL') {
    if (paint.gradientStops.length === 0) return null;
    const gradient: SnapshotGradientFill = {
      type: paint.type,
      gradientTransform: readTransform(paint.gradientTransform),
      stops: paint.gradientStops.map(stop => ({ position: finite(stop.position), color: readRgba(stop.color) })),
      opacity: paint.opacity ?? 1
    };
    return gradient;
  }
  if (paint.type === 'GRADIENT_ANGULAR' || paint.type === 'GRADIENT_DIAMOND') {
    const stop = paint.gradientStops[0];
    if (!stop) return null;
    const color = readRgba(stop.color);
    return { type: 'SOLID', color, opacity: color.a * (paint.opacity ?? 1) };
  }
  return null;
}

/** 全部可见填充：图片只留 hash 与缩放模式（#63 处理），其余按 Figma 数组顺序保留。 */
function readFills(node: SceneNode): FillInfo {
  const paints = (node as Partial<GeometryMixin>).fills;
  if (!Array.isArray(paints)) return { fills: [], fill: null };
  const fills: SnapshotFill[] = [];
  let imageHash: string | undefined;
  let imageScaleMode: string | undefined;
  for (const paint of paints) {
    if (paint.visible === false) continue;
    if (paint.type === 'IMAGE') {
      if (!imageHash) {
        imageHash = paint.imageHash ?? undefined;
        imageScaleMode = paint.scaleMode;
      }
      continue;
    }
    const fill = paintToFill(paint);
    if (fill) fills.push(fill);
  }
  return { fills, fill: fills[0] ?? null, imageHash, imageScaleMode };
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
 * 效果：投影、内阴影与普通模糊转快照。
 * 噪点、纹理、玻璃、着色器与渐进模糊无法用 CSS 表达，本票不还原（#65 再处理整块贴图）。
 */
function readEffects(node: SceneNode): SnapshotEffect[] {
  const effects = (node as Partial<BlendMixin>).effects;
  if (!Array.isArray(effects)) return [];
  const result: SnapshotEffect[] = [];
  for (const effect of effects) {
    if (effect.visible === false) continue;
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
  return result;
}

function kindOf(node: SceneNode, imageHash?: string): NodeKind {
  if (node.type === 'FRAME') return 'FRAME';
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

/** 把一个图层拍成快照；坐标相对父图层，几何写死 px。 */
function snapshotNode(node: SceneNode): NodeSnapshot {
  const { fills, fill, imageHash, imageScaleMode } = readFills(node);
  const snapshot: NodeSnapshot = {
    id: node.id,
    name: node.name,
    kind: kindOf(node, imageHash),
    x: finite(node.x),
    y: finite(node.y),
    w: finite(node.width),
    h: finite(node.height),
    visible: node.visible !== false,
    fill,
    fills,
    children: childrenOf(node).map(child => snapshotNode(child))
  };
  if (imageHash) snapshot.imageHash = imageHash;
  if (imageScaleMode) snapshot.imageScaleMode = imageScaleMode;

  const text = readText(node);
  if (text) snapshot.text = text;

  const rotation = finite((node as Partial<LayoutMixin>).rotation);
  if (Math.abs(rotation) > 0.001) snapshot.rotation = rotation;
  if ((node as Partial<BaseFrameMixin>).clipsContent === true) snapshot.clipsContent = true;

  const corners = readCorners(node);
  if (corners.cornerRadii) snapshot.cornerRadii = corners.cornerRadii;
  if (corners.cornerRadius !== undefined) snapshot.cornerRadius = corners.cornerRadius;

  const stroke = readStroke(node);
  if (stroke) snapshot.stroke = stroke;

  const effects = readEffects(node);
  if (effects.length > 0) snapshot.effects = effects;

  return snapshot;
}

function inspectSelection(): SelectionState {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    return { state: 'invalid', reason: 'empty', message: `${INVALID_SELECTION}。当前没有选中任何对象。` };
  }
  if (selection.length > 1) {
    return {
      state: 'invalid', reason: 'multiple',
      message: `${INVALID_SELECTION}。当前选中了 ${selection.length} 个对象，请只保留一个 Frame。`
    };
  }
  const node = selection[0];
  if (node.type === 'GROUP') {
    return {
      state: 'invalid', reason: 'group',
      message: `${INVALID_SELECTION}。当前选中的是组「${node.name}」，请在组内选中一个 Frame 再导出。`
    };
  }
  if (node.type !== 'FRAME') {
    return {
      state: 'invalid', reason: 'not-frame',
      message: `${INVALID_SELECTION}。当前选中的是「${node.name}」，它不是 Frame。`
    };
  }
  return {
    state: 'ready',
    frame: { id: node.id, name: node.name, width: finite(node.width), height: finite(node.height) }
  };
}

function postSelection(): void {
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

async function exportSelection(): Promise<void> {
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
  const node = selection.length === 1 ? selection[0] : null;
  if (!node || node.type !== 'FRAME' || node.id !== preview.frame.id) {
    figma.ui.postMessage({
      type: 'export-failed',
      message: `${INVALID_SELECTION}。选区在导出前发生了变化，请重新选择一个 Frame。`
    });
    return;
  }
  try {
    figma.ui.postMessage({ type: 'snapshot', root: snapshotNode(node), meta: exportMeta() });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    figma.ui.postMessage({ type: 'export-failed', message: `读取图层时出错：${reason}` });
  }
}

figma.on('selectionchange', () => { postSelection(); });
void postSelection();

figma.ui.onmessage = async (message: PluginMessage): Promise<void> => {
  if (!message) return;
  if (message.type === 'ui-ready') {
    postSelection();
    return;
  }
  if (message.type === 'export') {
    await exportSelection();
  }
};
