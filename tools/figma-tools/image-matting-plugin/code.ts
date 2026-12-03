import type { UnmultMode } from '../packages/image-matting/src/index';

/**
 * 图片抠图：单张特效抠图（#48）。
 *
 * 主线程只做字节搬运与图层写入：读取直接选中的单图片填充图层所引用的完整
 * 源图，把字节交给 UI；UI 解码、运行纯算法并编码 PNG 后送回，主线程在当前
 * 页新建独立图片图层。结果不进入原图层容器，原图与已有结果都不修改。
 */

const RESULT_GAP = 40;
const RESULT_SUFFIX = '特效抠图';

type UnsupportedReason = 'multiple' | 'container' | 'not-image' | 'multiple-fills' | 'masked' | 'unreadable';

type SourceInfo = {
  id: string;
  name: string;
  layerWidth: number;
  layerHeight: number;
  imageWidth: number;
  imageHeight: number;
};

type SelectionState =
  | { state: 'empty'; message: string }
  | { state: 'unsupported'; reason: UnsupportedReason; message: string }
  | { state: 'ready'; source: SourceInfo; bytes: Uint8Array };

type PluginMessage =
  | { type: 'ui-ready' }
  | { type: 'start'; sourceId?: string; mode?: UnmultMode; defringeStrength?: number; rebuildAlpha?: boolean }
  | { type: 'result'; token?: number; width?: number; height?: number; bytes?: Uint8Array;
      background?: 'black' | 'white'; failed?: boolean; message?: string };

const unsupportedText: Record<UnsupportedReason, string> = {
  multiple: '这个版本一次只处理一张图片：请只选中一个图片填充图层。',
  container: '请直接选中图片图层本身。插件不会在组、Frame、组件或实例里查找图片。',
  'not-image': '选中的图层没有图片填充。请选择只有一张图片填充的图片图层。',
  'multiple-fills': '该图层有多个可见填充，插件不合成多重填充。请只保留一张图片填充。',
  masked: '该图层被用作遮罩，插件不合成遮罩效果。请选择普通的图片填充图层。',
  unreadable: '无法读取该图片的原始像素，请重新选择图片图层。'
};
const EMPTY_TEXT = '请在画布中直接选中一个只有图片填充的图片图层，再运行插件。';

const CONTAINER_TYPES = new Set<string>([
  'FRAME', 'GROUP', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SECTION', 'BOOLEAN_OPERATION'
]);

type PendingRun = {
  token: number;
  page: PageNode;
  epoch: number;
  node: SceneNode;
  sourceName: string;
  imageWidth: number;
  imageHeight: number;
  mode: UnmultMode;
};

let previewVersion = 0;
let pageVersion = 0;
let runSequence = 0;
let pendingRun: PendingRun | undefined;

figma.showUI(__html__, { width: 360, height: 560, themeColors: true });

function visibleFills(node: SceneNode): readonly Paint[] {
  if (node.visible === false) return [];
  return 'fills' in node && Array.isArray(node.fills) ? node.fills.filter(fill => fill.visible !== false) : [];
}

function isPositiveSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1_000_000;
}

function isOnPage(node: BaseNode, page: PageNode): boolean {
  for (let ancestor: BaseNode | null = node; ancestor && !ancestor.removed; ancestor = ancestor.parent) {
    if (ancestor === page) return true;
  }
  return false;
}

/** 源图层在页面坐标中的位置；结果贴在它右侧，不受原容器布局影响。 */
function pageBounds(node: SceneNode): { x: number; y: number; width: number; height: number } {
  const bounds = node.absoluteBoundingBox;
  if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  }
  const [[, , translateX], [, , translateY]] = node.absoluteTransform;
  return { x: translateX, y: translateY, width: node.width, height: node.height };
}

function invalid(reason: UnsupportedReason): SelectionState {
  return { state: 'unsupported', reason, message: unsupportedText[reason] };
}

/** 只检查直接选中的节点本身，不递归组、Frame 或组件的子图层。 */
async function inspectNode(node: SceneNode): Promise<SelectionState> {
  if (CONTAINER_TYPES.has(node.type)) return invalid('container');
  if ('children' in node && node.children.length > 0) return invalid('container');
  if ('isMask' in node && node.isMask) return invalid('masked');
  const fills = visibleFills(node);
  const images = fills.filter((fill): fill is ImagePaint => fill.type === 'IMAGE');
  if (images.length === 0) return invalid('not-image');
  if (images.length > 1 || fills.length > 1) return invalid('multiple-fills');
  const fill = images[0];
  if (!fill.imageHash) return invalid('unreadable');
  try {
    const image = figma.getImageByHash(fill.imageHash);
    if (!image) return invalid('unreadable');
    const bytes = await image.getBytesAsync();
    if (!bytes || bytes.length === 0) return invalid('unreadable');
    const size = await image.getSizeAsync();
    if (!size || !isPositiveSize(size.width) || !isPositiveSize(size.height)) return invalid('unreadable');
    return {
      state: 'ready',
      source: {
        id: node.id,
        name: node.name,
        layerWidth: node.width,
        layerHeight: node.height,
        imageWidth: size.width,
        imageHeight: size.height
      },
      bytes
    };
  } catch (error) {
    console.error('读取图片原始像素失败', error);
    return invalid('unreadable');
  }
}

async function inspectSelection(): Promise<SelectionState> {
  const page = figma.currentPage;
  const selection = [...page.selection];
  if (selection.length === 0) return { state: 'empty', message: EMPTY_TEXT };
  if (selection.length > 1) return invalid('multiple');
  return inspectNode(selection[0]);
}

async function sendSelectionToUI(): Promise<void> {
  const version = ++previewVersion;
  const page = figma.currentPage;
  // dynamic-page: the page selection is not reliable until it is loaded.
  try { await page.loadAsync(); } catch (error) { console.error('加载当前页失败', error); }
  if (version !== previewVersion || page !== figma.currentPage) return;
  const state = await inspectSelection();
  if (version !== previewVersion || page !== figma.currentPage) return;
  figma.ui.postMessage({ type: 'selection', ...state });
}

function postDone(ok: boolean, message: string, extra: Record<string, unknown> = {}): void {
  figma.ui.postMessage({ type: 'done', ok, message, ...extra });
}

/** 用户点击自动判断/黑底/白底：锁定开始页，重新读取完整源图并交给 UI 处理。 */
async function startRun(message: {
  sourceId?: string; mode?: UnmultMode; defringeStrength?: number; rebuildAlpha?: boolean;
}): Promise<void> {
  const mode = message.mode;
  if (mode !== 'auto' && mode !== 'black' && mode !== 'white') {
    postDone(false, '未知的抠图方式，请重新选择自动判断、黑底或白底。');
    return;
  }
  const requestedDefringe = message.defringeStrength ?? 0;
  if (typeof requestedDefringe !== 'number' || !Number.isFinite(requestedDefringe)) {
    postDone(false, '去边强度必须是 0 到 1 之间的有限数值。');
    return;
  }
  const defringeStrength = Math.min(1, Math.max(0, requestedDefringe));
  const rebuildAlpha = message.rebuildAlpha === true;
  const page = figma.currentPage;
  const node = page.selection[0];
  if (!node || node.id !== message.sourceId) {
    postDone(false, '画布选择已变化，请重新选中图片图层后再试。');
    return;
  }
  const state = await inspectNode(node);
  if (state.state !== 'ready' || state.source.id !== message.sourceId) {
    postDone(false, state.state === 'ready' ? '画布选择已变化，请重新选中图片图层后再试。'
      : state.message);
    return;
  }
  if (page !== figma.currentPage) {
    postDone(false, '已切换页面，本次没有开始处理；原图未修改。');
    return;
  }
  const token = ++runSequence;
  pendingRun = {
    token, page, epoch: pageVersion, node,
    sourceName: state.source.name,
    imageWidth: state.source.imageWidth,
    imageHeight: state.source.imageHeight,
    mode
  };
  figma.ui.postMessage({
    type: 'process', token, mode, defringeStrength, rebuildAlpha, source: state.source, bytes: state.bytes
  });
}

/** 结果名称里的底色说明；自动模式会带上实际判出的黑底或白底。 */
function resultModeLabel(mode: UnmultMode, background?: 'black' | 'white'): string {
  if (mode === 'auto') {
    if (background === 'black') return '自动判断·黑底';
    if (background === 'white') return '自动判断·白底';
    return '自动判断';
  }
  return mode === 'black' ? '黑底' : '白底';
}

/** UI 回传透明 PNG：页面未变才创建结果图层。 */
async function applyResult(message: {
  token?: number; width?: number; height?: number; bytes?: Uint8Array;
  background?: 'black' | 'white'; failed?: boolean; message?: string;
}): Promise<void> {
  const run = pendingRun;
  if (!run || message.token !== run.token) {
    postDone(false, '这次处理已经失效，请重新选中图片图层后再试。');
    return;
  }
  if (figma.currentPage !== run.page || pageVersion !== run.epoch) {
    pendingRun = undefined;
    postDone(false, '已切换页面，本批结果不再回贴；原图未修改。');
    return;
  }
  if (message.failed) {
    pendingRun = undefined;
    postDone(false, message.message || '像素处理失败，未生成图层；原图未修改。');
    return;
  }
  if (!isPositiveSize(message.width) || !isPositiveSize(message.height)) {
    pendingRun = undefined;
    postDone(false, '结果尺寸无效，未生成图层；原图未修改。');
    return;
  }
  if (message.width !== run.imageWidth || message.height !== run.imageHeight) {
    pendingRun = undefined;
    postDone(false, '结果尺寸与源图像素尺寸不一致，未生成图层；原图未修改。');
    return;
  }
  const bytes = message.bytes;
  if (!bytes || bytes.length === 0) {
    pendingRun = undefined;
    postDone(false, '没有收到透明图片数据，未生成图层；原图未修改。');
    return;
  }
  if (run.node.removed || !isOnPage(run.node, run.page)) {
    pendingRun = undefined;
    postDone(false, '原图已被删除或移出当前页，未生成图层。');
    return;
  }
  pendingRun = undefined;

  const width = message.width;
  const height = message.height;
  let created: RectangleNode | undefined;
  try {
    const bounds = pageBounds(run.node);
    const image = figma.createImage(bytes);
    created = figma.createRectangle();
    created.resize(width, height);
    created.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }];
    created.name = `${run.sourceName} ${RESULT_SUFFIX}（${resultModeLabel(run.mode, message.background)}）`;
    figma.currentPage.appendChild(created);
    created.x = bounds.x + bounds.width + RESULT_GAP;
    created.y = bounds.y;
    figma.currentPage.selection = [created];
    figma.viewport.scrollAndZoomIntoView([created]);
    figma.notify(`✅ 已生成「${created.name}」，原图未修改。`);
    postDone(true, `✅ 已生成「${created.name}」，尺寸 ${width} × ${height}，位于原图右侧；原图未修改。`,
      { name: created.name, width, height });
  } catch (error) {
    console.error('生成抠图结果失败', error);
    if (created && !created.removed) {
      try { created.remove(); } catch (removeError) { console.error('清理抠图半成品失败', removeError); }
    }
    postDone(false, '生成抠图结果失败，未修改原图；请查看插件控制台。');
  }
}

figma.on('selectionchange', () => { void sendSelectionToUI(); });
figma.on('currentpagechange', () => {
  ++pageVersion;
  // 保留 pendingRun，让晚到的结果得到明确的切页说明；下一次 start 会覆盖它。
  void sendSelectionToUI();
});
void sendSelectionToUI();

figma.ui.onmessage = async (message: PluginMessage) => {
  if (!message) return;
  if (message.type === 'ui-ready') { await sendSelectionToUI(); return; }
  if (message.type === 'start') { await startRun(message); return; }
  if (message.type === 'result') { await applyResult(message); return; }
};
