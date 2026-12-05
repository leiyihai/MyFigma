import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ICON_ALPHA_THRESHOLD,
  ICON_GAP_MIN_WIDTH,
  ICON_GAP_PEAK_RATIO,
  ICON_GAP_PROMINENCE_RATIO,
  ICON_MIN_MAX_RATIO,
  ICON_MIN_PIXELS,
  ICON_SPLIT_MIN_EDGE,
  cropIcon,
  isUniformWhiteBackground,
  segmentIconMontage
} from '../dist/index.js';

function blank(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function fill(image, rgb, alpha = 255) {
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    image.data.set([...rgb, alpha], pixel * 4);
  }
}

function paintRect(image, x0, y0, width, height, alpha = 255) {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      const offset = (y * image.width + x) * 4;
      image.data.set([200, 100, 50, alpha], offset);
    }
  }
}

function box(x, y, width, height) {
  return { x, y, width, height };
}

function paintPixel(image, x, y, rgba) {
  image.data.set(rgba, (y * image.width + x) * 4);
}

test('阈值常量与规格一致', () => {
  assert.equal(ICON_ALPHA_THRESHOLD, 10);
  assert.equal(ICON_MIN_PIXELS, 500);
  assert.equal(ICON_MIN_MAX_RATIO, 0.02);
  assert.equal(ICON_SPLIT_MIN_EDGE, 300);
  assert.equal(ICON_GAP_PEAK_RATIO, 0.02);
  assert.equal(ICON_GAP_PROMINENCE_RATIO, 0.1);
  assert.equal(ICON_GAP_MIN_WIDTH, 2);
});

test('连通域：alpha>10 的 4 邻接块各成一个紧贴内容的外接框', () => {
  // 两块 25 × 20 = 500 px 的实心块，只有对角相邻：4 邻接应拆成两块，8 邻接会连成一块。
  const image = blank(60, 50);
  paintRect(image, 5, 5, 25, 20);
  paintRect(image, 30, 25, 25, 20);

  assert.deepEqual(segmentIconMontage(image.data, image.width, image.height), [
    box(5, 5, 25, 20),
    box(30, 25, 25, 20)
  ]);
});

test('碎块过滤：小于 500 px 或不足最大块 2% 的连通域都丢弃', () => {
  // 最大块 200 × 200 = 40000 px → 2% = 800 px。
  // 28 × 28 = 784 px 的块超过 500 但不足 2%，应丢；10 × 10 = 100 px 也丢。
  const image = blank(260, 210);
  paintRect(image, 0, 0, 200, 200);
  paintRect(image, 220, 0, 28, 28);
  paintRect(image, 220, 60, 10, 10);

  assert.deepEqual(segmentIconMontage(image.data, image.width, image.height), [
    box(0, 0, 200, 200)
  ]);
});

test('超大块白缝：宽或高 > 300 时按列投影的贯穿缝再切分', () => {
  // 两块 180 × 180 的图标由一条 20 × 2 的横线连成一个连通块，外接框 380 × 180。
  // 中间 20 列只有横线的 2 个前景像素（≤ 最忙列 180 的 2%），应作为贯穿白缝切开；
  // 切开后两块的紧贴内容外接框各自带上连接线残留，但已经是两个独立图标。
  const image = blank(400, 200);
  paintRect(image, 10, 10, 180, 180);
  paintRect(image, 210, 10, 180, 180);
  paintRect(image, 190, 99, 20, 2);

  assert.deepEqual(segmentIconMontage(image.data, image.width, image.height), [
    box(10, 10, 189, 180),
    box(199, 10, 191, 180)
  ]);
});

test('重叠合并：两个连通块的外接框交叠时合并成一个，不重复输出', () => {
  // A 是「上边 + 左边」的 L，B 是「右边 + 下边」的 L；两块像素不相连，
  // 但外接框 (10,10)-(149,99) 与 (10,50)-(149,169) 交叠，应合并为一个 (10,10)-(149,169)。
  const image = blank(160, 180);
  paintRect(image, 10, 10, 140, 20);
  paintRect(image, 10, 30, 20, 70);
  paintRect(image, 130, 50, 20, 100);
  paintRect(image, 10, 150, 140, 20);

  assert.deepEqual(segmentIconMontage(image.data, image.width, image.height), [
    box(10, 10, 140, 160)
  ]);
});

test('行优先排序：以框中心聚类成行，行内从左到右，不受框高差影响', () => {
  // 第一行三块 y 起点 10/18/15、第二行 112/108/115；按中心聚类后
  // 顺序应是上排左→右、再下排左→右，而不是按左上角 y 逐块排。
  const image = blank(270, 170);
  paintRect(image, 10, 10, 40, 40);
  paintRect(image, 110, 18, 40, 40);
  paintRect(image, 210, 15, 40, 40);
  paintRect(image, 10, 112, 40, 40);
  paintRect(image, 110, 108, 40, 40);
  paintRect(image, 210, 115, 40, 40);

  assert.deepEqual(segmentIconMontage(image.data, image.width, image.height), [
    box(10, 10, 40, 40),
    box(110, 18, 40, 40),
    box(210, 15, 40, 40),
    box(10, 112, 40, 40),
    box(110, 108, 40, 40),
    box(210, 115, 40, 40)
  ]);
});

test('外接框裁剪：按框原样裁出源像素，不缩放、不统一尺寸', () => {
  const image = blank(8, 6);
  for (let y = 0; y < 6; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      paintPixel(image, x, y, [x * 20, y * 30, x + y, 255]);
    }
  }

  const cropped = cropIcon(image.data, image.width, image.height, box(2, 1, 3, 4));

  assert.equal(cropped.width, 3);
  assert.equal(cropped.height, 4);
  assert.equal(cropped.data.length, 3 * 4 * 4);
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 3; x += 1) {
      const sourceOffset = ((1 + y) * 8 + (2 + x)) * 4;
      const targetOffset = (y * 3 + x) * 4;
      assert.deepEqual(
        Array.from(cropped.data.slice(targetOffset, targetOffset + 4)),
        Array.from(image.data.slice(sourceOffset, sourceOffset + 4)),
        `裁剪后 (${x}, ${y}) 应等于源图 (${2 + x}, ${1 + y})`
      );
    }
  }

  assert.throws(() => cropIcon(image.data, 8, 6, box(7, 0, 3, 1)), RangeError);
  assert.throws(() => cropIcon(image.data, 8, 6, box(0, 0, 0, 1)), RangeError);
});

test('白底检测：纯白底可用，灰底、亮度不均白底与彩色底都判为非均匀白底', () => {
  // 20 × 20 纯白底，中央 10 × 10 的图标不碰最外 3px 环：边框仍是均匀白色。
  const white = blank(20, 20);
  fill(white, [255, 255, 255]);
  paintRect(white, 5, 5, 10, 10);
  assert.equal(isUniformWhiteBackground(white.data, white.width, white.height), true);

  // 浅灰 200 不够白。
  const gray = blank(20, 20);
  fill(gray, [200, 200, 200]);
  assert.equal(isUniformWhiteBackground(gray.data, gray.width, gray.height), false);

  // 一半 255、一半 160 的白底：仍有亮部，但边框各处色差过大，不是均匀白底。
  const uneven = blank(20, 20);
  for (let y = 0; y < 20; y += 1) {
    for (let x = 0; x < 20; x += 1) {
      const value = x < 10 ? 255 : 160;
      paintPixel(uneven, x, y, [value, value, value, 255]);
    }
  }
  assert.equal(isUniformWhiteBackground(uneven.data, uneven.width, uneven.height), false);

  // 偏黄的白底：蓝通道明显不足，不能当纯白底。
  const tinted = blank(20, 20);
  fill(tinted, [255, 255, 180]);
  assert.equal(isUniformWhiteBackground(tinted.data, tinted.width, tinted.height), false);
});

