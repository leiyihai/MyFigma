import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateBackground, unmultRGBA } from '../dist/index.js';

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

test('invalid sizes, data lengths, modes and defringe values are rejected', () => {
  const data = new Uint8ClampedArray(16);
  assert.throws(() => unmultRGBA(data, 2, 2, { mode: 'auto' }), /未知模式/);
  assert.throws(() => unmultRGBA(data, 0, 2, { mode: 'black' }), /尺寸/);
  assert.throws(() => unmultRGBA(data, 2.5, 2, { mode: 'black' }), /尺寸/);
  assert.throws(() => unmultRGBA(new Uint8ClampedArray(15), 2, 2, { mode: 'black' }), /长度/);
  assert.throws(() => unmultRGBA(data, 2, 2, { mode: 'black', defringeStrength: Number.NaN }), /去边强度/);
  assert.throws(() => unmultRGBA(data, 2, 2, { mode: 'black', defringeStrength: Infinity }), /去边强度/);
});

test('auto background returns black, white and unknown from the sampled edge bands', () => {
  const centre = (width, height, border, middle) => {
    const pixels = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inside = x >= 5 && x < width - 5 && y >= 5 && y < height - 5;
        pixels.push([...(inside ? middle : border), 255]);
      }
    }
    return imageOf(width, height, pixels);
  };

  // Only the outer 5px bands are sampled, so a 12 × 12 black frame with a
  // bright 2 px centre still reads as a black background.
  const blackFrame = centre(12, 12, [0, 0, 0], [255, 255, 255]);
  assert.equal(estimateBackground(blackFrame.data, 12, 12), 'black');
  const whiteFrame = centre(12, 12, [255, 255, 255], [0, 0, 0]);
  assert.equal(estimateBackground(whiteFrame.data, 12, 12), 'white');

  // When both row and column bands cover the whole image (<= 10px), every pixel
  // is sampled, and a mid-tone image cannot be classified.
  const midTone = imageOf(6, 6, Array.from({ length: 36 }, () => [128, 128, 128, 255]));
  assert.equal(estimateBackground(midTone.data, 6, 6), 'unknown');

  // Alpha does not participate in the background estimate.
  const transparent = imageOf(6, 6, Array.from({ length: 36 }, (_value, index) => [0, 0, 0, index * 7]));
  assert.equal(estimateBackground(transparent.data, 6, 6), 'black');
});

test('auto background follows the 32/255 and 223/255 thresholds', () => {
  const uniform = value => imageOf(6, 6, Array.from({ length: 36 }, () => [value, value, value, 255])).data;
  // Expected values come from numpy `estimate_background` in ArtistToolkit:
  // 32/255 itself is not below the black threshold, and float32 mean of 223
  // rounds just above 223/255.
  assert.equal(estimateBackground(uniform(31), 6, 6), 'black');
  assert.equal(estimateBackground(uniform(32), 6, 6), 'unknown');
  assert.equal(estimateBackground(uniform(33), 6, 6), 'unknown');
  assert.equal(estimateBackground(uniform(222), 6, 6), 'unknown');
  assert.equal(estimateBackground(uniform(223), 6, 6), 'white');
  assert.equal(estimateBackground(uniform(224), 6, 6), 'white');
});

test('defringe blends semi-transparent edges by strength without changing alpha', () => {
  // Three identical rows form a red → half-transparent red → transparent blue
  // edge. Only the 0.02 < alpha < 0.98 pixels move; alpha never changes.
  const source = imageOf(3, 3, [
    [255, 0, 0, 255], [128, 0, 0, 128], [0, 0, 64, 64],
    [255, 0, 0, 255], [128, 0, 0, 128], [0, 0, 64, 64],
    [255, 0, 0, 255], [128, 0, 0, 128], [0, 0, 64, 64]
  ]);
  const baseline = pixelsOf(unmultRGBA(source.data, 3, 3, { mode: 'black' }));
  assert.deepEqual(baseline, [
    [255, 0, 0, 255], [255, 0, 0, 128], [0, 0, 255, 64],
    [255, 0, 0, 255], [255, 0, 0, 128], [0, 0, 255, 64],
    [255, 0, 0, 255], [255, 0, 0, 128], [0, 0, 255, 64]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 3, 3, { mode: 'black', defringeStrength: 0 })), baseline);
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 3, 3, { mode: 'black', defringeStrength: 0.5 })), [
    [255, 0, 0, 255], [237, 0, 18, 128], [64, 0, 191, 64],
    [255, 0, 0, 255], [237, 0, 18, 128], [64, 0, 191, 64],
    [255, 0, 0, 255], [237, 0, 18, 128], [64, 0, 191, 64]
  ]);
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 3, 3, { mode: 'black', defringeStrength: 1 })), [
    [255, 0, 0, 255], [218, 0, 37, 128], [128, 0, 128, 64],
    [255, 0, 0, 255], [218, 0, 37, 128], [128, 0, 128, 64],
    [255, 0, 0, 255], [218, 0, 37, 128], [128, 0, 128, 64]
  ]);
  // Strength is clamped to 1, matching the ArtistToolkit kernel.
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 3, 3, { mode: 'black', defringeStrength: 2 })), [
    [255, 0, 0, 255], [218, 0, 37, 128], [128, 0, 128, 64],
    [255, 0, 0, 255], [218, 0, 37, 128], [128, 0, 128, 64],
    [255, 0, 0, 255], [218, 0, 37, 128], [128, 0, 128, 64]
  ]);
  assert.equal(unmultRGBA(source.data, 3, 3, { mode: 'black', defringeStrength: 0.5 }).length, source.data.length);
});

test('rebuilding alpha ignores the input alpha and re-derives it from the background', () => {
  const source = imageOf(2, 2, [
    [64, 0, 0, 128], [0, 0, 0, 128],
    [200, 100, 0, 255], [10, 20, 30, 255]
  ]);
  // One non-opaque pixel switches the default path to keeping the input alpha.
  assert.deepEqual(pixelsOf(unmultRGBA(source.data, 2, 2, { mode: 'black' })), [
    [128, 0, 0, 128], [0, 0, 0, 128],
    [200, 100, 0, 255], [10, 20, 30, 255]
  ]);
  const rebuilt = unmultRGBA(source.data, 2, 2, { mode: 'black', rebuildAlpha: true });
  assert.deepEqual(pixelsOf(rebuilt), [
    [255, 0, 0, 64], [0, 0, 0, 0],
    [255, 128, 0, 200], [85, 170, 255, 30]
  ]);
  assert.equal(rebuilt.length, source.data.length);
});
