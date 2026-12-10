import assert from 'node:assert/strict';
import test from 'node:test';
import { contentBounds, sizeIconToCanvas } from '../dist/index.js';

function icon(width, height, alphaAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set([180, 60, 30, alphaAt(x, y)], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

const bounds = result => contentBounds(result.data, result.width, result.height);
const alpha = (result, x, y) => result.data[(y * result.width + x) * 4 + 3];

test('视觉对齐把满幅方形缩到约一半可见面积，原像素不变', () => {
  const source = icon(16, 16, () => 255);
  const original = source.data.slice();
  const result = sizeIconToCanvas(source, 128, 'normalize');
  assert.deepEqual(bounds(result), { x: 18, y: 18, width: 91, height: 91 });
  assert.deepEqual(source.data, original);
});

test('视觉对齐按可见像素数而非包围盒面积计算，镂空保留', () => {
  const outline = icon(16, 16, (x, y) => x < 2 || x >= 14 || y < 2 || y >= 14 ? 255 : 0);
  const result = sizeIconToCanvas(outline, 128, 'normalize');
  assert.deepEqual(bounds(result), { x: 0, y: 0, width: 128, height: 128 });
  assert.equal(alpha(result, 64, 64), 0);
});

test('细长图标在视觉对齐和等比满幅下均等比碰边，不裁两端', () => {
  const source = icon(12, 24, (x, y) => x >= 4 && x < 8 && y >= 2 && y < 22 ? 200 : 0);
  for (const mode of ['normalize', 'fit']) {
    const result = sizeIconToCanvas(source, 100, mode);
    assert.deepEqual(bounds(result), { x: 40, y: 0, width: 20, height: 100 });
    assert.equal(alpha(result, 50, 0), 200);
    assert.equal(alpha(result, 50, 99), 200);
  }
});

test('等比满幅不缩小已经撑满的方形图标；空图仍为透明方形', () => {
  const source = icon(16, 16, () => 255);
  assert.deepEqual(bounds(sizeIconToCanvas(source, 64, 'fit')), { x: 0, y: 0, width: 64, height: 64 });
  assert.equal(bounds(sizeIconToCanvas(icon(2, 2, () => 10), 64, 'fit')), null);
});
