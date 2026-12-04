import test from 'node:test';
import assert from 'node:assert/strict';

import { core } from '../src/core/index.ts';
import type { RgbaImage } from '../src/core/types.ts';

/** 20×20 的纯色底图。 */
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

function rgbAt(image: RgbaImage, x: number, y: number): [number, number, number] {
  const offset = (y * image.width + x) * 4;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
}

/** 按覆盖率把前景色混到背景色上，得到源图里那颗"被污染"的边界像素。 */
function blend(foreground: number, background: number, coverage: number): number {
  return Math.round(coverage * foreground + (1 - coverage) * background);
}

/**
 * 造一张"白底 + 中央黑方块 + 左边界被白背景污染一列"的 20×20 图。
 *
 * 方块左边界 x=6 的像素是 50% 黑、50% 白混出来的灰（128），距离背景恰好 1px；
 * 软边 2 时 α=(1-0)/2=0.5 —— 也就是这颗像素真实的覆盖率。
 */
function pollutedSquare(background: number, boundary: number): RgbaImage {
  const source = solid(20, 20, [background, background, background]);
  paintRect(source, 6, 6, 8, 8, [0, 0, 0]);
  paintRect(source, 6, 6, 1, 8, [boundary, boundary, boundary]);
  return source;
}

// 这几条把 d=1 的覆盖率写死在纸上（0.5 / 0.125），所以固定在 erode 0 上算：
// 产品默认的 erode 1 会把 d=1 整圈切掉，那是"切掉污染带"而不是"反算污染色"。
// 产品默认值本身由「默认参数」那条断言与黄金闸门覆盖。

test('去污染：边界像素按 F = (C - (1-α)·B) / α 反算，混进去的白色被拿掉', () => {
  // 黑前景压在白底上、覆盖率 0.5 的像素：C = 0.5·0 + 0.5·255 = 128。
  // 反算应还原出前景色 0；不反算则原样留下 128 的灰边。
  const source = pollutedSquare(255, blend(0, 255, 0.5));

  const { image } = core(source, { erode: 0, softness: 2 });

  assert.equal(alphaAt(image, 6, 10), 128, '覆盖率 0.5 应落地成 α=128（与源图像素对齐）');
  const [r, g, b] = rgbAt(image, 6, 10);
  assert.ok(Math.max(r, g, b) <= 2, `反算后应还原成前景黑，实际 RGB=${r},${g},${b}`);

  const off = core(source, { erode: 0, softness: 2, decontaminate: false }).image;
  assert.deepEqual(rgbAt(off, 6, 10), [128, 128, 128], '关掉去污染时边界像素保留源图的灰');
  assert.equal(alphaAt(off, 6, 10), 128, '去污染只改 RGB，不改 α');
});

test('去污染：反算出负值的像素截断到 0，不靠 Uint8Array 回绕', () => {
  // 覆盖率 0.5 的蒙版 + 几乎纯黑的源像素：(26 - 0.5·255) / 0.5 = -203。
  const source = pollutedSquare(255, 26);

  const { image } = core(source, { erode: 0, softness: 2 });

  assert.deepEqual(rgbAt(image, 6, 10), [0, 0, 0], '负值应截断到 0');
});

test('去污染：反算超过 255 的像素截断到 255，不靠 Uint8Array 回绕', () => {
  // 背景 200、边界像素 255、α=0.5：(255 - 0.5·200) / 0.5 = 310。
  const source = solid(20, 20, [200, 200, 200]);
  paintRect(source, 6, 6, 8, 8, [0, 0, 0]);
  paintRect(source, 6, 6, 1, 8, [255, 255, 255]);

  const { image } = core(source, { erode: 0, softness: 2 });

  assert.equal(alphaAt(image, 6, 10), 128);
  assert.deepEqual(rgbAt(image, 6, 10), [255, 255, 255], '超出 255 应截断到 255（不是 310-256=54）');
});

test('去污染：α 被压到 0 的像素不参与反算，RGB 保持源图', () => {
  // 软边 8 时 d=1 的覆盖率是 0.125，低于 0.15 的下限 → α=0，不能拿它去除。
  const source = pollutedSquare(255, 128);

  const { image } = core(source, { erode: 0, softness: 8 });

  assert.equal(alphaAt(image, 6, 10), 0, 'α=0.125 应被压到 0');
  assert.deepEqual(rgbAt(image, 6, 10), [128, 128, 128], 'α=0 的像素不参与反算');
});

test('去污染：完全不透明的像素 RGB 逐字节不变（本体不被洗色）', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 6, 6, 8, 8, [180, 40, 60]);

  const { image } = core(source);

  let checked = 0;
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    if (image.data[pixel * 4 + 3] !== 255) continue;
    checked += 1;
    for (let channel = 0; channel < 3; channel += 1) {
      assert.equal(
        image.data[pixel * 4 + channel],
        source.data[pixel * 4 + channel],
        `像素 ${pixel} 的通道 ${channel} 被洗色了`,
      );
    }
  }
  assert.ok(checked > 0, '应至少有若干完全不透明的像素');
});

test('去污染：默认开启，显式 true 与不传选项输出字节一致', () => {
  const source = pollutedSquare(255, 128);

  const byDefault = core(source, { erode: 0 }).image;
  const explicitOn = core(source, { erode: 0, decontaminate: true }).image;
  const explicitOff = core(source, { erode: 0, decontaminate: false }).image;

  assert.deepEqual(explicitOn.data, byDefault.data);
  assert.notDeepEqual(explicitOff.data, byDefault.data, '关掉去污染应改变边界像素的 RGB');
});
