/**
 * 基于 sharp 的编解码：headless 测试里的"浏览器 canvas"替身。
 *
 * 浏览器实现（`src/plugin/browser-codec.ts`）与它是同一个 Codec 接口的两份实现，
 * 所以端到端测试覆盖的是自动模式的整条编排，只把解码/编码换成了 Node 能跑的实现。
 */

import sharp from 'sharp';

import type { Codec } from '../../src/plugin/contract.ts';
import type { RgbaImage } from '../../src/core/types.ts';

export const sharpCodec: Codec = {
  async decode(bytes: Uint8Array): Promise<RgbaImage> {
    const { data, info } = await sharp(bytes, { failOn: 'error' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data: new Uint8Array(data), width: info.width, height: info.height };
  },

  async encodePng(image: RgbaImage): Promise<Uint8Array> {
    const buffer = await sharp(image.data, {
      raw: { width: image.width, height: image.height, channels: 4 },
    })
      .png()
      .toBuffer();
    return new Uint8Array(buffer);
  },
};
