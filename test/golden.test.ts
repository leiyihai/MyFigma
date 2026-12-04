import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { core } from '../src/core/index.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { readRgba } from './support/images.ts';
import { assertMetric, binaryIoU } from './support/metrics.ts';

/**
 * 黄金样例：源图是白底黑描边图标，主体内部有一整块白色填充。
 * "正常图"的 alpha 是这条流水线要逼近的答案。
 */
const SOURCE_PATH = fileURLToPath(
  new URL('../fixtures/corpus/原图/内部有白色填充.png', import.meta.url),
);
const NORMAL_PATH = fileURLToPath(
  new URL('../fixtures/corpus/正常图/内部有白色填充.png', import.meta.url),
);

/** 主体内部白色填充区里的一个点；源图在此为纯白，正常图 alpha=255。 */
const INTERIOR_PROBE = { x: 500, y: 500 };

let source: RgbaImage;
let normal: RgbaImage;

before(async () => {
  [source, normal] = await Promise.all([readRgba(SOURCE_PATH), readRgba(NORMAL_PATH)]);
});

function alphaAt(image: RgbaImage, x: number, y: number): number {
  return image.data[(y * image.width + x) * 4 + 3];
}

function pixelAt(image: RgbaImage, x: number, y: number): [number, number, number, number] {
  const offset = (y * image.width + x) * 4;
  return [
    image.data[offset],
    image.data[offset + 1],
    image.data[offset + 2],
    image.data[offset + 3],
  ];
}

test('黄金样例：四角 α=0，内部白色填充 α=255，尺寸与源图一致', () => {
  const { image } = core(source);

  assert.equal(image.width, source.width);
  assert.equal(image.height, source.height);

  const corners = [
    { x: 0, y: 0 },
    { x: image.width - 1, y: 0 },
    { x: 0, y: image.height - 1 },
    { x: image.width - 1, y: image.height - 1 },
  ];
  for (const { x, y } of corners) {
    assert.equal(alphaAt(image, x, y), 0, `画布角 (${x},${y}) 应透明`);
  }

  assert.deepEqual(pixelAt(normal, INTERIOR_PROBE.x, INTERIOR_PROBE.y), [255, 255, 255, 255]);
  assert.equal(
    alphaAt(image, INTERIOR_PROBE.x, INTERIOR_PROBE.y),
    255,
    `内部白色填充 (${INTERIOR_PROBE.x},${INTERIOR_PROBE.y}) 应保持不透明（保洞）`,
  );
});

test('黄金样例：与正常图的二值蒙版 IoU ≥ 0.95', () => {
  const { image } = core(source);

  const iou = binaryIoU(image, normal);
  assertMetric('IoU', iou, { atLeast: 0.95 });
});

test('核心是确定性的：同一输入连跑两次，输出字节完全一致', () => {
  const first = core(source);
  const second = core(source);

  assert.deepEqual(second.image.data, first.image.data);
  assert.deepEqual(second.report, first.report);
});
