/**
 * 测试用的假宿主：内存里的图层表 + 图片字节表。
 *
 * 它实现与 `src/plugin/contract.ts` 相同的 Host 接口，所以 headless 端到端测试
 * 跑的是线上同一条 `runAutoMode`，只是把 Figma 换成了这张表。
 */

import type { Host, LayerSnapshot, PaintSnapshot } from '../../src/plugin/contract.ts';
import { MANUAL_PARAMS_STORAGE_KEY } from '../../src/plugin/manual.ts';

export type FakeLayer = {
  id: string;
  name: string;
  type: string;
  /** 画布尺寸与坐标：自动模式承诺不碰这些，测试会逐个断言。 */
  width: number;
  height: number;
  x: number;
  y: number;
  cornerRadius: number;
  fills: Array<PaintSnapshot & { imageHash?: string | null }>;
};

/** 选区的默认形状：一个 1024 见方的图片图层，其余字段按需覆盖。 */
export function imageLayer(overrides: Partial<FakeLayer> = {}): FakeLayer {
  return {
    id: '1:1',
    name: '图标 A',
    type: 'RECTANGLE',
    width: 1024,
    height: 1024,
    x: 0,
    y: 0,
    cornerRadius: 0,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'hash-a' }],
    ...overrides,
  };
}

/** 把 imageHash 挂上字节：测试里字节内容就是哈希字符串，方便假编解码查表。 */
export function wireImages(hashes: string[]): Map<string, Uint8Array> {
  return new Map(hashes.map((hash) => [hash, new TextEncoder().encode(hash)]));
}

export type FakeHost = Host & {
  layers: FakeLayer[];
  selection: string[];
  created: Array<{ hash: string; bytes: Uint8Array }>;
  replaced: Array<{ layerId: string; paintIndex: number; imageHash: string }>;
  reads: string[];
  /** 与 `figma.clientStorage` 对应：在同一个 Map 上"关掉再打开"就能验持久化。 */
  stored: Map<string, unknown>;
};

/**
 * 建一个假宿主。
 *
 * `selection` 默认是全部图层；想模拟"部分选中"就传 `selectionIds`。
 * `stored` 是参数持久化的内存替身：多个宿主共用同一个 Map 就等于"关掉插件再打开"。
 * 所有写操作只改 `fills` 里的 `imageHash`，绝不碰几何量——与真实适配层的承诺一致。
 */
export function createFakeHost(
  layers: FakeLayer[],
  images: Map<string, Uint8Array>,
  selectionIds?: string[],
  stored: Map<string, unknown> = new Map(),
): FakeHost {
  const created: Array<{ hash: string; bytes: Uint8Array }> = [];
  const replaced: Array<{ layerId: string; paintIndex: number; imageHash: string }> = [];
  const reads: string[] = [];
  let counter = 0;

  return {
    layers,
    selection: selectionIds ?? layers.map((layer) => layer.id),
    created,
    replaced,
    reads,
    stored,
    getSelection(): LayerSnapshot[] {
      return layers
        .filter((layer) => (selectionIds ?? layers.map((candidate) => candidate.id)).includes(layer.id))
        .map((layer) => ({
          id: layer.id,
          name: layer.name,
          type: layer.type,
          width: layer.width,
          height: layer.height,
          fills: layer.fills,
        }));
    },
    async readImageBytes(imageHash: string): Promise<Uint8Array> {
      reads.push(imageHash);
      const bytes = images.get(imageHash);
      if (!bytes) throw new Error(`图片已失效：${imageHash}`);
      return bytes;
    },
    async createImage(bytes: Uint8Array): Promise<string> {
      counter += 1;
      const hash = `created:${counter}`;
      created.push({ hash, bytes });
      return hash;
    },
    async replaceImageFill(layerId: string, paintIndex: number, imageHash: string): Promise<void> {
      const layer = layers.find((candidate) => candidate.id === layerId);
      if (!layer) throw new Error(`图层不存在：${layerId}`);
      const paint = layer.fills[paintIndex];
      if (!paint) throw new Error(`填充不存在：${paintIndex}`);
      paint.imageHash = imageHash;
      replaced.push({ layerId, paintIndex, imageHash });
    },
    storage: {
      async load() {
        return stored.get(MANUAL_PARAMS_STORAGE_KEY);
      },
      async save(value) {
        // clientStorage 会做一次序列化：这里也克隆，避免测试共享引用掩盖问题。
        stored.set(MANUAL_PARAMS_STORAGE_KEY, JSON.parse(JSON.stringify(value)));
      },
    },
  };
}
