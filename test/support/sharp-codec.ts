/**
 * 基于 sharp 的编解码：headless 测试里的"浏览器 canvas"替身。
 *
 * 浏览器实现（`src/plugin/browser-codec.ts`）与它是同一个 Codec 接口的两份实现，
 * 所以端到端测试覆盖的是自动模式的整条编排，只把解码/编码换成了 Node 能跑的实现。
 * 这里直接复用 `src/io/image.ts` 的口径，测试与命令行不会各解各的。
 */

import type { Codec } from '../../src/plugin/contract.ts';
import { decodeRgba, encodePng } from '../../src/io/image.ts';

export const sharpCodec: Codec = {
  decode: decodeRgba,
  encodePng,
};
