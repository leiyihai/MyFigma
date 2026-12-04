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

  // 这一组量的是软边本身的形状（最外一圈是过渡像素），固定在 erode 0 上量；
  // 产品默认的 erode 1 会把这圈切掉，见「默认参数」那条。
  const { image, report } = core(source, { erode: 0 });

  assert.equal(alphaAt(image, 10, 10), 255, '方块内部应不透明');
  // 软边落在最外一圈：边界像素是半透明的过渡像素（见「软边」那组测试），
  // 但它仍然算"不透明的一侧"——往里一个像素必须是满的。
  assert.ok(alphaAt(image, 8, 8) > 127, '方块边缘应仍然算不透明（软边里是过渡像素）');
  assert.equal(alphaAt(image, 9, 9), 255, '往里一个像素应完全不透明');
  assert.equal(alphaAt(image, 7, 10), 0, '方块左侧背景应透明');
  assert.equal(alphaAt(image, 0, 0), 0, '画布角落应透明');
  assert.equal(report.foregroundRatio, 16 / 400);
});

/** 沿一行从左往右数：进入方块时 0<α<1 的连续像素数，即这一侧的软边过渡带宽度。 */
function transitionWidth(image: RgbaImage, y: number, fromX: number): number {
  let width = 0;
  for (let x = fromX; x < image.width; x += 1) {
    const alpha = alphaAt(image, x, y);
    if (alpha === 255) break;
    if (alpha > 0) width += 1;
    else break;
  }
  return width;
}

test('软边：方块边界是 0<α<255 的过渡像素，过渡带 1–2px', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 6, 6, 8, 8, [0, 0, 0]);

  const { image } = core(source, { erode: 0 });

  const edge = alphaAt(image, 6, 10);
  assert.ok(edge > 0 && edge < 255, `边界像素应是半透明，实际 α=${edge}`);
  assert.equal(alphaAt(image, 7, 10), 255, '往里一个像素应完全不透明');
  assert.equal(alphaAt(image, 5, 10), 0, '方块外应是纯背景');

  const band = transitionWidth(image, 10, 6);
  assert.ok(band >= 1 && band <= 2, `过渡带应在 1–2px，实际 ${band}px`);
});

test('软边：α 小于 0.15 的像素被压到 0，输出里不存在 (0, 0.15) 的 α', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 6, 6, 8, 8, [0, 0, 0]);

  // 软边 8px 时，d=1 的边界像素算出来只有 0.125，正好落在要压掉的那个区间。
  const { image } = core(source, { erode: 0, softness: 8 });

  assert.equal(alphaAt(image, 6, 10), 0, 'α=0.125 应被压到 0');
  assert.ok(alphaAt(image, 7, 10) > 0, 'α=0.25 应保留');

  const floorByte = Math.ceil(0.15 * 255);
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    const alpha = image.data[pixel * 4 + 3];
    assert.ok(alpha === 0 || alpha >= floorByte, `像素 ${pixel} 的 α=${alpha} 落在 (0, 0.15)`);
  }
});

test('收边：erode 2 把不透明区向内切 2px，第 3 像素起才重新可见', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 5, 5, 10, 10, [0, 0, 0]);

  const { image } = core(source, { erode: 2 });

  assert.equal(alphaAt(image, 5, 10), 0, 'd=1 应被切掉');
  assert.equal(alphaAt(image, 6, 10), 0, 'd=2 应被切掉');
  assert.ok(alphaAt(image, 7, 10) > 0, 'd=3 应重新出现覆盖度');
  assert.equal(alphaAt(image, 8, 10), 255, 'd=4 应恢复完全不透明');
});

test('收边：0.5 步进有实际效果，erode 1 又把 d=1 切干净', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 6, 6, 8, 8, [0, 0, 0]);

  const none = alphaAt(core(source, { erode: 0 }).image, 6, 10);
  const half = alphaAt(core(source, { erode: 0.5 }).image, 6, 10);
  const one = alphaAt(core(source, { erode: 1 }).image, 6, 10);

  assert.ok(half < none, `erode 0.5 应减弱边界覆盖度：${half} 应小于 ${none}`);
  assert.ok(half > 0, `erode 0.5 不应把边界切光，实际 α=${half}`);
  assert.equal(one, 0, 'erode 1 应把 d=1 切干净');
});

test('收边量以源图像素为单位：同一收边值在大图和小图上切掉同样多的像素', () => {
  // 两张图只是分辨率不同：收边 6 都切掉 6 个源图像素，不做任何按尺寸的缩放。
  const big = solid(40, 40, [255, 255, 255]);
  paintRect(big, 6, 6, 28, 28, [0, 0, 0]);
  const small = solid(20, 20, [255, 255, 255]);
  paintRect(small, 3, 3, 14, 14, [0, 0, 0]);

  const bigEroded = core(big, { erode: 6 }).image;
  const smallEroded = core(small, { erode: 6 }).image;

  // 大图：边界在 x=6（d=1），d=6 是 x=11，d=7 是 x=12。
  assert.equal(alphaAt(bigEroded, 11, 20), 0, '大图 d=6 应被切掉');
  assert.ok(alphaAt(bigEroded, 12, 20) > 0, '大图 d=7 应恢复覆盖度');
  // 小图：边界在 x=3（d=1），d=6 是 x=8，d=7 是 x=9。
  assert.equal(alphaAt(smallEroded, 8, 10), 0, '小图 d=6 应被切掉');
  assert.ok(alphaAt(smallEroded, 9, 10) > 0, '小图 d=7 应恢复覆盖度');
});

test('核心拒收负收边：这是调用方错误，不静默夹取', () => {
  const source = solid(20, 20, [255, 255, 255]);

  assert.throws(() => core(source, { erode: -1 }), RangeError);
});

test('默认参数：不传选项等价于 erode 1 + softness 1.2，erode 0 会切得不一样', () => {
  const source = solid(20, 20, [255, 255, 255]);
  paintRect(source, 6, 6, 8, 8, [0, 0, 0]);

  const base = core(source).image.data;

  assert.deepEqual(core(source, { erode: 1 }).image.data, base);
  assert.deepEqual(core(source, { softness: 1.2 }).image.data, base);
  assert.deepEqual(core(source, { erode: 1, softness: 1.2 }).image.data, base);
  assert.notDeepEqual(core(source, { erode: 0 }).image.data, base);
});

test('泛洪种子取自整个采样环：最外一圈略暗的边框仍能抠出背景，不会整图不透明', () => {
  // 白底，但整圈最外 1 像素是 220 灰：比纯白暗 35 级，超出容差 24。
  // 种子只取最外 1 像素时一个都过不了检验，泛洪整片不启动，foregroundRatio 会是 1.0。
  const source = solid(40, 40, [255, 255, 255]);
  paintRect(source, 0, 0, 40, 1, [220, 220, 220]);
  paintRect(source, 0, 39, 40, 1, [220, 220, 220]);
  paintRect(source, 0, 0, 1, 40, [220, 220, 220]);
  paintRect(source, 39, 0, 1, 40, [220, 220, 220]);
  paintRect(source, 18, 18, 4, 4, [0, 0, 0]);

  const { image, report } = core(source, { erode: 0 });

  assert.equal(report.supported, true, '220 灰的边框仍是浅色背景');
  assert.equal(alphaAt(image, 5, 5), 0, '边框以内的白底必须被认成背景（透明）');
  assert.equal(alphaAt(image, 20, 20), 255, '中央主体必须不透明');
  assert.ok(
    report.foregroundRatio < 0.2,
    `背景应被整片抠掉，foregroundRatio 不该接近 1：实际 ${report.foregroundRatio}`,
  );
});

test('黑描边围出的内部白色填充：保持不透明（保洞）', () => {
  const source = solid(24, 24, [255, 255, 255]);
  // 2px 厚的黑描边围出一个 8×8 的内部白色区域，它与画布边框不连通。
  paintRect(source, 6, 6, 10, 10, [0, 0, 0]);
  paintRect(source, 8, 8, 6, 6, [255, 255, 255]);

  const { image } = core(source, { erode: 0 });

  assert.equal(alphaAt(image, 11, 11), 255, '内部白色填充应不透明');
  // 同上：最外一圈是软边过渡像素，往里一像素才是满的 255。
  assert.ok(alphaAt(image, 6, 6) > 127, '描边应仍然算不透明（软边里是过渡像素）');
  assert.equal(alphaAt(image, 7, 7), 255, '描边往里一像素应完全不透明');
  assert.equal(alphaAt(image, 0, 0), 0, '外部背景应透明');
});
