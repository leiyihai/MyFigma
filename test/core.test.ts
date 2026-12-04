import test from 'node:test';
import assert from 'node:assert/strict';

import { core } from '../src/core/index.ts';
import type { RgbaImage } from '../src/core/types.ts';

function solid(width: number, height: number, rgb: [number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

function paintRect(
  image: RgbaImage,
  x0: number,
  y0: number,
  width: number,
  height: number,
  rgb: [number, number, number],
): void {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      const offset = (y * image.width + x) * 4;
      image.data[offset] = rgb[0];
      image.data[offset + 1] = rgb[1];
      image.data[offset + 2] = rgb[2];
    }
  }
}

function alphaAt(image: RgbaImage, x: number, y: number): number {
  return image.data[(y * image.width + x) * 4 + 3];
}

test('纯色背景的源图：整张蒙版为 0，尺寸不变', () => {
  const source = solid(20, 20, [255, 255, 255]);

  const { image, report } = core(source);

  assert.equal(image.width, 20);
  assert.equal(image.height, 20);
  assert.equal(alphaAt(image, 0, 0), 0);
  assert.equal(alphaAt(image, 10, 10), 0);
  assert.equal(alphaAt(image, 19, 19), 0);
  assert.equal(report.foregroundRatio, 0);
});

test('白底中央黑方块：方块不透明、贴着画布边的背景透明', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 8, 8, 4, 4, [0, 0, 0]);

  const { image, report } = core(source);

  assert.equal(alphaAt(image, 10, 10), 255, '方块内部应不透明');
  assert.equal(alphaAt(image, 8, 8), 255, '方块边缘应不透明');
  assert.equal(alphaAt(image, 7, 10), 0, '方块左侧背景应透明');
  assert.equal(alphaAt(image, 0, 0), 0, '画布角落应透明');
  assert.equal(report.foregroundRatio, 16 / 400);
});

test('黑描边围出的内部白色填充：保持不透明（保洞）', () => {
  const source = solid(24, 24, [255, 255, 255]);
  // 2px 厚的黑描边围出一个 8×8 的内部白色区域，它与画布边框不连通。
  paintRect(source, 6, 6, 10, 10, [0, 0, 0]);
  paintRect(source, 8, 8, 6, 6, [255, 255, 255]);

  const { image } = core(source);

  assert.equal(alphaAt(image, 11, 11), 255, '内部白色填充应不透明');
  assert.equal(alphaAt(image, 6, 6), 255, '描边应不透明');
  assert.equal(alphaAt(image, 0, 0), 0, '外部背景应透明');
});
