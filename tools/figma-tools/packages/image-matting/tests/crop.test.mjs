import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cropToMargins } from '../dist/index.js';

function rgba(width, height) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      data[at] = x + 1;
      data[at + 1] = y + 1;
      data[at + 2] = 200;
      data[at + 3] = 100 + x + y;
    }
  }
  return data;
}

function pixel(data, width, x, y) {
  const at = (y * width + x) * 4;
  return [...data.slice(at, at + 4)];
}

test('裁到保留区：尺寸等于保留区，偏移是保留区左上角', () => {
  const source = rgba(5, 4);
  const cropped = cropToMargins(source, 5, 4, { left: 1, right: 2, top: 1, bottom: 1 });
  assert.equal(cropped.width, 2);
  assert.equal(cropped.height, 2);
  assert.equal(cropped.offsetX, 1);
  assert.equal(cropped.offsetY, 1);
  assert.deepEqual(pixel(cropped.data, 2, 0, 0), [2, 2, 200, 102]);
  assert.deepEqual(pixel(cropped.data, 2, 1, 1), [3, 3, 200, 104]);
});

test('保留原尺寸：框内像素与透明度原位保留，框外 Alpha 为零', () => {
  const source = rgba(4, 3);
  const cropped = cropToMargins(source, 4, 3, { left: 1, right: 1, top: 1, bottom: 0 }, true);
  assert.equal(cropped.width, 4);
  assert.equal(cropped.height, 3);
  assert.equal(cropped.offsetX, 0);
  assert.equal(cropped.offsetY, 0);
  assert.deepEqual(pixel(cropped.data, 4, 1, 1), [2, 2, 200, 102]);
  assert.deepEqual(pixel(cropped.data, 4, 2, 2), [3, 3, 200, 104]);
  for (const [x, y] of [[0, 0], [0, 1], [3, 1], [1, 0], [2, 0]]) {
    assert.equal(pixel(cropped.data, 4, x, y)[3], 0);
  }
});

test('保留区全透明也按所选范围输出，不改成内容包围盒', () => {
  const source = new Uint8Array(3 * 2 * 4);
  const cropped = cropToMargins(source, 3, 2, { left: 1, right: 1, top: 0, bottom: 0 });
  assert.equal(cropped.width, 1);
  assert.equal(cropped.height, 2);
  assert.deepEqual([...cropped.data], [0, 0, 0, 0, 0, 0, 0, 0]);
});

test('非法边距被拒绝：负数、越界、非整数或不足 1×1', () => {
  const source = rgba(3, 3);
  const bad = [
    { left: -1, right: 0, top: 0, bottom: 0 },
    { left: 0, right: 3, top: 0, bottom: 0 },
    { left: 0, right: 0, top: 0, bottom: 0.5 },
    { left: 0, right: 0, top: 1, bottom: 2 }
  ];
  for (const margins of bad) assert.throws(() => cropToMargins(source, 3, 3, margins), RangeError);
});
