const { test } = require('node:test');
const assert = require('node:assert/strict');

const crop = require('../dist/crop.mjs');

const IMAGE = { width: 100, height: 80 };
const RECT = { left: 20, top: 10, width: 400, height: 320 };
const NONE = { left: 0, right: 0, top: 0, bottom: 0 };

test('normalizeMargins 取整、夹取到原图内，并保证至少留下 1 × 1', () => {
  assert.deepEqual(crop.normalizeMargins({ left: 3.7, right: 2.2, top: -4, bottom: 0 }, 10, 8),
    { left: 3, right: 2, top: 0, bottom: 0 });
  assert.deepEqual(crop.normalizeMargins({ left: 8, right: 8, top: 0, bottom: 8 }, 10, 8),
    { left: 8, right: 1, top: 0, bottom: 7 });
  assert.deepEqual(crop.normalizeMargins({}, 10, 8), NONE);
});

test('setCropMargin 只移动一条边，不能越过对边或图片边界', () => {
  const start = { left: 1, right: 2, top: 1, bottom: 1 };
  assert.deepEqual(crop.setCropMargin(start, 'left', 5, 10, 8), { left: 5, right: 2, top: 1, bottom: 1 });
  assert.deepEqual(crop.setCropMargin(start, 'left', 99, 10, 8), { left: 7, right: 2, top: 1, bottom: 1 });
  assert.deepEqual(crop.setCropMargin(start, 'right', -3, 10, 8), { left: 1, right: 0, top: 1, bottom: 1 });
  assert.deepEqual(crop.setCropMargin(start, 'bottom', 99, 10, 8), { left: 1, right: 2, top: 1, bottom: 6 });
});

test('cropKeptSize 与 cropMarginsChanged 反映保留区', () => {
  assert.deepEqual(crop.cropKeptSize(100, 80, { left: 10, right: 20, top: 5, bottom: 5 }),
    { width: 70, height: 70 });
  assert.equal(crop.cropMarginsChanged(NONE), false);
  assert.equal(crop.cropMarginsChanged({ ...NONE, top: 1 }), true);
});

test('cropEdgeAt 在 6 CSS 像素内命中对应的边，中间与图片外不命中', () => {
  assert.equal(crop.cropEdgeAt({ x: 22, y: 100 }, RECT, IMAGE, NONE), 'left');
  assert.equal(crop.cropEdgeAt({ x: 418, y: 100 }, RECT, IMAGE, NONE), 'right');
  assert.equal(crop.cropEdgeAt({ x: 200, y: 12 }, RECT, IMAGE, NONE), 'top');
  assert.equal(crop.cropEdgeAt({ x: 200, y: 328 }, RECT, IMAGE, NONE), 'bottom');
  assert.equal(crop.cropEdgeAt({ x: 200, y: 160 }, RECT, IMAGE, NONE), null);
  assert.equal(crop.cropEdgeAt({ x: 10, y: 100 }, RECT, IMAGE, NONE), null);
});

test('cropEdgeAt 按原图边距定位：左边距 10 px 时线在第 10、11 列之间', () => {
  const margins = { left: 10, right: 20, top: 5, bottom: 5 };
  const left = RECT.left + RECT.width * margins.left / IMAGE.width;
  const right = RECT.left + RECT.width * (IMAGE.width - margins.right) / IMAGE.width;
  assert.equal(crop.cropEdgeAt({ x: left + 2, y: 100 }, RECT, IMAGE, margins), 'left');
  assert.equal(crop.cropEdgeAt({ x: right - 2, y: 100 }, RECT, IMAGE, margins), 'right');
});

test('cropMarginsFromPointer 把指针换算成整数像素边距并夹取', () => {
  const margins = { left: 2, right: 2, top: 1, bottom: 1 };
  // 指针落在原图第 10.4 列：左边距吸附到第 10 条边界。
  assert.deepEqual(
    crop.cropMarginsFromPointer('left', { x: RECT.left + 400 * 10.4 / 100, y: 100 }, RECT, IMAGE, margins),
    { left: 10, right: 2, top: 1, bottom: 1 }
  );
  assert.deepEqual(
    crop.cropMarginsFromPointer('right', { x: RECT.left + 400 * 79.6 / 100, y: 100 }, RECT, IMAGE, margins),
    { left: 2, right: 20, top: 1, bottom: 1 }
  );
  assert.deepEqual(
    crop.cropMarginsFromPointer('left', { x: RECT.left + 999, y: 100 }, RECT, IMAGE, margins),
    { left: 97, right: 2, top: 1, bottom: 1 }
  );
});

test('缩放后的显示矩形仍按原图像素定位，边界像素不多不少', () => {
  const zoomed = { left: 0, top: 0, width: 3200, height: 2560 };
  const margins = { left: 10, right: 0, top: 0, bottom: 0 };
  assert.equal(crop.cropEdgeAt({ x: 320, y: 100 }, zoomed, IMAGE, margins), 'left');
  assert.deepEqual(
    crop.cropMarginsFromPointer('left', { x: 320, y: 100 }, zoomed, IMAGE, margins).left, 10
  );
});
