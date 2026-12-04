import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WHITE_BG_ALPHA_FLOOR,
  WHITE_BG_ERODE,
  WHITE_BG_RING_WIDTH,
  WHITE_BG_SOFTNESS,
  WHITE_BG_TOLERANCE,
  cutoutWhiteBackground,
  estimateWhiteBackground
} from '../dist/index.js';

function solid(width, height, rgb) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data.set([...rgb, 255], index * 4);
  }
  return { data, width, height };
}

function paintRect(image, x0, y0, width, height, rgb) {
  for (let y = y0; y < y0 + height; y += 1) {
    for (let x = x0; x < x0 + width; x += 1) {
      image.data.set(rgb, (y * image.width + x) * 4);
    }
  }
}

function rgbaAt(data, width, x, y) {
  const offset = (y * width + x) * 4;
  return Array.from(data.slice(offset, offset + 4));
}

function alphaAt(data, width, x, y) {
  return data[(y * width + x) * 4 + 3];
}

test('背景估计：最外 3px 环丢弃最暗 25% 后逐通道取均值', () => {
  // 规格固定的常量：环宽 3、逐通道容差 24。
  assert.equal(WHITE_BG_RING_WIDTH, 3);
  assert.equal(WHITE_BG_TOLERANCE, 24);

  // 10 × 10：环是第 0–2 行、第 7–9 行整行，加上第 3–6 行左右各 3 列，共 84 个像素。
  const source = solid(10, 10, [250, 200, 100]);
  // 24 个环像素涂黑：第 0 行 10 个、第 1 行 10 个、第 2 行左侧 4 个。
  paintRect(source, 0, 0, 10, 1, [0, 0, 0]);
  paintRect(source, 0, 1, 10, 1, [0, 0, 0]);
  paintRect(source, 0, 2, 4, 1, [0, 0, 0]);

  // floor(84 × 0.25) = 21 个最暗的环像素被丢掉，剩下 63 个样本是
  // 60 个亮像素加 3 个黑像素，所以期望是 60 × [250, 200, 100] / 63。
  assert.deepEqual(estimateWhiteBackground(source.data, 10, 10), { r: 238, g: 190, b: 95 });
});

test('边框连通：与画布边框连通的白底透明，被围住的内部白块保持不透明', () => {
  // 17 × 17 白底，5–11 是 2px 厚黑环，环内 7–9 是 3 × 3 内部白色（与边框不连通）。
  const source = solid(17, 17, [255, 255, 255]);
  paintRect(source, 5, 5, 7, 7, [0, 0, 0]);
  paintRect(source, 7, 7, 3, 3, [255, 255, 255]);

  const output = cutoutWhiteBackground(source.data, 17, 17);

  assert.deepEqual(rgbaAt(output, 17, 0, 0), [255, 255, 255, 0], '画布角落的白底应透明');
  assert.deepEqual(rgbaAt(output, 17, 3, 8), [255, 255, 255, 0], '黑环与边框之间的白底应透明');
  assert.deepEqual(rgbaAt(output, 17, 8, 8), [255, 255, 255, 255], '被围住的白块应保持不透明与原色');
  // 黑环自身按默认收边 1 处理：d=1 切掉，d=2 是半透明过渡。
  assert.deepEqual(rgbaAt(output, 17, 5, 8), [0, 0, 0, 0]);
  assert.deepEqual(rgbaAt(output, 17, 6, 8), [0, 0, 0, 212]);
});

test('软边：α 由到背景的 chamfer 距离得出，是 0 → 过渡 → 255 的斜坡', () => {
  assert.equal(WHITE_BG_ERODE, 1);
  assert.equal(WHITE_BG_SOFTNESS, 1.2);

  // 9 × 9 白底，2–6 是 5 × 5 黑方块；第 4 行穿过方块中心。
  const source = solid(9, 9, [255, 255, 255]);
  paintRect(source, 2, 2, 5, 5, [0, 0, 0]);

  const output = cutoutWhiteBackground(source.data, 9, 9);

  // d=1 → (1−1)/1.2 = 0；d=2 → 1/1.2 ≈ 0.833 → 字节 212；d=3 → 1 → 255。
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((x) => alphaAt(output, 9, x, 4)), [0, 0, 212, 255, 212, 0]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((y) => alphaAt(output, 9, 4, y)), [0, 0, 212, 255, 212, 0]);
});

test('颜色反解：半透明边缘按 F = (C − (1−α)B) / α 去掉背景色', () => {
  // 同上的方块，把 d=2 的一颗边界像素改成 (200, 100, 50)：
  // α=212/255，B=255 → F = (C − (1−212/255)·255) / (212/255)。
  const source = solid(9, 9, [255, 255, 255]);
  paintRect(source, 2, 2, 5, 5, [0, 0, 0]);
  paintRect(source, 3, 3, 1, 1, [200, 100, 50]);

  const output = cutoutWhiteBackground(source.data, 9, 9);

  assert.deepEqual(rgbaAt(output, 9, 3, 3), [189, 69, 8, 212]);
  assert.deepEqual(rgbaAt(output, 9, 4, 4), [0, 0, 0, 255], 'α=255 的像素原样透传');
  assert.deepEqual(rgbaAt(output, 9, 2, 2), [0, 0, 0, 0], 'α=0 的像素不参与反解');
});

test('输出尺寸：与输入同为 8 位 RGBA，长度不变', () => {
  const source = solid(4, 3, [255, 255, 255]);
  paintRect(source, 1, 1, 1, 1, [10, 20, 30]);

  const output = cutoutWhiteBackground(source.data, 4, 3);

  assert.equal(output.length, 4 * 3 * 4);
  assert.equal(output.length, source.data.length);
  assert.equal(alphaAt(output, 4, 3, 2), 0, '右下角仍是可寻址的画布背景');
  // 中央单像素前景的 d=1，默认收边把它切光；四个邻接像素仍是背景。
  assert.equal(alphaAt(output, 4, 1, 1), 0);
});

test('字节 α 下限：输出里不存在 (0, 0.15) 区间的 α', () => {
  assert.equal(WHITE_BG_ALPHA_FLOOR, 0.15);
  const floorByte = Math.ceil(WHITE_BG_ALPHA_FLOOR * 255); // 39

  const source = solid(9, 9, [255, 255, 255]);
  paintRect(source, 2, 2, 5, 5, [0, 0, 0]);
  const output = cutoutWhiteBackground(source.data, 9, 9);

  for (let pixel = 0; pixel < 9 * 9; pixel += 1) {
    const alpha = output[pixel * 4 + 3];
    assert.ok(alpha === 0 || alpha >= floorByte, `像素 ${pixel} 的 α=${alpha} 落在 (0, 0.15)`);
  }
});

test('非法尺寸与数据长度被拒绝', () => {
  const data = new Uint8ClampedArray(16);
  assert.throws(() => cutoutWhiteBackground(data, 0, 2), /尺寸/);
  assert.throws(() => cutoutWhiteBackground(data, 2.5, 2), /尺寸/);
  assert.throws(() => cutoutWhiteBackground(new Uint8ClampedArray(15), 2, 2), /长度/);
  assert.throws(() => estimateWhiteBackground(data, 0, 2), /尺寸/);
  assert.throws(() => estimateWhiteBackground(new Uint8ClampedArray(15), 2, 2), /长度/);
});
