import type { ExportMeta, NodeKind, NodeSnapshot, SnapshotFill } from './src/generator';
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

type FillInfo = { fill: SnapshotFill | null; imageHash?: string; imageScaleMode?: string };

const INVALID_SELECTION = '请只选一个 Frame';

figma.showUI(__html__, { width: 360, height: 620, themeColors: true });

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function childrenOf(node: SceneNode): SceneNode[] {
  const children = (node as Partial<ChildrenMixin>).children;
  return Array.isArray(children) ? children : [];
}

/** 取第一个可见填充：纯色转快照，图片只留 hash 与缩放模式，其余忽略（#62 处理）。 */
function readFill(node: SceneNode): FillInfo {
  const fills = (node as Partial<GeometryMixin>).fills;
  if (!fills || fills === figma.mixed) return { fill: null };
  for (const paint of fills) {
    if (paint.visible === false) continue;
    if (paint.type === 'SOLID') {
      const { r, g, b } = paint.color;
      return { fill: { type: 'SOLID', color: { r, g, b }, opacity: paint.opacity ?? 1 } };
    }
    if (paint.type === 'IMAGE') {
      return { fill: null, imageHash: paint.imageHash ?? undefined, imageScaleMode: paint.scaleMode };
    }
  }
  return { fill: null };
}

function kindOf(node: SceneNode, imageHash?: string): NodeKind {
  if (node.type === 'FRAME') return 'FRAME';
  if (node.type === 'GROUP') return 'GROUP';
  if (node.type === 'TEXT') return 'TEXT';
  if (imageHash) return 'IMAGE';
  return 'VECTOR';
}

/** 把一个图层拍成快照；坐标相对父图层，几何写死 px。 */
function snapshotNode(node: SceneNode): NodeSnapshot {
  const { fill, imageHash, imageScaleMode } = readFill(node);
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
    children: childrenOf(node).map(child => snapshotNode(child))
  };
  if (imageHash) snapshot.imageHash = imageHash;
  if (imageScaleMode) snapshot.imageScaleMode = imageScaleMode;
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
