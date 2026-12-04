/**
 * Figma 宿主适配层：把对 `figma` 对象的调用收成 `Host` 接口。
 *
 * 这一层只做三件事：把选中节点拍成快照、读图片字节、创建图片并原地换 image fill。
 * 算法与产品判断都不在这里；`runAutoMode` 拿到的是接口，测试里换成假宿主即可。
 *
 * 注意：`figma` 对象从参数传进来，不在模块顶层 import——这个文件可以在 Node 里被
 * 加载与检查（虽然它只有被真实插件调用时才会真正跑）。
 */

import type { Host, LayerSnapshot, PaintSnapshot } from './contract.ts';
import { MANUAL_PARAMS_STORAGE_KEY } from './manual.ts';

/** Figma 的 Paint：这里只声明自动模式用到的字段，其余原样保留（写回时整个对象展开）。 */
export type FigmaPaint = {
  type: string;
  visible?: boolean;
  imageHash?: string | null;
  [key: string]: unknown;
};

/** 节点快照的最小形状。`fills` 可能是 `figma.mixed`（symbol），用 unknown 接住。 */
export type FigmaNode = {
  readonly id: string;
  name: string;
  type: string;
  width: number;
  height: number;
  fills?: unknown;
};

export type FigmaImage = {
  readonly hash: string;
  getBytesAsync(): Promise<Uint8Array>;
};

/** 插件主线程实际用到的 Figma API 子集。 */
export type FigmaApi = {
  currentPage: { readonly selection: readonly FigmaNode[] };
  getImageByHash(hash: string): FigmaImage | null;
  createImage(bytes: Uint8Array): FigmaImage;
  clientStorage: {
    getAsync(key: string): Promise<unknown>;
    setAsync(key: string, value: unknown): Promise<void>;
  };
  ui: {
    postMessage(message: unknown): void;
    onmessage: ((message: unknown) => void) | null;
  };
  notify?(message: string, options?: { timeout?: number }): void;
};

function snapshotPaint(paint: FigmaPaint): PaintSnapshot {
  return {
    type: paint.type,
    visible: paint.visible,
    imageHash: typeof paint.imageHash === 'string' ? paint.imageHash : null,
  };
}

function snapshot(node: FigmaNode): LayerSnapshot {
  // `figma.mixed` 不是数组（也不是 undefined）：读不出统一填充时传 null，让纯逻辑跳过。
  // 没有 fills 属性的节点（分组、画板容器等）按"没有填充"处理。
  const fills =
    node.fills === undefined || node.fills === null
      ? []
      : Array.isArray(node.fills)
        ? (node.fills as FigmaPaint[]).map(snapshotPaint)
        : null;
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    width: node.width,
    height: node.height,
    fills,
  };
}

/**
 * 建一个 Figma 宿主。
 *
 * `getSelection` 时缓存节点引用：写回只需要这些节点，不必再按 id 反查——
 * 在 `documentAccess: "dynamic-page"` 下同步的 `getNodeById` 本来也不可用，
 * 而选区里的节点一定已经加载。
 */
export function createFigmaHost(figma: FigmaApi): Host {
  const nodes = new Map<string, FigmaNode>();

  function nodeById(id: string): FigmaNode {
    const node = nodes.get(id);
    if (!node) throw new Error(`找不到图层：${id}`);
    return node;
  }

  return {
    getSelection() {
      nodes.clear();
      return figma.currentPage.selection.map((node) => {
        nodes.set(node.id, node);
        return snapshot(node);
      });
    },

    async readImageBytes(imageHash) {
      const image = figma.getImageByHash(imageHash);
      if (!image) throw new Error(`找不到图片字节：${imageHash}`);
      return image.getBytesAsync();
    },

    async createImage(bytes) {
      return figma.createImage(bytes).hash;
    },

    /**
     * 只改目标 paint 的 `imageHash`，其它属性（scaleMode、变换、滤镜、可见性）原样保留。
     * 节点尺寸、坐标、圆角、效果、层级一个都不碰——这是"原地换背景"的全部秘密。
     */
    async replaceImageFill(layerId, paintIndex, imageHash) {
      const node = nodeById(layerId);
      if (!Array.isArray(node.fills)) {
        throw new Error(`图层 ${layerId} 的填充读不出来（mixed）`);
      }
      const fills = node.fills as FigmaPaint[];
      const target = fills[paintIndex];
      if (!target) throw new Error(`图层 ${layerId} 没有第 ${paintIndex} 个填充`);

      const next = fills.map((paint, index) =>
        index === paintIndex ? { ...paint, imageHash } : paint,
      );
      // Figma 的 fills 是整体赋值；只替换这一项，其余保持引用与内容不变。
      (node as { fills: readonly FigmaPaint[] }).fills = next;
    },

    /**
     * 手动模式的参数存 `figma.clientStorage`：关掉插件再打开仍然是上次的值。
     *
     * 只存一个键（见 `MANUAL_PARAMS_STORAGE_KEY`），值是可 JSON 序列化的纯对象；
     * 归一化与兜底在 `manual.ts`，这里不做任何解释。
     */
    storage: {
      async load() {
        return figma.clientStorage.getAsync(MANUAL_PARAMS_STORAGE_KEY);
      },
      async save(value) {
        await figma.clientStorage.setAsync(MANUAL_PARAMS_STORAGE_KEY, value);
      },
    },
  };
}
