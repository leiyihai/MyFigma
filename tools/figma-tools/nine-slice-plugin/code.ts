import { createNineSlicePlan } from '../packages/nine-slice/src/index';
import type { Margins, Size } from '../packages/nine-slice/src/index';
import { applyNineSliceComponent, createNineSliceComponent } from '../packages/nine-slice/src/figma';
import {
  NINE_SLICE_RECORD_KEY, createNineSliceRecord, nineSliceImageSize, parseNineSliceRecord,
  readImportMarker, readNineSliceRecord, scaleMargins, writeNineSliceRecord, serializeNineSliceRecord,
  validMargins, type NineSliceRecord
} from '../packages/nine-slice/src/record';

type Language = 'zh' | 'en' | 'ja' | 'ko' | 'ru' | 'de' | 'fr';
type Settings = {
  top: number; bottom: number; left: number; right: number; all: number;
  overlap: boolean; keepOriginal: boolean; batchMode: boolean;
  lang: Language | 'auto'; settingsVersion: number;
};
type CompactRequest = {
  type: 'generate-compact-image' | 'generate-compact-component';
  bytes?: Uint8Array | null;
  width?: number;
  height?: number;
  margins?: Margins;
  sourceId?: string;
  lang?: Language;
};
type BatchStart = {
  type: 'batch-start'; token: number; mode: 'compress' | 'splice' | 'original';
  output: 'image' | 'component'; margins: Margins; keepOriginal: boolean; overlap: boolean;
};
type BatchPixels = Omit<CompactRequest, 'type'> & {
  type: 'batch-pixels'; token: number; index: number;
  issue?: 'margins' | 'processing' | 'unreadable';
};
type SingleWrite = Settings & { type: 'generate' | 'update-component' | 'upgrade-component'; targetId: string };
type PluginMessage = BatchStart | BatchPixels | { type: 'batch-mode'; enabled: boolean } |
  (Settings & { type: 'save-only' }) | SingleWrite | CompactRequest |
  { type: 'ui-ready' } | { type: 'restore-project'; targetId: string } | { type: 'locate-main-component' };
type ImageNode = SceneNode & GeometryMixin;

type EditableSlice = {
  component: ComponentNode; margins: Margins; overlap: boolean; fill: ImagePaint;
  width: number; height: number; target: 'component' | 'instance';
  imageSize: Size; record?: NineSliceRecord; legacy: boolean;
};

const UPGRADE_REJECTIONS = ['auto-layout', 'image-child-not-filled', 'image-child-decorated',
  'multiple-children', 'extra-content', 'not-image', 'image-unreadable'] as const;
type UpgradeRejection = (typeof UPGRADE_REJECTIONS)[number];
// A plain single-image component keeps its image either on the root or on one
// direct child that fully covers the component.
type PlainImageInspection =
  | { ok: true; fill: ImagePaint }
  | { ok: false; reason: UpgradeRejection };
// Figma can report a hairline difference between a child and its canvas even
// when the designer placed the image at 0,0 with the same size.
const COVERAGE_TOLERANCE = 0.01;

/** A plain single-image main component that can be upgraded manually. */
type Upgradeable = {
  component: ComponentNode; fill: ImagePaint; imageSize: Size;
  margins: Margins; overlap: boolean; record?: NineSliceRecord; imported: boolean;
};

figma.showUI(__html__, { width: 360, height: 740, themeColors: true });
let currentLang: Language = 'en';
const defaults: Settings = {
  top: 0, bottom: 0, left: 0, right: 0, all: 0,
  overlap: false, keepOriginal: false, batchMode: false, lang: 'auto', settingsVersion: 2
};
const notifications = {
  zh: { no_img: '❌ 请在画布选中图片图层', success: '✅ 九宫格组件已生成' },
  en: { no_img: '❌ Please select at least one image layer', success: '✅ 9-Slice Component Generated' },
  ja: { no_img: '❌ 画像レイヤーを選択してください', success: '✅ コンポーネント作成完了' },
  ko: { no_img: '❌ 이미지 레이어를 선택하세요', success: '✅ 구성 요소 생성 완료' },
  ru: { no_img: '❌ Выберите слой с изображением', success: '✅ Компонент создан' },
  de: { no_img: '❌ Bildebene auswählen', success: '✅ Komponente erstellt' },
  fr: { no_img: '❌ Sélectionnez un calque image', success: '✅ Composant généré' }
};
function notify(key: 'no_img' | 'success') {
  figma.notify(notifications[currentLang][key]);
}
function notifyLocalized(zh: string, en: string, options?: NotificationOptions) {
  figma.notify(currentLang === 'zh' ? zh : en, options);
}
function sameMargins(left: Margins | undefined, right: Margins | undefined): boolean {
  if (!left || !right) return left === right;
  return left.left === right.left && left.top === right.top && left.right === right.right && left.bottom === right.bottom;
}
function isLanguage(value: string): value is Language {
  return Object.prototype.hasOwnProperty.call(notifications, value);
}
function isImageNode(node: SceneNode): node is ImageNode {
  return !!imageFill(node);
}
function visibleFills(node: SceneNode): readonly Paint[] {
  if (node.visible === false) return [];
  return 'fills' in node && Array.isArray(node.fills) ? node.fills.filter(fill => fill.visible !== false) : [];
}
function visibleImageFills(node: SceneNode): ImagePaint[] {
  return visibleFills(node).filter((fill): fill is ImagePaint => fill.type === 'IMAGE');
}
function usesAutoLayout(node: SceneNode): boolean {
  return 'layoutMode' in node && node.layoutMode !== 'NONE';
}
function hasVisibleStrokes(node: SceneNode): boolean {
  return node.visible !== false && 'strokes' in node && Array.isArray(node.strokes) &&
    node.strokes.some(stroke => stroke.visible !== false);
}
function hasVisibleEffects(node: SceneNode): boolean {
  return node.visible !== false && 'effects' in node && Array.isArray(node.effects) &&
    node.effects.some(effect => effect.visible !== false);
}
function hasRoundedCorners(node: SceneNode): boolean {
  const corner = node as SceneNode & {
    cornerRadius?: number | symbol; topLeftRadius?: number; topRightRadius?: number;
    bottomLeftRadius?: number; bottomRightRadius?: number;
  };
  return (typeof corner.cornerRadius === 'number' && corner.cornerRadius > 0) ||
    [corner.topLeftRadius, corner.topRightRadius, corner.bottomLeftRadius, corner.bottomRightRadius]
      .some(radius => typeof radius === 'number' && radius > 0);
}
function hasVisibleContent(node: SceneNode): boolean {
  return visibleFills(node).length > 0 || hasVisibleStrokes(node) || hasVisibleEffects(node);
}
function childCount(node: SceneNode): number {
  return 'children' in node ? node.children.length : 0;
}
function hasVisibleAppearance(node: SceneNode): boolean {
  return hasRoundedCorners(node) || hasVisibleStrokes(node) || hasVisibleEffects(node);
}
function hasVisibleExtraContent(node: SceneNode): boolean {
  return hasVisibleContent(node) || hasRoundedCorners(node);
}
function coversComponent(child: SceneNode, component: ComponentNode): boolean {
  return Math.abs(child.x) <= COVERAGE_TOLERANCE && Math.abs(child.y) <= COVERAGE_TOLERANCE &&
    Math.abs(child.width - component.width) <= COVERAGE_TOLERANCE &&
    Math.abs(child.height - component.height) <= COVERAGE_TOLERANCE;
}
// Converting an existing main component or an instance would break the source
// identity and every linked instance, so only plain layers are convertible.
function isConvertibleImageNode(node: SceneNode): node is ImageNode {
  return node.type !== 'INSTANCE' && node.type !== 'COMPONENT' && isImageNode(node);
}
function imageFill(node: SceneNode, fills = visibleFills(node)): ImagePaint | undefined {
  return fills.find((fill): fill is ImagePaint => fill.type === 'IMAGE');
}
function isSliceNode(node: SceneNode): node is RectangleNode {
  return node.type === 'RECTANGLE' && /^切片 [1-3]-[1-3]$/.test(node.name);
}
function deriveSlice(component: ComponentNode): { margins: Margins; overlap: boolean } {
  const byName = new Map(component.children.filter(isSliceNode).map(node => [node.name, node]));
  const children = [...byName.values()];
  const overlap = children.some(child => !Number.isInteger(child.x) || !Number.isInteger(child.y));
  const centerX = byName.get('切片 1-2');
  const centerY = byName.get('切片 2-1');
  const right = byName.get('切片 1-3');
  const bottom = byName.get('切片 3-1');
  return {
    overlap,
    margins: {
      left: centerX ? centerX.x + (overlap ? 0.5 : 0) : 0,
      top: centerY?.y ?? 0,
      right: right ? right.width - (overlap ? 0.5 : 0) : 0,
      bottom: bottom?.height ?? 0
    }
  };
}
function savedMargins(component: ComponentNode): NineSliceRecord | undefined {
  return parseNineSliceRecord(readNineSliceRecord(component));
}
// The record may keep the designer's current canvas while its margins stay in
// original image pixels; convert before comparing against component geometry.
function canvasMargins(imageSize: Size, canvas: Size, margins: Margins): Margins {
  return imageSize.width === canvas.width && imageSize.height === canvas.height
    ? margins : scaleMargins(margins, imageSize, canvas);
}
function planFits(size: Size, margins: Margins, overlap: boolean): boolean {
  try { createNineSlicePlan(size, margins, overlap); return true; } catch { return false; }
}
function findEditable(node: SceneNode | undefined): EditableSlice | null {
  if (!node) return null;
  const component = node.type === 'COMPONENT' ? node : null;
  if (!component || !component.children.length || !component.children.every(isSliceNode)) return null;
  const fills = component.children.map(child => imageFill(child)).filter((fill): fill is ImagePaint => !!fill);
  if (!fills.length || new Set(fills.map(fill => fill.imageHash)).size !== 1) return null;
  const saved = savedMargins(component);
  const derived = deriveSlice(component);
  const canvas: Size = { width: component.width, height: component.height };
  const imageSize: Size = saved ? nineSliceImageSize(saved) : canvas;
  let margins = saved?.current ?? derived.margins;
  let overlap = saved?.overlap ?? derived.overlap;
  if (!planFits(canvas, canvasMargins(imageSize, canvas, margins), overlap)) {
    // A saved manual value can become invalid after the source shrinks. The
    // component is still structurally editable, so fall back to geometry and
    // let the UI offer "restore project parameter" instead of treating it as
    // an unrelated image layer. Geometry is already canvas space; only the
    // value returned to the UI is converted back into original image pixels.
    if (!saved) return null;
    margins = scaleMargins(derived.margins, canvas, imageSize);
    overlap = derived.overlap;
    if (!planFits(canvas, derived.margins, overlap)) return null;
  }
  return { component, margins, overlap, fill: fills[0], width: component.width, height: component.height,
    target: 'component', imageSize, record: saved, legacy: !saved };
}
// The source marker is only a provenance hint. Structure decides whether a
// component is a plain single image, so hand-made components upgrade too.
function inspectPlainImageComponent(node: SceneNode | undefined): PlainImageInspection | null {
  if (!node || node.type !== 'COMPONENT') return null;
  const component = node;
  const children = component.children;
  const rootImages = visibleImageFills(component);
  if (children.length === 0) {
    if (rootImages.length === 0) return null;
    if (usesAutoLayout(component)) return { ok: false, reason: 'auto-layout' };
    // One visible fill, and it must be the image itself.
    if (visibleFills(component).length !== 1) return { ok: false, reason: 'extra-content' };
    // The root is the image container here, so its own strokes, effects and
    // corner radius are extra visible content too.
    if (hasVisibleAppearance(component)) return { ok: false, reason: 'extra-content' };
    return { ok: true, fill: rootImages[0] };
  }
  if (children.length > 1) {
    if (rootImages.length === 0 && !children.some(child => visibleImageFills(child).length > 0)) return null;
    return { ok: false, reason: 'multiple-children' };
  }
  const child = children[0];
  const childImages = visibleImageFills(child);
  if (childImages.length === 0) return rootImages.length ? { ok: false, reason: 'extra-content' } : null;
  if (usesAutoLayout(component) || usesAutoLayout(child)) return { ok: false, reason: 'auto-layout' };
  // Structure B: the root must not add visible content of its own, including
  // strokes, effects and corner radius.
  if (hasVisibleExtraContent(component)) return { ok: false, reason: 'extra-content' };
  if (visibleFills(child).length !== 1) return { ok: false, reason: 'extra-content' };
  if (childCount(child) > 0) return { ok: false, reason: 'extra-content' };
  if (hasVisibleAppearance(child)) return { ok: false, reason: 'image-child-decorated' };
  if (!coversComponent(child, component)) return { ok: false, reason: 'image-child-not-filled' };
  return { ok: true, fill: childImages[0] };
}
function upgradeRejection(node: SceneNode | undefined): UpgradeRejection | null {
  const inspection = inspectPlainImageComponent(node);
  return inspection && !inspection.ok ? inspection.reason : null;
}
async function imagePixelSize(fill: ImagePaint): Promise<Size | null> {
  if (!fill.imageHash) return null;
  try {
    const image = figma.getImageByHash(fill.imageHash);
    const size = image ? await image.getSizeAsync() : null;
    if (size && Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0)
      return { width: size.width, height: size.height };
  } catch (error) {
    console.error('读取原图尺寸失败', error);
  }
  return null;
}
async function findUpgradeable(node: SceneNode | undefined): Promise<Upgradeable | null> {
  if (!node || node.type !== 'COMPONENT') return null;
  const inspection = inspectPlainImageComponent(node);
  if (!inspection?.ok) return null;
  const imageSize = await imagePixelSize(inspection.fill);
  if (!imageSize) return null;
  const record = savedMargins(node);
  const usable = !!record && planFits(imageSize, record.current, record.overlap);
  return {
    component: node, fill: inspection.fill, imageSize,
    margins: usable ? record!.current : { left: 0, top: 0, right: 0, bottom: 0 },
    overlap: usable ? record!.overlap : false,
    record,
    // The importer marker only labels the source; it never gates the upgrade.
    imported: !!readImportMarker(node)
  };
}
function rememberSlice(component: ComponentNode, margins: Margins, overlap: boolean, override: boolean,
  imageSize?: Size): boolean {
  try {
    const existing = savedMargins(component);
    // Keep the project parameter that the atlas importer recorded so both
    // plugins read the same state; anything the designer changed is an override.
    const record = createNineSliceRecord(margins, { width: component.width, height: component.height },
      { project: existing?.project, overlap, override, imageSize: imageSize ?? existing?.imageSize });
    writeNineSliceRecord(component, serializeNineSliceRecord(record));
    return true;
  } catch (error) {
    console.error('保存九宫格信息失败', error);
    return false;
  }
}
function editPayload(edit: EditableSlice, editable: boolean) {
  return { margins: edit.margins, overlap: edit.overlap, target: edit.target, targetId: edit.component.id,
    name: edit.component.name, editable,
    legacy: edit.legacy, project: edit.record?.project, override: edit.record?.override ?? true,
    imageSize: { width: edit.imageSize.width, height: edit.imageSize.height } };
}
function upgradePayload(upgrade: Upgradeable, editable: boolean) {
  return { margins: upgrade.margins, overlap: upgrade.overlap, target: 'upgrade', targetId: upgrade.component.id, name: upgrade.component.name,
    editable, legacy: false, project: upgrade.record?.project, override: upgrade.record?.override ?? true,
    imported: upgrade.imported,
    imageSize: { width: upgrade.imageSize.width, height: upgrade.imageSize.height } };
}

let previewVersion = 0;
let batchMode = false;
type BatchSnapshot = {
  token: number; page: PageNode; root: DocumentNode;
  items: readonly { node: SceneNode; name: string; source: BatchSource | null }[];
};
let batchSnapshot: BatchSnapshot | undefined;
let pageVersion = 0;

function batchImagePreview({ node, name, width, height, scaleMode }: BatchSource) {
  return { id: node.id, name, width, height, scaleMode };
}

async function sendBatchPreview(snapshot: BatchSnapshot) {
  const { token, items, page } = snapshot;
  const batch = { token, count: items.length };
  for (const { source } of items) {
    if (token !== previewVersion || !batchMatches(snapshot)) return;
    if (!source) continue;
    try {
      const image = figma.getImageByHash(source.hash);
      if (!image) continue;
      const bytes = await image.getBytesAsync();
      const originalSize = await image.getSizeAsync().catch(() => undefined);
      if (!sameBatchSource(source, page) || !bytes.length) continue;
      if (token === previewVersion && batchMatches(snapshot))
        figma.ui.postMessage({ type: 'update-preview', batch, bytes, originalSize,
          width: source.width, height: source.height, plainImage: batchImagePreview(source) });
      return;
    } catch (error) {
      console.error('读取批量参考图失败', error);
    }
  }
  if (token === previewVersion && batchMatches(snapshot))
    figma.ui.postMessage({ type: 'update-preview', batch, bytes: null });
}
async function sendSelectionToUI() {
  const version = ++previewVersion;
  // dynamic-page: a large page may not have its contents/selection available
  // until it is explicitly loaded. Without this, currentPage.selection is empty
  // and the plugin falls back to "generate" even when a component is selected.
  const page = figma.currentPage;
  try { await page.loadAsync(); } catch (error) { console.error('加载当前页失败', error); }
  if (version !== previewVersion || page !== figma.currentPage) return;
  const selection = [...page.selection];
  if (batchMode) {
    batchSnapshot = { token: version, page, root: figma.root,
      items: selection.map(node => ({ node, name: node.name, source: batchSource(node, page) })) };
    await sendBatchPreview(batchSnapshot);
    return;
  }
  batchSnapshot = undefined;
  const batchAvailable = selection.some(isConvertibleImageNode);
  const node = selection[0];
  const edit = findEditable(node);
  let instanceComponent: ComponentNode | null = null;
  if (!edit && node?.type === 'INSTANCE') {
    try {
      instanceComponent = await node.getMainComponentAsync();
    } catch (error) {
      console.error('读取实例主组件失败', error);
    }
  }
  if (version !== previewVersion) return;
  const view = edit ?? (instanceComponent ? findEditable(instanceComponent) : null);
  let upgrade: Upgradeable | null = null;
  const upgradeTarget = node?.type === 'COMPONENT' ? node : instanceComponent ?? undefined;
  if (!view && upgradeTarget) {
    upgrade = await findUpgradeable(upgradeTarget);
    if (version !== previewVersion) return;
  }
  const payload = edit ? editPayload(edit, true) : view ? editPayload(view, false)
    : upgrade ? upgradePayload(upgrade, node?.type === 'COMPONENT') : null;
  // A plain image layer is the only selection that may create a compact image
  // or a compact nine-slice component. Components, instances and non-image
  // layers keep their existing entries instead.
  const plainSource = !payload && node && isConvertibleImageNode(node) ? node : null;
  const unsupported = payload || !node ? null
    : node.type === 'INSTANCE' ? 'instance'
    : node.type === 'COMPONENT' ? upgradeRejection(node) ?? 'component'
    : plainSource ? null : 'not-image';
  const fill = view?.fill ?? upgrade?.fill ?? (node ? imageFill(node) : undefined);
  // A plain image main component is previewed and validated in original image
  // pixels, not at its current (possibly resized) canvas size. The same applies
  // to an existing 9-slice component: its record keeps margins in image pixels,
  // so an enlarged canvas must not become the guide coordinate system.
  // A plain image layer keeps its real size in the preview; only the compact
  // raster needs integers, and the UI rounds there.
  const width = view?.imageSize.width ?? upgrade?.imageSize.width ??
    (node && 'width' in node ? node.width : 0);
  const height = view?.imageSize.height ?? upgrade?.imageSize.height ??
    (node && 'height' in node ? node.height : 0);
  // Plain layers are sampled with their fill's scale mode: FILL covers the layer
  // and crops, while the UI keeps the previous stretch for other modes.
  const plainImage = plainSource
    ? { id: plainSource.id, name: plainSource.name, width, height, scaleMode: fill?.scaleMode ?? 'FILL' }
    : undefined;
  try {
    const hash = fill?.imageHash;
    const image = hash ? figma.getImageByHash(hash) : null;
    if (image) {
      const bytes = await image.getBytesAsync();
      if (version === previewVersion) {
        figma.ui.postMessage({ type: 'update-preview', bytes, width, height, edit: payload, unsupported, plainImage, batchAvailable });
      }
      return;
    }
  } catch (error) {
    console.error('读取图片预览失败', error);
  }
  if (version === previewVersion) {
    // An image layer whose bytes cannot be read must not offer the compact
    // actions; they would have no pixels to analyse.
    figma.ui.postMessage({ type: 'update-preview', bytes: null, edit: payload, batchAvailable,
      unsupported: unsupported ?? (plainSource ? 'image-unreadable' : null) });
  }
}

async function initSettings() {
  let saved: Partial<Settings> = {};
  try {
    saved = await figma.clientStorage.getAsync('nineSliceSettings') || {};
  } catch (error) {
    console.error('读取设置失败', error);
  }
  const settings = { ...defaults, ...saved };
  if (saved.settingsVersion !== 2) {
    // One-time migration: earlier releases defaulted these three switches on.
    settings.overlap = false; settings.keepOriginal = false; settings.batchMode = false;
    settings.settingsVersion = 2;
  }
  if (isLanguage(settings.lang)) currentLang = settings.lang;
  figma.ui.postMessage({ type: 'init-settings', settings });
}
figma.on('selectionchange', () => { void sendSelectionToUI(); });
figma.on('currentpagechange', () => {
  ++pageVersion;
  pendingBatchPixels?.finish(null);
  void sendSelectionToUI();
});
void initSettings();
void sendSelectionToUI();

type Container = PageNode | FrameNode | GroupNode | SectionNode;
type BatchSource = {
  node: ImageNode; parent: Container; anchor: SceneNode; destination: Container; name: string;
  hash: string; scaleMode: ImagePaint['scaleMode']; appearance: string; width: number; height: number;
};

const sourceAppearanceKeys = [
  'x', 'y', 'relativeTransform', 'absoluteTransform', 'visible', 'opacity', 'blendMode',
  'fills', 'fillStyleId', 'strokes', 'strokeStyleId', 'strokeWeight', 'strokeAlign',
  'strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight',
  'strokeJoin', 'strokeCap', 'strokeMiterLimit', 'dashPattern', 'strokeGeometry',
  'cornerRadius', 'cornerSmoothing', 'topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius',
  'effects', 'effectStyleId', 'fillGeometry', 'boundVariables'
] as const;
function sourceAppearance(node: ImageNode): string {
  return JSON.stringify(sourceAppearanceKeys.map(key => Reflect.get(node, key)),
    (_key, value) => typeof value === 'symbol' ? String(value) : value);
}

// Never append inside instances, components or boolean operations, or remove a
// container that just happens to have an image fill and its own content.
function batchSource(node: SceneNode, page: PageNode): BatchSource | null {
  if (node.removed || !isConvertibleImageNode(node) || 'children' in node || node.type === 'TEXT' ||
      ('isMask' in node && node.isMask)) return null;
  const fills = visibleFills(node);
  const fill = fills.length === 1 ? imageFill(node, fills) : undefined;
  const parent = node.parent;
  if (!fill?.imageHash || !parent) return null;
  let layout: FrameNode | undefined;
  let ancestor = parent;
  while (ancestor.type !== 'PAGE') {
    if (ancestor.type !== 'FRAME' && ancestor.type !== 'GROUP' && ancestor.type !== 'SECTION') return null;
    if (usesAutoLayout(ancestor)) layout = ancestor as FrameNode;
    if (!ancestor.parent || ancestor.removed) return null;
    ancestor = ancestor.parent;
  }
  if (ancestor !== page) return null;
  // Adding a child to a Group can grow it and reflow surrounding Auto Layout.
  let layoutParent: BaseNode | null = parent;
  while (layoutParent?.type === 'GROUP') layoutParent = layoutParent.parent;
  const outerLayout = layoutParent?.type === 'FRAME' && usesAutoLayout(layoutParent) ? layout : undefined;
  return { node, parent: parent as Container, anchor: outerLayout ?? node,
    destination: outerLayout ? page : parent as Container, name: node.name,
    hash: fill.imageHash, scaleMode: fill.scaleMode, appearance: sourceAppearance(node),
    width: node.width, height: node.height };
}

function sameBatchSource(source: BatchSource, page: PageNode): boolean {
  const current = batchSource(source.node, page);
  return !!current && current.parent === source.parent && current.anchor === source.anchor &&
    current.destination === source.destination && current.width === source.width &&
    current.height === source.height && current.name === source.name && current.appearance === source.appearance;
}

type Bounds = { x: number; y: number; width: number; height: number };
type CoordinateParent = Exclude<Container, GroupNode>;
function coordinateParent(parent: Container): CoordinateParent {
  // Figma's x/y are the translation in relativeTransform, which skips Groups.
  while (parent.type === 'GROUP') parent = parent.parent as Container;
  return parent;
}
function pagePoint(parent: CoordinateParent, { x, y }: { x: number; y: number }) {
  if (parent.type === 'PAGE') return { x, y };
  const [[a, b, tx], [c, d, ty]] = parent.absoluteTransform;
  return { x: a * x + b * y + tx, y: c * x + d * y + ty };
}

function localPoint(parent: CoordinateParent, x: number, y: number) {
  if (parent.type === 'PAGE') return { x, y };
  const [[a, b, tx], [c, d, ty]] = parent.absoluteTransform;
  const det = a * d - b * c;
  return { x: (d * (x - tx) - b * (y - ty)) / det, y: (a * (y - ty) - c * (x - tx)) / det };
}

function boundsIn(node: SceneNode, parent: CoordinateParent): Bounds {
  // The page bounds include rotation. Projecting all four corners is
  // conservative in a rotated destination: it may leave extra clearance.
  const bounds = ('absoluteRenderBounds' in node ? node.absoluteRenderBounds : null) ?? node.absoluteBoundingBox;
  if (!bounds) return { x: node.x, y: node.y, width: node.width, height: node.height };
  const points = [bounds.x, bounds.x + bounds.width].flatMap(x =>
    [bounds.y, bounds.y + bounds.height].map(y => localPoint(parent, x, y)));
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  return { x: Math.min(...xs), y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

function clipAxes(parent: CoordinateParent, frame: FrameNode, size: Size) {
  const project = (x: number, y: number) => {
    const point = pagePoint(parent, { x, y });
    return localPoint(frame, point.x, point.y);
  };
  const origin = project(0, 0), alongX = project(1, 0), alongY = project(0, 1);
  return (['x', 'y'] as const).map(axis => {
    const xAxis = alongX[axis] - origin[axis], yAxis = alongY[axis] - origin[axis];
    const dx = xAxis * size.width, dy = yAxis * size.height;
    // Inset each frame edge by the furthest output corner on that side.
    const min = -Math.min(0, dx) - Math.min(0, dy);
    const max = (axis === 'x' ? frame.width : frame.height) - Math.max(0, dx) - Math.max(0, dy);
    return { atX: (x: number) => origin[axis] + xAxis * x, yAxis, min, max };
  });
}

function batchPosition(source: BatchSource, group: readonly BatchSource[], size: Size) {
  const parent = coordinateParent(source.destination);
  const anchors = group.filter(item => !item.node.removed && !item.anchor.removed && item.node.parent === item.parent)
    .map(item => boundsIn(item.anchor, parent));
  let startX = -Infinity, startY = Infinity;
  for (const anchor of anchors) {
    startX = Math.max(startX, anchor.x + anchor.width + COMPACT_GAP);
    startY = Math.min(startY, anchor.y);
  }
  if (!Number.isFinite(startX) || !Number.isFinite(startY)) return null;
  const obstacles: Bounds[] = [];
  const clipLimits: ReturnType<typeof clipAxes> = [];
  let branch: BaseNode | null = null;
  for (let container: BaseNode | null = source.destination; container && 'children' in container; container = container.parent) {
    if (container.type === 'FRAME' && container.clipsContent) clipLimits.push(...clipAxes(parent, container, size));
    for (const item of container.children) {
      if (item.type !== 'PAGE' && item !== branch && !item.removed && item.visible !== false)
        obstacles.push(boundsIn(item, parent));
    }
    if (container.type === 'PAGE') break;
    branch = container;
  }
  obstacles.sort((a, b) => a.x - b.x);
  const rows = [startY];
  if (clipLimits.length) {
    // A clipped container cannot grow to the right. Also try aligned rows
    // above/below the obstacles, still strictly right of the source group.
    const candidates = new Set(obstacles.flatMap(rect => [rect.y - size.height, rect.y + rect.height]));
    // At any row the horizontal sweep can only stop at startX or an
    // obstacle's right edge plus the gap. At each such x, project the
    // clipping limits back to y in the output's coordinate parent.
    const columns = new Set([startX, ...obstacles.map(rect => rect.x + rect.width + COMPACT_GAP)]);
    for (const x of columns) {
      if (x < startX) continue;
      let minY = -Infinity, maxY = Infinity;
      for (const { atX, yAxis, min, max } of clipLimits) {
        if (Math.abs(yAxis) < 1e-9) continue; // The final fit check handles constant axes.
        const a = (min - atX(x)) / yAxis, b = (max - atX(x)) / yAxis;
        minY = Math.max(minY, Math.min(a, b));
        maxY = Math.min(maxY, Math.max(a, b));
      }
      if (minY <= maxY) {
        if (Number.isFinite(minY)) candidates.add(minY);
        if (Number.isFinite(maxY)) candidates.add(maxY);
      }
    }
    candidates.delete(startY);
    for (const y of Array.from(candidates).sort((a, b) => Math.abs(a - startY) - Math.abs(b - startY))) rows.push(y);
  }
  for (const y of rows) {
    let x = startX;
    for (const rect of obstacles) {
      if (y < rect.y + rect.height && y + size.height > rect.y &&
          x < rect.x + rect.width + COMPACT_GAP && x + size.width + COMPACT_GAP > rect.x)
        x = rect.x + rect.width + COMPACT_GAP;
    }
    const fits = clipLimits.every(({ atX, yAxis, min, max }) => {
      const value = atX(x) + yAxis * y;
      return value >= min - 0.001 && value <= max + 0.001;
    });
    if (fits) return { x, y };
  }
  return null;
}

const batchReasons = {
  unsupported: ['不是受支持的普通图片图层或所在结构不支持', 'Not a supported image layer or container'],
  margins: ['此图不适用当前边距', 'These margins do not fit this image'],
  space: ['原容器右侧没有可见的放置空间', 'No visible space to the right in the source container'],
  changed: ['来源或页面已变化', 'The source or page changed'],
  unreadable: ['无法读取图片像素', 'Could not read the image pixels'],
  processing: ['像素处理失败', 'Image processing failed'],
  write: ['写入结果失败', 'Could not write the output'],
  'output-changed': ['生成结果已移走或删除', 'The generated output was moved or removed'],
  'delete-check': ['无法确认原图可安全删除', 'Could not verify that originals are safe to delete'],
  'delete-checkpoint': ['无法建立删除前的撤销点', 'Could not create an undo checkpoint before deletion'],
  'delete-failed': ['删除原图失败', 'Could not delete the original'],
  'restore-failed': ['未能确认原图已恢复', 'Could not confirm the original was restored'],
  interrupted: ['批量处理意外中止', 'Batch processing stopped unexpectedly']
} as const;
type BatchReason = keyof typeof batchReasons;
type BatchIssue = { name: string; reason: BatchReason; status: 'skipped' | 'failed' | 'deletion'; detail?: string };
type BatchOutput = { source: BatchSource; node: SceneNode };
const errorDetail = (error: unknown) => error && typeof error === 'object' && 'message' in error
  ? String(error.message) : String(error);
let pendingBatchPixels: { token: number; index: number; finish: (value: BatchPixels | null) => void } | undefined;
function requestBatchPixels(token: number, index: number, source: BatchSource, bytes: Uint8Array) {
  return new Promise<BatchPixels | null>(resolve => {
    const timer = setTimeout(() => finish(null), 60000);
    function finish(value: BatchPixels | null) {
      clearTimeout(timer);
      pendingBatchPixels = undefined;
      resolve(value);
    }
    pendingBatchPixels = { token, index, finish };
    try {
      figma.ui.postMessage({ type: 'batch-source', token, index, source: batchImagePreview(source), bytes });
    } catch (error) {
      console.error('发送批量图片失败', error);
      finish(null);
    }
  });
}

function batchMatches(snapshot: BatchSnapshot) {
  // The document root is scoped to the current file, including unsaved files.
  return figma.currentPage === snapshot.page && figma.root === snapshot.root;
}

async function generateBatch(msg: BatchStart) {
  const snapshot = batchSnapshot;
  const selection = figma.currentPage.selection;
  const sameSelection = snapshot && snapshot.items.length === selection.length &&
    snapshot.items.every(({ node }, index) => node === selection[index]);
  if (!batchMode || !snapshot || msg.token !== previewVersion || msg.token !== snapshot.token ||
      !batchMatches(snapshot) || !sameSelection || !snapshot.items.length ||
      !['compress', 'splice', 'original'].includes(msg.mode) ||
      (msg.output !== 'component' && (msg.mode === 'original' || msg.output !== 'image'))) {
    figma.ui.postMessage({ type: 'batch-rejected', token: msg.token });
    return;
  }
  generating = true;
  batchSnapshot = undefined; // A start authorizes exactly one run of this snapshot.
  const { page, token } = snapshot;
  const epoch = pageVersion;
  const stillOnPage = () => epoch === pageVersion && batchMatches(snapshot);
  const original = msg.mode === 'original';
  const overlap = original && msg.overlap === true;
  const groups = new Map<SceneNode | Container, BatchSource[]>();
  const groupKey = (source: BatchSource) => source.destination === source.parent ? source.parent : source.anchor;
  for (const { source } of snapshot.items) {
    if (!source) continue;
    const key = groupKey(source);
    const group = groups.get(key) ?? [];
    group.push(source);
    groups.set(key, group);
  }
  const issues: BatchIssue[] = [];
  const outputs: BatchOutput[] = [];
  let skipped = 0, failed = 0;
  let interrupted = false;
  for (const [index, { name, source }] of snapshot.items.entries()) {
    try {
      const skip = (reason: BatchReason) => { skipped++; issues.push({ name, reason, status: 'skipped' }); };
      const fail = (reason: BatchReason) => { failed++; issues.push({ name, reason, status: 'failed' }); };
      if (!source) { skip('unsupported'); continue; }
      if (!stillOnPage() || !sameBatchSource(source, page)) { skip('changed'); continue; }
      if (!validMargins(msg.margins)) { skip('margins'); continue; }

      let size: Size, margins = msg.margins, bytes: Uint8Array | undefined;
      try {
        const image = figma.getImageByHash(source.hash);
        if (!image) { fail('unreadable'); continue; }
        size = original ? await image.getSizeAsync() : { width: source.width, height: source.height };
        if (original && !planFits(size, margins, overlap)) { skip('margins'); continue; }
        bytes = await image.getBytesAsync();
        if (!bytes.length) { fail('unreadable'); continue; }
      } catch (error) {
        console.error('读取批量源图片失败', error);
        fail('unreadable');
        continue;
      }
      if (!stillOnPage() || !sameBatchSource(source, page)) { skip('changed'); continue; }
      if (!original) {
        const pixels = await requestBatchPixels(token, index, source, bytes);
        if (!stillOnPage() || !sameBatchSource(source, page)) { skip('changed'); continue; }
        if (pixels?.issue === 'margins') { skip('margins'); continue; }
        if (pixels?.issue === 'unreadable') { fail('unreadable'); continue; }
        if (!pixels || !validRequestSize(pixels.width) || !validRequestSize(pixels.height) ||
            !validPixelMargins(pixels.margins) || !pixels.bytes?.length) { fail('processing'); continue; }
        size = { width: pixels.width, height: pixels.height };
        margins = pixels.margins;
        bytes = pixels.bytes;
        if (!planFits(size, margins, false)) { fail('processing'); continue; }
      }
      try {
        const position = batchPosition(source, groups.get(groupKey(source))!, size);
        if (!position) { skip('space'); continue; }
        const fill: ImagePaint = { type: 'IMAGE', scaleMode: 'FILL',
          imageHash: original ? source.hash : figma.createImage(bytes).hash };
        const node = createOutput({ output: msg.output, name: source.name, size, fill, margins, overlap,
          parent: source.destination, position, recordSize: !original });
        outputs.push({ source, node });
      } catch (error) {
        console.error('写入批量九宫格结果失败', error);
        fail('write');
      }
    } catch (error) {
      console.error('批量九宫格生成中断', error);
      interrupted = true;
      failed++;
      issues.push({ name, reason: 'interrupted', status: 'failed', detail: errorDetail(error) });
      break;
    }
  }
  const success = outputs.length;
  if (original && msg.keepOriginal === false && success === snapshot.items.length) {
    try {
      for (const issue of await removeBatchOriginals(outputs, page, stillOnPage)) issues.push(issue);
    } catch (error) {
      interrupted = true;
      for (const { source } of outputs)
        issues.push({ name: source.name, reason: 'interrupted', status: 'deletion', detail: errorDetail(error) });
    }
  }
  figma.ui.postMessage({ type: interrupted ? 'batch-interrupted' : 'batch-result', token, success, skipped, failed,
    issues, deletionFailed: issues.some(issue => issue.status === 'deletion'), reasons: batchReasons });
}

function isOnPage(node: BaseNode, page: PageNode): boolean {
  for (let ancestor: BaseNode | null = node; ancestor && !ancestor.removed; ancestor = ancestor.parent)
    if (ancestor === page) return true;
  return false;
}

async function removeBatchOriginals(outputs: readonly BatchOutput[], page: PageNode, stillOnPage: () => boolean): Promise<BatchIssue[]> {
  const issues: BatchIssue[] = [];
  const report = (name: string, reason: BatchReason, detail?: string) => issues.push({ name, reason, status: 'deletion', detail });
  for (const { source, node } of outputs) {
    try {
      if (!stillOnPage() || !sameBatchSource(source, page)) report(source.name, 'changed');
      if (node.removed || node.parent !== source.destination || !isOnPage(node, page)) report(source.name, 'output-changed');
    } catch (error) {
      report(source.name, 'delete-check', errorDetail(error));
    }
  }
  if (issues.length) return issues;

  // No async gap between the checkpoint and deletion. Undo only the deletion
  // phase if it changed the document, not the outputs already written above.
  const originals = outputs.map(({ source }) => ({ node: source.node, name: source.name,
    id: source.node.id, parentId: source.parent.id }));
  try { figma.commitUndo(); }
  catch (error) {
    for (const { name } of originals) report(name, 'delete-checkpoint', errorDetail(error));
    return issues;
  }
  for (const { node, name } of originals) {
    try {
      node.remove();
      if (!node.removed) report(name, 'delete-failed');
    } catch (error) {
      report(name, 'delete-failed', errorDetail(error));
    }
    if (issues.length) break;
  }
  if (!issues.length) return issues;
  const removed = originals.filter(({ node }) => node.removed);
  if (!removed.length) return issues;
  try { figma.triggerUndo(); }
  catch (error) {
    for (const { name } of removed) report(name, 'restore-failed', errorDetail(error));
    return issues;
  }
  // Re-read by ID: undo may replace a scene node handle.
  for (const { id, parentId, name } of removed) {
    try {
      const restored = await figma.getNodeByIdAsync(id);
      if (!restored || restored.removed || restored.parent?.id !== parentId || !isOnPage(restored, page))
        report(name, 'restore-failed');
    } catch (error) {
      report(name, 'restore-failed', errorDetail(error));
    }
  }
  return issues;
}

function validateMargins(msg: Settings, targets: readonly ImageNode[]) {
  try {
    for (const node of targets) createNineSlicePlan(node, msg);
    return true;
  } catch {
    return false;
  }
}

function generate(source: ImageNode, msg: Settings): ComponentNode {
  const fill = imageFill(source);
  if (!fill) throw new Error('图片填充不存在');
  const component = createNineSliceComponent(figma, { width: source.width, height: source.height, fill }, msg, { overlap: msg.overlap });
  try {
    const parent = source.parent;
    if (parent && 'appendChild' in parent) parent.appendChild(component);
    component.name = source.name;
    component.x = msg.keepOriginal ? source.x + source.width + 50 : source.x;
    component.y = source.y;
    if (!rememberSlice(component, { left: msg.left, top: msg.top, right: msg.right, bottom: msg.bottom }, msg.overlap, true))
      throw new Error('九宫格共享记录写入失败');
    return component;
  } catch (error) {
    component.remove();
    throw error;
  }
}

const COMPACT_GAP = 50;
function validRequestSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1_000_000;
}
// The compact raster slices at whole pixels, so the request, the slices and the
// shared record must all use the same integer margins.
function validPixelMargins(value: unknown): value is Margins {
  return validMargins(value) &&
    [value.left, value.top, value.right, value.bottom].every(item => Number.isInteger(item));
}
function notifyCompactRejected(reason: 'selection' | 'stale' | 'size' | 'margins'): void {
  const zh = {
    selection: '生成九宫格图片或组件只处理普通图片图层；已有组件或非图片图层不会走该入口，未做修改。',
    stale: '画布选择已变化，未生成九宫格；请重新选中原图片图层。',
    size: '九宫格图片尺寸无效，未生成；请重新选中图片图层后再试。',
    margins: '九宫格图片要求整数像素边距，且左右之和小于宽度、上下之和小于高度；未生成，原图未修改。'
  }[reason];
  const en = {
    selection: 'Generating a nine-slice image or component only handles plain image layers; components and non-image layers are not changed.',
    stale: 'The canvas selection changed, so nothing was generated. Select the source image layer again.',
    size: 'The nine-slice image size is invalid, so nothing was generated. Select the image layer again and retry.',
    margins: 'A nine-slice image needs whole-pixel margins whose sums stay smaller than the width and height. Nothing was generated and the source is unchanged.'
  }[reason];
  notifyLocalized(zh, en, { error: true });
}

function createOutput({ output, name, size, fill, margins, overlap, parent, position, recordSize }: {
  output: 'image' | 'component'; name: string; size: Size; fill: ImagePaint; margins: Margins; overlap: boolean;
  parent: SceneNode['parent']; position: { x: number; y: number }; recordSize: boolean;
}): SceneNode {
  let created: RectangleNode | ComponentNode | undefined;
  try {
    if (output === 'image') {
      created = figma.createRectangle();
      created.resize(size.width, size.height);
      created.fills = [fill];
    } else {
      created = createNineSliceComponent(figma, { ...size, fill }, margins, { overlap });
      if (!rememberSlice(created, margins, overlap, true, recordSize ? size : undefined))
        throw new Error('九宫格共享记录写入失败');
    }
    created.name = name;
    if (parent) parent.appendChild(created);
    created.x = position.x;
    created.y = position.y;
    return created;
  } catch (error) {
    if (created && !created.removed) {
      try { created.remove(); }
      catch (removeError) { console.error('清理九宫格半成品失败', removeError); }
    }
    throw error;
  }
}

/**
 * Create a compact plain image layer or a compact nine-slice component from the
 * pixels the UI already analysed. The selected source layer is only read: it is
 * never replaced, deleted or used through the legacy generate path.
 */
async function generateCompact(msg: CompactRequest): Promise<void> {
  if (msg.lang && isLanguage(msg.lang)) currentLang = msg.lang;
  if (generating || batchMode) return;
  const source = figma.currentPage.selection[0];
  // Existing components and instances keep their own edit/upgrade/locate entries.
  if (!source || !isConvertibleImageNode(source)) { notifyCompactRejected('selection'); return; }
  if (msg.sourceId && source.id && source.id !== msg.sourceId) { notifyCompactRejected('stale'); return; }
  const width = msg.width, height = msg.height;
  if (!validRequestSize(width) || !validRequestSize(height)) { notifyCompactRejected('size'); return; }
  const margins = msg.margins;
  // The compact image keeps 1px/25% side bands, so the 0.5px seam overlap would
  // make corner and band boundaries fractional. Compact output never uses it.
  const overlap = false;
  if (!validPixelMargins(margins) || !planFits({ width, height }, margins, overlap)) {
    notifyCompactRejected('margins');
    return;
  }
  if (!msg.bytes || msg.bytes.length === 0) { notifyUnsupported('image-unreadable'); return; }
  generating = true;
  const previousSelection = [...figma.currentPage.selection];
  let createdNode: SceneNode | null = null;
  try {
    const fill: ImagePaint = { type: 'IMAGE', imageHash: figma.createImage(msg.bytes).hash, scaleMode: 'FILL' };
    const output = msg.type === 'generate-compact-image' ? 'image' : 'component';
    createdNode = createOutput({ output, name: source.name, size: { width, height }, fill, margins, overlap,
      parent: source.parent, position: { x: source.x + source.width + COMPACT_GAP, y: source.y }, recordSize: true });
    figma.currentPage.selection = [createdNode];
    figma.viewport.scrollAndZoomIntoView([createdNode]);
    if (output === 'image') notifyLocalized('✅ 已生成九宫格图片，原图保留。', '✅ Nine-slice image generated; the source layer was kept.');
    else notifyLocalized('✅ 已生成九宫格组件，原图保留。', '✅ Nine-slice component generated; the source layer was kept.');
  } catch (error) {
    console.error('生成九宫格图片或组件失败', error);
    if (createdNode && !createdNode.removed) {
      try { createdNode.remove(); }
      catch (removeError) { console.error('清理九宫格半成品失败', removeError); }
    }
    figma.currentPage.selection = previousSelection;
    notifyLocalized('生成九宫格图片或组件失败，原图未修改；请查看插件控制台。',
      'Generating the nine-slice image or component failed; the source was not changed. Check the plugin console.', { error: true });
  } finally {
    generating = false;
  }
}

function notifyInvalidMargins(where: 'image' | 'canvas'): void {
  figma.notify(currentLang === 'zh'
    ? where === 'image'
      ? '边距必须为非负数，且左右之和小于原图宽度、上下之和小于原图高度（升级前请先确认原图像素尺寸）。'
      : '边距必须为非负数，且左右之和小于组件宽度、上下之和小于组件高度。'
    : where === 'image'
      ? 'Margins must be non-negative; their sums must be smaller than the original image width and height.'
      : 'Margins must be non-negative; their sums must be smaller than the component width and height.', { error: true });
}

/** Manually upgrade the selected plain single-image main component, keeping its identity and canvas size. */
async function upgradePlainComponent(upgrade: Upgradeable, msg: Settings): Promise<void> {
  const canvas: Size = { width: upgrade.component.width, height: upgrade.component.height };
  const margins: Margins = { left: msg.left, top: msg.top, right: msg.right, bottom: msg.bottom };
  if (!planFits(upgrade.imageSize, margins, msg.overlap)) { notifyInvalidMargins('image'); return; }
  const scaled = canvasMargins(upgrade.imageSize, canvas, margins);
  if (!planFits(canvas, scaled, msg.overlap)) { notifyInvalidMargins('canvas'); return; }
  const existing = upgrade.record;
  const recordUsable = !!existing && planFits(upgrade.imageSize, existing.current, existing.overlap);
  // Re-submitting the recorded values must not turn a project-driven component
  // into a manual override.
  const unchanged = recordUsable && sameMargins(existing!.current, margins) && existing!.overlap === msg.overlap;
  const override = unchanged ? existing!.override : true;
  generating = true;
  const previousRecord = readNineSliceRecord(upgrade.component);
  // Write the shared record before changing structure: if it fails, nothing was
  // upgraded and the success message cannot claim the source/project parameters
  // were preserved. A later structural failure attempts to restore the previous
  // record; this is a best-effort rollback, not a fabricated transaction.
  if (!rememberSlice(upgrade.component, margins, msg.overlap, override, upgrade.imageSize)) {
    generating = false;
    notifyLocalized('共享九宫格记录写入失败，未升级；组件保持普通图片。请重试或检查插件权限。',
      'The shared nine-slice record could not be written, so the component was not upgraded. Retry or check plugin permissions.', { error: true });
    return;
  }
  try {
    applyNineSliceComponent(figma, upgrade.component,
      { width: canvas.width, height: canvas.height, fill: upgrade.fill }, scaled, { overlap: msg.overlap });
    figma.viewport.scrollAndZoomIntoView([upgrade.component]);
    // The selected node did not change, so no selectionchange event fires. A
    // successful upgrade must refresh explicitly, or the panel keeps showing the
    // "upgrade" entry even though the component is already a 9-slice.
    void sendSelectionToUI();
    notifyLocalized('已在同一个主组件上完成手动九宫格升级；组件 ID、当前宽高与实例关联均保留。',
      'Manual 9-slice upgrade finished on the same main component; its ID, current size and instances stay intact.');
  } catch (error) {
    console.error('升级普通单图组件失败', error);
    try { writeNineSliceRecord(upgrade.component, previousRecord); }
    catch (recordError) { console.error('回滚九宫格记录失败', recordError); }
    notifyLocalized('升级失败；已尽力保留原组件，若内容不完整请查看插件控制台。',
      'Upgrade failed; the original component was kept as far as possible. Check the plugin console if its content looks incomplete.', { error: true });
  } finally {
    generating = false;
  }
}

let generating = false;
async function restoreProject(selection: SceneNode): Promise<void> {
  const edit = findEditable(selection);
  if (!edit) {
    notifyUnsupported();
    return;
  }
  const project = edit.record?.project;
  if (!project) {
    notifyLocalized('该组件没有记录项目参数，无法恢复；未做修改。',
      'This component has no recorded project parameter, so it cannot be restored. Nothing changed.', { error: true });
    return;
  }
  try {
    createNineSlicePlan(edit.imageSize, project, edit.record?.overlap);
    createNineSlicePlan({ width: edit.width, height: edit.height },
      canvasMargins(edit.imageSize, { width: edit.width, height: edit.height }, project), edit.record?.overlap);
  } catch {
    notifyLocalized('项目参数无法应用到当前组件尺寸，未做修改。',
      'The project parameter does not fit the current component size. Nothing changed.', { error: true });
    return;
  }
  generating = true;
  try {
    applyNineSliceComponent(figma, edit.component, { width: edit.width, height: edit.height, fill: edit.fill },
      canvasMargins(edit.imageSize, { width: edit.width, height: edit.height }, project), { overlap: edit.record?.overlap });
    const recorded = rememberSlice(edit.component, project, edit.record?.overlap === true, false, edit.record?.imageSize);
    void sendSelectionToUI();
    if (recorded) notifyLocalized('已恢复项目参数，并清除手动边距。', 'Project parameters restored; manual margins cleared.');
    else notifyLocalized('切片已按项目参数重建，但共享九宫格记录写入失败；来源与人工覆盖状态未能确认保存。',
      'Slices were rebuilt from the project parameter, but the shared nine-slice record could not be written; source and override state are not confirmed saved.',
      { error: true });
  } catch (error) {
    console.error('恢复项目参数失败', error);
    notifyLocalized('恢复失败，请查看插件控制台。', 'Restore failed. Check the plugin console.', { error: true });
  } finally {
    generating = false;
  }
}
const upgradeRejectionText: Record<UpgradeRejection, { zh: string; en: string }> = {
  'not-image': {
    zh: '生成九宫格图片或组件只处理普通图片图层；已有组件或非图片图层不会走该入口，未做修改。',
    en: 'Generating a nine-slice image or component only handles plain image layers; components and non-image layers are not changed.'
  },
  'image-unreadable': {
    zh: '无法读取该图片的像素数据，未生成九宫格图片或组件；原图未修改。',
    en: 'The pixels of this image cannot be read, so no nine-slice image or component was generated. The source is unchanged.'
  },
  'auto-layout': {
    zh: '该组件使用了 Auto Layout，普通单图组件升级不支持自动布局；未做修改。',
    en: 'This component uses Auto Layout, which the plain single-image upgrade does not support. Nothing changed.'
  },
  'image-child-not-filled': {
    zh: '图片子层未完整铺满组件（需位于 0,0 且尺寸等于组件画布）；未做修改。',
    en: 'The image child does not fully cover the component (it must sit at 0,0 with the component canvas size). Nothing changed.'
  },
  'image-child-decorated': {
    zh: '图片子层带圆角、描边或效果；升级会丢失这些视觉属性，因此未做修改。',
    en: 'The image child uses corner radius, strokes or effects that the upgrade would drop. Nothing changed.'
  },
  'multiple-children': {
    zh: '普通单图组件只能包含一张可见图片；该组件有多个子层，未做修改。',
    en: 'A plain single-image component may contain only one visible image; this component has multiple child layers. Nothing changed.'
  },
  'extra-content': {
    zh: '普通单图组件不能混入额外可见内容；该组件除一张图片外还有其他内容，未做修改。',
    en: 'A plain single-image component cannot contain extra visible content; this component has more than one image or an additional fill. Nothing changed.'
  }
};
function notifyUnsupported(reason?: UpgradeRejection | null): void {
  const detail = reason ? upgradeRejectionText[reason] : null;
  notifyLocalized(detail?.zh ?? '无法识别该组件：请选择本工具生成的九宫格主组件、普通单图组件或普通图片图层。未做修改。',
    detail?.en ?? 'Unrecognized component. Select a 9-slice main component created by this tool, a plain single-image component, or an image layer. Nothing changed.',
    { error: true });
}
async function locateMainComponent(): Promise<void> {
  const node = figma.currentPage.selection[0];
  if (node?.type !== 'INSTANCE') {
    notifyLocalized('请选中实例后再定位主组件。', 'Select an instance first, then locate its main component.', { error: true });
    return;
  }
  let main: ComponentNode | null = null;
  try {
    main = await node.getMainComponentAsync();
  } catch (error) {
    console.error('读取实例主组件失败', error);
  }
  if (!main) {
    notifyLocalized('无法读取该实例的主组件；实例和主组件都未修改。',
      'The main component of this instance cannot be read; nothing changed.', { error: true });
    return;
  }
  // Locating only selects the shared master; it never edits the instance or master.
  figma.currentPage.selection = [main];
  figma.viewport.scrollAndZoomIntoView([main]);
  notifyLocalized('已定位到主组件；修改会影响所有实例。', 'Located the main component; changes affect every instance.');
  void sendSelectionToUI();
}
figma.ui.onmessage = async (msg: PluginMessage) => {
  if (msg?.type === 'batch-mode') {
    batchMode = msg.enabled === true;
    await sendSelectionToUI();
    return;
  }
  if (msg?.type === 'batch-pixels') {
    if (pendingBatchPixels?.token === msg.token && pendingBatchPixels.index === msg.index)
      pendingBatchPixels.finish(msg);
    return;
  }
  if (msg?.type === 'batch-start') {
    if (generating) return;
    try { await generateBatch(msg); }
    catch (error) {
      console.error('批量九宫格生成中断', error);
      figma.ui.postMessage({ type: 'batch-interrupted', token: msg.token, success: 0, skipped: 0, failed: 0 });
    } finally {
      generating = false;
      void sendSelectionToUI().catch(error => console.error('刷新批量预览失败', error));
    }
    return;
  }
  if (msg?.type === 'generate-compact-image' || msg?.type === 'generate-compact-component') {
    await generateCompact(msg);
    return;
  }
  if (msg?.type === 'ui-ready') { void sendSelectionToUI(); return; }
  if (msg?.type === 'locate-main-component') { await locateMainComponent(); return; }
  if (!msg) return;
  if (msg.type === 'save-only') {
    if (isLanguage(msg.lang)) currentLang = msg.lang;
    try { await figma.clientStorage.setAsync('nineSliceSettings', { ...msg, settingsVersion: 2 }); }
    catch (error) { console.error('保存设置失败', error); }
    return;
  }
  if (msg.type !== 'generate' && msg.type !== 'update-component' && msg.type !== 'upgrade-component' &&
      msg.type !== 'restore-project') return;
  if ('lang' in msg && isLanguage(msg.lang)) currentLang = msg.lang;
  if (generating || batchMode || ('batchMode' in msg && msg.batchMode)) return;
  const page = figma.currentPage;
  const selection = page.selection[0];
  if (!selection) { notify('no_img'); return; }
  if (!msg.targetId || selection.id !== msg.targetId || selection.removed) {
    notifyLocalized('画布选择已变化，未做修改；请重新选择图层。',
      'The canvas selection changed. Nothing changed; select the layer again.', { error: true });
    return;
  }
  if (msg.type === 'restore-project') { await restoreProject(selection); return; }
  if (msg.type === 'update-component') {
    const edit = findEditable(selection);
    if (!edit) { notifyUnsupported(); return; }
    const canvas: Size = { width: edit.width, height: edit.height };
    if (!planFits(edit.imageSize, msg, msg.overlap)) { notifyInvalidMargins('image'); return; }
    const scaled = canvasMargins(edit.imageSize, canvas, msg);
    if (!planFits(canvas, scaled, msg.overlap)) { notifyInvalidMargins('canvas'); return; }
    generating = true;
    try {
      const margins: Margins = { left: msg.left, top: msg.top, right: msg.right, bottom: msg.bottom };
      // Pressing update without changing the effective values must not turn a
      // project-driven component into a manual override.
      const unchanged = sameMargins(edit.record?.current ?? edit.margins, margins) && (edit.record?.overlap ?? edit.overlap) === msg.overlap;
      const override = edit.record && unchanged ? edit.record.override : true;
      // Rebuild at the image's own pixel size, then restore the designer's
      // current canvas. Building directly at the enlarged canvas would scale
      // the fixed edge margins (for example 42 -> 85) and make an edited
      // component visually differ from a newly generated component that was
      // merely resized afterwards.
      applyNineSliceComponent(figma, edit.component,
        { width: edit.imageSize.width, height: edit.imageSize.height, fill: edit.fill },
        margins, { overlap: msg.overlap });
      if (canvas.width !== edit.imageSize.width || canvas.height !== edit.imageSize.height)
        edit.component.resize(canvas.width, canvas.height);
      // Keep the record's effective image size when it already exists or when a
      // resized canvas needs it to preserve the original coordinate system.
      // Unscaled generated/legacy records keep their old shape so the importer's
      // "manual upgrade keeps canvas" decision does not change.
      const imageSize = edit.record?.imageSize ??
        (canvas.width === edit.imageSize.width && canvas.height === edit.imageSize.height ? undefined : edit.imageSize);
      const recorded = rememberSlice(edit.component, margins, msg.overlap, override, imageSize);
      figma.viewport.scrollAndZoomIntoView([edit.component]);
      if (recorded) notify('success');
      else notifyLocalized('九宫格切片已按边距更新，但共享记录写入失败；来源、项目参数与人工覆盖状态未能确认保存。',
        'The slices were updated, but the shared nine-slice record could not be written; source, project parameter and override state are not confirmed saved.',
        { error: true });
    } catch (error) {
      console.error('更新九宫格失败', error);
      figma.notify(currentLang === 'zh' ? '更新失败，请查看插件控制台。' : 'Update failed. Check the plugin console.', { error: true });
    } finally {
      generating = false;
    }
    return;
  }
  if (msg.type === 'upgrade-component') {
    const upgrade = await findUpgradeable(selection);
    if (generating || batchMode || page !== figma.currentPage || selection !== page.selection[0] || selection.removed) return;
    if (upgrade) await upgradePlainComponent(upgrade, msg);
    else notifyUnsupported(upgradeRejection(selection));
    return;
  }
  if (selection.type === 'INSTANCE') {
    notifyLocalized('选中的是实例；请定位主组件后编辑，不会自动改造实例。',
      'An instance is selected. Locate its main component to edit; instances are never converted automatically.',
      { error: true });
    return;
  }
  if (selection.type === 'COMPONENT') { notifyUnsupported(upgradeRejection(selection)); return; }
  if (!isConvertibleImageNode(selection)) { notify('no_img'); return; }
  const finalTargets = [selection];
  if (!validateMargins(msg, finalTargets)) {
    figma.notify(currentLang === 'zh'
      ? '边距必须为非负数，且左右之和小于宽度、上下之和小于高度。'
      : 'Margins must be non-negative; their sums must be smaller than the image width and height.', { error: true });
    return;
  }
  generating = true;
  const generated: ComponentNode[] = [];
  try {
    for (const source of finalTargets) generated.push(generate(source, msg));
    // 所有组件成功后才删除原图；中途失败时保留原始素材。
    if (!msg.keepOriginal) finalTargets.forEach(source => source.remove());
    figma.currentPage.selection = generated;
    figma.viewport.scrollAndZoomIntoView(generated);
    notify('success');
  } catch (error) {
    generated.forEach(node => { if (!node.removed) node.remove(); });
    console.error('生成失败', error);
    figma.notify(currentLang === 'zh' ? '生成失败，请查看插件控制台。' : 'Generation failed. Check the plugin console.', { error: true });
  } finally {
    generating = false;
  }
};
