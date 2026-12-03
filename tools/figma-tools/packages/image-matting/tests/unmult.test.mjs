import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unmultRGBA } from '../dist/index.js';

function imageOf(width, height, pixels) {
  const data = new Uint8ClampedArray(width * height * 4);
  pixels.forEach((pixel, index) => data.set(pixel, index * 4));
  return { width, height, data };
}

function pixelsOf(result) {
  return Array.from({ length: result.length / 4 }, (_value, index) => Array.from(result.slice(index * 4, index * 4 + 4)));
}

test('black mode unmixes a fixed black-background sample', () => {
  const source = imageOf(2, 2, [
    [0, 0, 0, 255], [255, 51, 51, 255],
    [128, 0, 0, 255], [10, 20, 30, 255]
  ]);
  const result = unmultRGBA(source.data, 2, 2, { mode: 'black' });
  assert.deepEqual(pixelsOf(result), [
    [0, 0, 0, 0], [255, 51, 51, 255],
    [255, 0, 0, 128], [85, 170, 255, 30]
  ]);
});

test('white mode unmixes a fixed white-background sample', () => {
  const source = imageOf(2, 2, [
    [255, 255, 255, 255], [76, 76, 76, 255],
    [250, 250, 250, 255], [0, 0, 0, 255]
  ]);
  const result = unmultRGBA(source.data, 2, 2, { mode: 'white' });
  assert.deepEqual(pixelsOf(result), [
    [0, 0, 0, 0], [0, 0, 0, 179],
    [0, 0, 0, 5], [0, 0, 0, 255]
  ]);
});

test('a fully opaque input ignores its own alpha and derives it from the background', () => {
  // Every pixel has alpha 255, so UnMult must estimate alpha from RGB instead
  // of returning the image unchanged.
  const source = imageOf(2, 2, [
    [128, 128, 128, 255], [1, 1, 1, 255],
    [255, 255, 255, 255], [0, 0, 0, 255]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 2, 2, { mode: 'white' })), [
    [0, 0, 0, 127], [0, 0, 0, 254],
    [0, 0, 0, 0], [0, 0, 0, 255]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 2, 2, { mode: 'black' })), [
    [255, 255, 255, 128], [0, 0, 0, 1],
    [255, 255, 255, 255], [0, 0, 0, 0]
  ]);
});

test('a partially transparent input keeps its alpha and unmixes every pixel', () => {
  // One pixel at alpha 254 is enough to switch the whole image to "use input alpha".
  const black = imageOf(2, 2, [
    [64, 0, 0, 128], [0, 0, 0, 1],
    [0, 0, 0, 254], [200, 100, 0, 255]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(black.data, 2, 2, { mode: 'black' })), [
    [128, 0, 0, 128], [0, 0, 0, 1],
    [0, 0, 0, 254], [200, 100, 0, 255]
  ]);
  const white = imageOf(2, 2, [
    [255, 0, 0, 128], [0, 0, 0, 1],
    [76, 76, 76, 254], [255, 255, 255, 255]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(white.data, 2, 2, { mode: 'white' })), [
    [255, 0, 0, 128], [0, 0, 0, 1],
    [75, 75, 75, 254], [255, 255, 255, 255]
  ]);
});

test('alpha equal to 1/255 discards the recovered colour', () => {
  // alpha = 1 is not greater than the 1/255 threshold, so colour becomes 0.
  const source = imageOf(1, 2, [
    [255, 255, 255, 1], [128, 64, 32, 1]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 1, 2, { mode: 'black' })), [
    [0, 0, 0, 1], [0, 0, 0, 1]
  ]);
});

test('quantisation rounds exact halves to even, not away from zero', () => {
  // 42.5, 76.5 and 110.5 are exact float32 halves: numpy rounds them down to
  // the even neighbour. Math.round would produce 43, 77 and 111 instead.
  const black = imageOf(2, 2, [
    [6, 1, 0, 255], [12, 2, 0, 255],
    [10, 7, 0, 255], [2, 1, 0, 255]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(black.data, 2, 2, { mode: 'black' })), [
    [255, 42, 0, 6], [255, 42, 0, 12],
    [255, 178, 0, 10], [255, 128, 0, 2]
  ]);
  const white = imageOf(2, 2, [
    [3, 45, 3, 255], [5, 80, 5, 255],
    [5, 30, 5, 255], [15, 119, 15, 255]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(white.data, 2, 2, { mode: 'white' })), [
    [0, 42, 0, 252], [0, 76, 0, 250],
    [0, 26, 0, 250], [0, 110, 0, 240]
  ]);
});

test('the output keeps the source pixel dimensions', () => {
  const source = imageOf(3, 2, [
    [0, 0, 0, 255], [10, 10, 10, 255], [20, 20, 20, 255],
    [30, 30, 30, 255], [40, 40, 40, 255], [50, 50, 50, 255]
  ]);
  const result = unmultRGBA(source.data, 3, 2, { mode: 'black' });
  assert.equal(result.length, 3 * 2 * 4);
  assert.equal(result.length, source.data.length);
});

test('invalid sizes, data lengths, modes and reserved options are rejected', () => {
  const data = new Uint8ClampedArray(16);
  assert.throws(() => unmultRGBA(data, 2, 2, { mode: 'auto' }), /未知模式/);
  assert.throws(() => unmultRGBA(data, 0, 2, { mode: 'black' }), /尺寸/);
  assert.throws(() => unmultRGBA(data, 2.5, 2, { mode: 'black' }), /尺寸/);
  assert.throws(() => unmultRGBA(new Uint8ClampedArray(15), 2, 2, { mode: 'black' }), /长度/);
  assert.throws(() => unmultRGBA(data, 2, 2, { mode: 'black', defringeStrength: Number.NaN }), /去边强度/);
  assert.throws(() => unmultRGBA(data, 2, 2, { mode: 'black', defringeStrength: 0.5 }), /暂不支持去边/);
  assert.throws(() => unmultRGBA(data, 2, 2, { mode: 'black', rebuildAlpha: true }), /暂不支持重建 Alpha/);
});
