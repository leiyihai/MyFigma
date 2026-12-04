/**
 * 插件的两个注入缝（seam）：宿主与编解码。
 *
 * 插件主线程没有 DOM，只有 `figma` 对象；解码/编码必须发生在 UI iframe 里。
 * 把这两件事都收成接口后，自动模式的编排就能脱离 Figma 与浏览器测试：
 * 测试注入假宿主 + 基于 sharp 的编解码，跑的是与线上同一条代码路径。
 *
 * 这个文件只有类型，没有实现；`src/core/` 不 import 它，核心继续零依赖。
 */

import type { RgbaImage } from '../core/types.ts';

/** 编解码缝：字节 → RGBA + 宽高；RGBA + 宽高 → PNG 字节。 */
export type Codec = {
  decode(bytes: Uint8Array): Promise<RgbaImage>;
  encodePng(image: RgbaImage): Promise<Uint8Array>;
};

/** 图层的填充快照：只保留"是不是图片、可不可见、图片哈希"三件事。 */
export type PaintSnapshot = {
  /** Figma 的 Paint.type：`IMAGE` / `SOLID` / `GRADIENT_LINEAR` … */
  type: string;
  /** 缺省视为可见；`false` 的图片填充不该被处理。 */
  visible?: boolean;
  imageHash?: string | null;
};

/**
 * 图层快照：只包含自动模式做决定需要的信息。
 *
 * `width`/`height` 是图层在画布上的尺寸，不是图片像素尺寸——两者都可能超过
 * Figma 的 4096 上限，所以两处都要检查（见 `auto.ts`）。
 */
export type LayerSnapshot = {
  id: string;
  name: string;
  type: string;
  width: number;
  height: number;
  /** `null` 表示 `node.fills` 是 `figma.mixed`，读不出统一数组。 */
  fills: readonly PaintSnapshot[] | null;
};

/** 参数持久化缝：插件里是 `figma.clientStorage`，测试里是内存表。 */
export type HostStorage = {
  /** 读上次保存的值；从未保存过时返回 undefined。 */
  load(): Promise<unknown>;
  /** 保存一次（值必须可 JSON 序列化）。 */
  save(value: unknown): Promise<void>;
};

/**
 * 宿主缝：两种模式用到的全部 Figma 能力。
 *
 * 写回只改 image paint 的 `imageHash`，不动节点的尺寸、坐标、圆角、效果与层级——
 * 这也是"原地换 fill"的承诺能成立的原因。
 */
export type Host = {
  getSelection(): readonly LayerSnapshot[] | Promise<readonly LayerSnapshot[]>;
  readImageBytes(imageHash: string): Promise<Uint8Array>;
  createImage(bytes: Uint8Array): Promise<string>;
  replaceImageFill(layerId: string, paintIndex: number, imageHash: string): Promise<void>;
  /** 手动模式参数的持久化（自动模式不用）。 */
  storage: HostStorage;
};
