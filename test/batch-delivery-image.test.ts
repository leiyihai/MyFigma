import test from 'node:test';
import assert from 'node:assert/strict';

import type { RgbaImage } from '../src/core/types.ts';
import { trimTransparent } from '../src/batch/trim.ts';
import { renderDebugImage } from '../src/batch/debug.ts';

/** 造一张 RGBA 小图，默认全透明。 */
function blank(width: number, height: number): RgbaImage {
  return { data: new Uint8Array(width * height * 4), width, height };
}

function setPixel(image: RgbaImage, x: number, y: number, rgba: [number, number, number, number]): void {
  const offset = (y * image.width + x) * 4;
  image.data[offset] = rgba[0];
  image.data[offset + 1] = rgba[1];
  image.data[offset + 2] = rgba[2];
  image.data[offset + 3] = rgba[3];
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

test('裁边：只保留不透明像素的外接框，四周透明留白被切掉', () => {
  const image = blank(10, 10);
  for (let y = 3; y <= 5; y += 1) {
    for (let x = 2; x <= 4; x += 1) {
      setPixel(image, x, y, [10, 20, 30, 255]);
    }
  }

  const trimmed = trimTransparent(image);

  assert.equal(trimmed.width, 3);
  assert.equal(trimmed.height, 3);
  assert.deepEqual(pixelAt(trimmed, 0, 0), [10, 20, 30, 255], '左上角就是源图 (2,3)');
  assert.deepEqual(pixelAt(trimmed, 2, 2), [10, 20, 30, 255]);
});

test('裁边：半透明边缘也算内容（按 α>0 取外接框）', () => {
  const image = blank(6, 6);
  setPixel(image, 1, 1, [255, 0, 0, 1]);
  setPixel(image, 4, 4, [0, 255, 0, 128]);

  const trimmed = trimTransparent(image);

  assert.equal(trimmed.width, 4);
  assert.equal(trimmed.height, 4);
  assert.equal(pixelAt(trimmed, 0, 0)[3], 1);
  assert.equal(pixelAt(trimmed, 3, 3)[3], 128);
});

test('裁边：全透明图不裁成 0×0，原样返回', () => {
  const image = blank(4, 3);
  const trimmed = trimTransparent(image);

  assert.equal(trimmed.width, 4);
  assert.equal(trimmed.height, 3);
});

test('裁边：主体贴边时尺寸不变', () => {
  const image = blank(4, 4);
  setPixel(image, 0, 0, [0, 0, 0, 255]);
  setPixel(image, 3, 3, [0, 0, 0, 255]);

  const trimmed = trimTransparent(image);

  assert.equal(trimmed.width, 4);
  assert.equal(trimmed.height, 4);
});

/**
 * 造一张"边缘几乎还是背景色"的图：白底、中央 2×2 黑方块，
 * 方块外一圈 α=128 但 RGB 仍是背景白——正是去污染后仍接近背景的形态。
 */
function contaminatedEdgeImage(): RgbaImage {
  const image = blank(10, 10);
  for (let y = 0; y < 10; y += 1) {
    for (let x = 0; x < 10; x += 1) {
      const isSubject = x >= 4 && x <= 5 && y >= 4 && y <= 5;
      const isEdge = x >= 3 && x <= 6 && y >= 3 && y <= 6;
      if (isSubject) setPixel(image, x, y, [0, 0, 0, 255]);
      else if (isEdge) setPixel(image, x, y, [255, 255, 255, 128]);
    }
  }
  return image;
}

test('调试图：把"边缘还像背景色"的像素染红，且不是整张图都红', () => {
  const image = contaminatedEdgeImage();
  const debug = renderDebugImage(image, { r: 255, g: 255, b: 255 });

  assert.equal(debug.width, image.width);
  assert.equal(debug.height, image.height);

  let red = 0;
  for (let y = 0; y < debug.height; y += 1) {
    for (let x = 0; x < debug.width; x += 1) {
      const [r, g, b] = pixelAt(debug, x, y);
      if (r === 255 && g === 0 && b === 0) red += 1;
    }
  }

  assert.ok(red > 0, '低置信度的图必须标出东西');
  assert.ok(red < debug.width * debug.height, '不能整张全红');

  const [cr, cg, cb] = pixelAt(debug, 4, 4);
  assert.notEqual(`${cr},${cg},${cb}`, '255,0,0', '完全不可疑的主体像素不该被染红');

  for (const [x, y] of [
    [0, 0],
    [9, 0],
    [0, 9],
    [9, 9],
  ]) {
    const [r, g, b] = pixelAt(debug, x, y);
    assert.notEqual(`${r},${g},${b}`, '255,0,0', `角 (${x},${y}) 是纯背景，不该红`);
  }
});

test('调试图：同一输入跑两次逐字节一致（确定性）', () => {
  const first = renderDebugImage(contaminatedEdgeImage(), { r: 255, g: 255, b: 255 });
  const second = renderDebugImage(contaminatedEdgeImage(), { r: 255, g: 255, b: 255 });

  assert.deepEqual(first, second);
});

test('调试图：找不到可疑边缘时退而标出可见轮廓，保证不会"全不红"', () => {
  // 硬边：α 只有 0 与 255，没有 0<α<1 的过渡像素，也就没有"可疑边缘"这个候选集。
  const image = blank(8, 8);
  for (let y = 3; y <= 4; y += 1) {
    for (let x = 3; x <= 4; x += 1) setPixel(image, x, y, [0, 0, 0, 255]);
  }

  const debug = renderDebugImage(image, { r: 255, g: 255, b: 255 });
  const redPixels: string[] = [];
  for (let y = 0; y < debug.height; y += 1) {
    for (let x = 0; x < debug.width; x += 1) {
      const [r, g, b] = pixelAt(debug, x, y);
      if (r === 255 && g === 0 && b === 0) redPixels.push(`${x},${y}`);
    }
  }

  assert.ok(redPixels.length > 0, '必须标出东西');
  assert.ok(redPixels.length < 64, '不能整张全红');
});
