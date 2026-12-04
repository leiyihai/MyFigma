import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { core } from '../src/core/index.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { readRgba } from './support/images.ts';
import { assertMetric, binaryIoU } from './support/metrics.ts';

/**
 * 「不想要描边、需要往里切掉黑边的.png」的期望收边量，单位是**源图像素**。
 *
 * 这张源图是 1774×887，图标自带的黑描边按到背景边界的距离场量是 12px
 * （源图亮度 <60 的像素铺满 d=1..12）。「正常图」的不透明边界也正好在 d≈12，
 * 也就是"把描边切干净"等价于收边 12。实测与「正常图」的二值 IoU：0.9971。
 */
const EXPECTED_ERODE = 12;

/** 中间态收边：只切掉描边外半圈，用来证明收边是连续旋钮而不是开关。实测 IoU 0.9626。 */
const INTERMEDIATE_ERODE = 6;

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BALLS = '不想要描边、需要往里切掉黑边的.png';
const SOURCE_PATH = path.join(ROOT, 'fixtures/corpus/原图', BALLS);
const NORMAL_PATH = path.join(ROOT, 'fixtures/corpus/正常图', BALLS);
const CORPUS_DIR = path.join(ROOT, 'fixtures/corpus/原图');

/** 源图亮度低于这个值的像素算"黑描边"（正常图的边界带上亮度是 2–50）。 */
const STROKE_LUMA = 60;

/** α 下限：低于 0.15 的覆盖度在输出里被压到 0。 */
const ALPHA_FLOOR_BYTE = Math.ceil(0.15 * 255);

let source: RgbaImage;
let normal: RgbaImage;

before(async () => {
  [source, normal] = await Promise.all([readRgba(SOURCE_PATH), readRgba(NORMAL_PATH)]);
});

function alphaAt(image: RgbaImage, pixel: number): number {
  return image.data[pixel * 4 + 3];
}

function lumaAt(image: RgbaImage, pixel: number): number {
  return (
    0.299 * image.data[pixel * 4] +
    0.587 * image.data[pixel * 4 + 1] +
    0.114 * image.data[pixel * 4 + 2]
  );
}

/** 一行里进入主体时 0<α<255 的连续像素数：软边过渡带的宽度。 */
function transitionWidth(image: RgbaImage, y: number, fromX: number): number {
  let started = false;
  let width = 0;
  for (let x = fromX; x < image.width; x += 1) {
    const alpha = alphaAt(image, y * image.width + x);
    if (alpha === 255) break;
    if (alpha === 0) {
      if (started) break;
      continue;
    }
    started = true;
    width += 1;
  }
  return width;
}

test('「不想要描边」：收边 12 后黑描边完全消失、不出缺口，与「正常图」IoU ≥ 0.99', () => {
  const { image } = core(source, { erode: EXPECTED_ERODE });

  assertMetric('IoU', binaryIoU(image, normal), { atLeast: 0.99 });

  let strokeLeft = 0;
  let missing = 0;
  let opaqueExpected = 0;
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    const mine = alphaAt(image, pixel) > 127;
    const expected = alphaAt(normal, pixel) > 127;
    if (expected) opaqueExpected += 1;
    if (mine && !expected && lumaAt(source, pixel) < STROKE_LUMA) strokeLeft += 1;
    if (!mine && expected) missing += 1;
  }

  assert.equal(strokeLeft, 0, `收边 12 后仍有 ${strokeLeft} 个黑描边像素留在轮廓外`);
  assert.ok(
    missing <= opaqueExpected * 0.001,
    `球体轮廓塌陷：正常图有 ${missing} / ${opaqueExpected} 个不透明像素被切掉了`,
  );
});

test('「不想要描边」：收边 6 是中间态（IoU 0.95–0.98），说明收边是旋钮不是开关', () => {
  const { image } = core(source, { erode: INTERMEDIATE_ERODE });

  const iou = binaryIoU(image, normal);
  assertMetric('IoU', iou, { atLeast: 0.95 });
  assertMetric('IoU', iou, { atMost: 0.98 });
});

test('「不想要描边」：边界过渡带 1–2px（默认参数）', () => {
  const { image } = core(source);

  const band = transitionWidth(image, 512, 100);
  assert.ok(band >= 1 && band <= 2, `左球 y=512 处的过渡带是 ${band}px，应在 1–2px`);
});

test('「不想要描边」：同一收边值跑两次，输出字节完全一致', () => {
  const first = core(source, { erode: EXPECTED_ERODE }).image.data;
  const second = core(source, { erode: EXPECTED_ERODE }).image.data;

  assert.deepEqual(second, first);
});

test('语料：每张图都有 0<α<1 的过渡像素，且 α 分布不含 (0, 0.15)', async () => {
  const files = (await readdir(CORPUS_DIR)).filter((file) => file.toLowerCase().endsWith('.png'));
  assert.equal(files.length, 7, `语料应有 7 张原图，实际 ${files.length} 张`);

  for (const file of files) {
    const src = await readRgba(path.join(CORPUS_DIR, file));
    const { image } = core(src);

    let transition = 0;
    let floored = 0;
    for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
      const alpha = alphaAt(image, pixel);
      if (alpha > 0) {
        if (alpha < 255) transition += 1;
        if (alpha < ALPHA_FLOOR_BYTE) floored += 1;
      }
    }

    assert.ok(transition > 0, `${file}：输出里没有 0<α<1 的过渡像素`);
    assert.equal(floored, 0, `${file}：有 ${floored} 个像素的 α 落在 (0, 0.15)`);
  }
});
