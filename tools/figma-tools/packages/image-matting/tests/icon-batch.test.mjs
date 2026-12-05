import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ICON_TILE_DEFAULT_CORNER_RATIO,
  ICON_TILE_DEFAULT_SIZE,
  ICON_TILE_GAP,
  ICON_TILE_MAX_CORNER_RATIO,
  ICON_TILE_MIN_CORNER_RATIO,
  ICON_TRANSPARENT_RATIO,
  clampIconCornerRatio,
  cropIconToSize,
  montageHasTransparency,
  planSplitLayout
} from '../dist/index.js';

function blank(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function fill(image, rgba) {
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    image.data.set(rgba, pixel * 4);
  }
}

function alphaAt(image, x, y) {
  return image.data[(y * image.width + x) * 4 + 3];
}

function colorless(width, height) {
  return blank(width, height);
}

function box(x, y, width, height) {
  return { x, y, width, height };
}

// ---- 统一尺寸裁切：规则对齐 ArtistToolkit `icon_export.crop_icon` ----

test('统一尺寸常量：默认 128、方形、圆角 0.14 且限制在 1%–50%', () => {
  assert.equal(ICON_TILE_DEFAULT_SIZE, 128);
  assert.equal(ICON_TILE_DEFAULT_CORNER_RATIO, 0.14);
  assert.equal(ICON_TILE_MIN_CORNER_RATIO, 0.01);
  assert.equal(ICON_TILE_MAX_CORNER_RATIO, 0.5);
  assert.equal(ICON_TILE_GAP, 8);
  assert.equal(clampIconCornerRatio(0), 0.01);
  assert.equal(clampIconCornerRatio(0.3), 0.3);
  assert.equal(clampIconCornerRatio(0.9), 0.5);
  assert.equal(clampIconCornerRatio(Number.NaN), 0.14);
});

test('方形裁切：以最小边撑满并放大 1.08 倍后中心裁到指定边长', () => {
  // 200 × 100 的实心图标：纵向撑满 128 后为 276 × 138，中心裁出 128 × 128。
  const icon = blank(200, 100);
  fill(icon, [200, 100, 50, 255]);

  const square = cropIconToSize(icon, 128);
  assert.equal(square.width, 128);
  assert.equal(square.height, 128);
  assert.equal(square.data.length, 128 * 128 * 4);
  assert.equal(alphaAt(square, 0, 0), 255);
  assert.equal(alphaAt(square, 64, 64), 255);

  // 最小边撑满 + 1.08 倍放大：源图最左侧 5px 的窄条落在裁切范围外，
  // 其余透明，于是整张输出都是透明。
  const strip = colorless(200, 100);
  for (let y = 0; y < 100; y += 1) {
    for (let x = 0; x < 5; x += 1) strip.data.set([255, 0, 0, 255], (y * 200 + x) * 4);
  }
  const croppedStrip = cropIconToSize(strip, 128);
  assert.equal(alphaAt(croppedStrip, 0, 64), 0);
  assert.equal(alphaAt(croppedStrip, 64, 64), 0);
});

test('圆形蒙版：四角透明、中心不透明，输出仍是正方形', () => {
  const icon = blank(100, 100);
  fill(icon, [30, 60, 90, 255]);

  const circle = cropIconToSize(icon, 64, 'circle');
  assert.equal(circle.width, 64);
  assert.equal(circle.height, 64);
  for (const [x, y] of [[0, 0], [63, 0], [0, 63], [63, 63]]) {
    assert.equal(alphaAt(circle, x, y), 0, `圆形裁切的角 (${x}, ${y}) 应透明`);
  }
  assert.equal(alphaAt(circle, 32, 32), 255);
  assert.equal(alphaAt(circle, 0, 32), 255);
});

test('圆角蒙版：四角透明、中心不透明，圆角比例改变角的覆盖', () => {
  const icon = blank(100, 100);
  fill(icon, [30, 60, 90, 255]);

  const rounded = cropIconToSize(icon, 64, 'rounded', 0.14);
  assert.equal(rounded.width, 64);
  assert.equal(rounded.height, 64);
  for (const [x, y] of [[0, 0], [63, 0], [0, 63], [63, 63]]) {
    assert.equal(alphaAt(rounded, x, y), 0, `圆角裁切的角 (${x}, ${y}) 应透明`);
  }
  assert.equal(alphaAt(rounded, 32, 32), 255);

  // 比例被夹到下限 1% 时角几乎不切（只切掉极小的角，不是全透明）；
  // 夹到上限 50% 时角完全透明。
  const tiny = cropIconToSize(icon, 64, 'rounded', 0);
  assert.ok(alphaAt(tiny, 0, 0) > 0, '1% 圆角的角应仍有覆盖');
  assert.deepEqual(Array.from(tiny.data), Array.from(cropIconToSize(icon, 64, 'rounded', 0.01).data));
  const half = cropIconToSize(icon, 64, 'rounded', 0.5);
  assert.equal(alphaAt(half, 0, 0), 0);
  assert.deepEqual(Array.from(half.data), Array.from(cropIconToSize(icon, 64, 'rounded', 0.9).data));
});

test('统一尺寸参数边界：非法边长、未知形状与非法像素数据被拒绝', () => {
  const icon = blank(20, 20);
  fill(icon, [255, 255, 255, 255]);
  assert.throws(() => cropIconToSize(icon, 0), RangeError);
  assert.throws(() => cropIconToSize(icon, -8), RangeError);
  assert.throws(() => cropIconToSize(icon, 12.5), RangeError);
  assert.throws(() => cropIconToSize(icon, 128, 'hexagon'), RangeError);
  // 规格只要求方形／圆形／圆角；原比例（original）分支已从核心删除。
  assert.throws(() => cropIconToSize(icon, 128, 'original'), RangeError);
  assert.throws(() => cropIconToSize({ width: 20, height: 20, data: new Uint8ClampedArray(8) }, 128), RangeError);
});

// ---- 批量拆分规划：每张合图各自成块，副本块在散图块右侧 ----

test('批量拆分规划：每张合图的结果块紧贴自己的右侧，多张互不抢列', () => {
  const first = planSplitLayout({
    bounds: { x: 120, y: 80, width: 472, height: 606 },
    icons: [box(5, 7, 40, 30), box(70, 9, 20, 50)]
  });
  assert.deepEqual(first.block, { x: 632, y: 80, width: 90, height: 59 });
  assert.deepEqual(first.scatter, [
    { iconIndex: 0, x: 637, y: 87, width: 40, height: 30 },
    { iconIndex: 1, x: 702, y: 89, width: 20, height: 50 }
  ]);
  assert.equal(first.tiles.length, 0);
  assert.equal(first.tileBlock, undefined);

  const second = planSplitLayout({
    bounds: { x: 700, y: 300, width: 472, height: 606 },
    icons: [box(0, 0, 30, 30)]
  }, { occupied: [first.block] });
  assert.deepEqual(second.block, { x: 1212, y: 300, width: 30, height: 30 });
  assert.deepEqual(second.scatter, [{ iconIndex: 0, x: 1212, y: 300, width: 30, height: 30 }]);
});

test('副本块：整体放在散图块右侧，按原行列关系排成边长为 size 的网格', () => {
  const plan = planSplitLayout({
    bounds: { x: 100, y: 50, width: 200, height: 200 },
    icons: [box(0, 0, 40, 40), box(100, 0, 40, 40), box(0, 100, 40, 40), box(100, 100, 40, 40)]
  }, { tileSize: 128 });

  // 散图块宽 140、高 140；副本块从右侧 40 处开始，顶部与首个图标行对齐。
  assert.deepEqual(plan.block, { x: 340, y: 50, width: 140, height: 140 });
  assert.deepEqual(plan.tileBlock, {
    x: 340 + 140 + 40,
    y: 50,
    width: 2 * (128 + ICON_TILE_GAP) - ICON_TILE_GAP,
    height: 2 * (128 + ICON_TILE_GAP) - ICON_TILE_GAP
  });
  assert.deepEqual(plan.tiles, [
    { iconIndex: 0, row: 0, column: 0, x: 520, y: 50, size: 128 },
    { iconIndex: 1, row: 0, column: 1, x: 520 + 128 + ICON_TILE_GAP, y: 50, size: 128 },
    { iconIndex: 2, row: 1, column: 0, x: 520, y: 50 + 128 + ICON_TILE_GAP, size: 128 },
    { iconIndex: 3, row: 1, column: 1, x: 520 + 128 + ICON_TILE_GAP, y: 50 + 128 + ICON_TILE_GAP, size: 128 }
  ]);
});

test('缩放图层：散图偏移与图层尺寸按 图层/源图 比例换算，副本块跟随缩放后的散图块', () => {
  // 图层 472 × 606 显示的是别的像素尺寸的源图时，散图必须落在画布上合图的相对位置，
  // 而不是按源图像素直接写页坐标。这里用 0.5 / 2 两个方向不同的比例验证。
  const plan = planSplitLayout({
    bounds: { x: 120, y: 80, width: 472, height: 606 },
    icons: [box(5, 7, 40, 30), box(70, 9, 20, 50)]
  }, { scaleX: 0.5, scaleY: 2, tileSize: 128 });

  // 结果块仍紧贴图层右边；块宽高是缩放后的内容范围。
  assert.deepEqual(plan.block, { x: 632, y: 80, width: 45, height: 118 });
  assert.deepEqual(plan.scatter, [
    { iconIndex: 0, x: 632 + 2.5, y: 80 + 14, width: 20, height: 60 },
    { iconIndex: 1, x: 632 + 35, y: 80 + 18, width: 10, height: 100 }
  ]);
  // 副本块从缩放后的散图块右侧开始，顶部对齐首行图标（minY 也乘 scaleY）。
  assert.deepEqual(plan.tileBlock, {
    x: 632 + 45 + 40,
    y: 80 + 7 * 2,
    width: 2 * (128 + ICON_TILE_GAP) - ICON_TILE_GAP,
    height: 128
  });
  // 排成网格的副本边长是用户设定的统一尺寸，不随图层缩放变化。
  assert.equal(plan.tiles[0].size, 128);
  assert.equal(plan.tiles[0].x, plan.tileBlock.x);
  assert.equal(plan.tiles[0].y, plan.tileBlock.y);

  // 缩放为 1（省略）时与既有行为逐字节一致。
  const plain = planSplitLayout({
    bounds: { x: 120, y: 80, width: 472, height: 606 },
    icons: [box(5, 7, 40, 30), box(70, 9, 20, 50)]
  }, { scaleX: 1, scaleY: 1 });
  assert.deepEqual(plain.block, { x: 632, y: 80, width: 90, height: 59 });
  assert.deepEqual(plain.scatter, [
    { iconIndex: 0, x: 637, y: 87, width: 40, height: 30 },
    { iconIndex: 1, x: 702, y: 89, width: 20, height: 50 }
  ]);

  for (const scaleX of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => planSplitLayout({ bounds: { x: 0, y: 0, width: 100, height: 100 }, icons: [] }, { scaleX }),
      RangeError,
      String(scaleX)
    );
  }
});

test('结果块避让：与已占用的同批结果块重叠时整体下移，散图与副本保持对齐', () => {
  const plan = planSplitLayout({
    bounds: { x: 120, y: 80, width: 472, height: 606 },
    icons: [box(0, 0, 30, 30)]
  }, {
    tileSize: 128,
    occupied: [{ x: 632, y: 80, width: 30, height: 30 }]
  });

  // 原位置会被已占用块盖住：整块下移到 80 + 30 + 40 = 150。
  assert.deepEqual(plan.block, { x: 632, y: 150, width: 30, height: 30 });
  assert.deepEqual(plan.scatter, [{ iconIndex: 0, x: 632, y: 150, width: 30, height: 30 }]);
  assert.deepEqual(plan.tileBlock, { x: 632 + 30 + 40, y: 150, width: 128, height: 128 });
  assert.deepEqual(plan.tiles, [{ iconIndex: 0, row: 0, column: 0, x: 702, y: 150, size: 128 }]);
});

// ---- 已有透明区域：跳过抠图直接拆分 ----

test('已有透明区域：alpha<10 占比达到 5% 的合图不再抠图', () => {
  assert.equal(ICON_TRANSPARENT_RATIO, 0.05);

  const opaque = blank(20, 20);
  fill(opaque, [255, 255, 255, 255]);
  assert.equal(montageHasTransparency(opaque.data, opaque.width, opaque.height), false);

  // 20 / 400 = 5%，刚好达到阈值。
  const exact = blank(20, 20);
  fill(exact, [255, 255, 255, 255]);
  for (let index = 0; index < 20; index += 1) {
    exact.data[index * 4 + 3] = 9;
  }
  assert.equal(montageHasTransparency(exact.data, exact.width, exact.height), true);

  // 19 / 400 = 4.75%，不足阈值；alpha = 10 也不算透明像素。
  const under = blank(20, 20);
  fill(under, [255, 255, 255, 255]);
  for (let index = 0; index < 19; index += 1) {
    under.data[index * 4 + 3] = 0;
  }
  under.data[19 * 4 + 3] = 10;
  assert.equal(montageHasTransparency(under.data, under.width, under.height), false);
});
