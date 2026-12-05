import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CONTENT_ALPHA_THRESHOLD, contentBounds, cropToContent } from '../dist/index.js';

function rgba(width, height, pixels) {
  const data = new Uint8Array(width * height * 4);
  for (const [x, y, r, g, b, a] of pixels) {
    const at = (y * width + x) * 4;
    data[at] = r; data[at + 1] = g; data[at + 2] = b; data[at + 3] = a;
  }
  return data;
}

test('content bounds shrink to the pixels above the alpha threshold', () => {
  const data = rgba(4, 4, [
    [1, 1, 255, 0, 0, 255],
    [2, 2, 0, 255, 0, 255]
  ]);
  assert.deepEqual(contentBounds(data, 4, 4), { x: 1, y: 1, width: 2, height: 2 });
});

test('pixels at exactly the threshold do not count as content', () => {
  const atThreshold = rgba(2, 2, [[0, 0, 255, 0, 0, CONTENT_ALPHA_THRESHOLD]]);
  assert.equal(contentBounds(atThreshold, 2, 2), null);
  const above = rgba(2, 2, [[0, 0, 255, 0, 0, CONTENT_ALPHA_THRESHOLD + 1]]);
  assert.deepEqual(contentBounds(above, 2, 2), { x: 0, y: 0, width: 1, height: 1 });
});

test('a fully transparent image has no content bounds', () => {
  const data = rgba(3, 3, [[2, 2, 10, 20, 30, 0]]);
  assert.equal(contentBounds(data, 3, 3), null);
  assert.equal(cropToContent(data, 3, 3), null);
});

test('crop keeps the content pixels and reports the relative offset', () => {
  const data = rgba(4, 4, [
    [1, 1, 255, 0, 0, 255],
    [2, 2, 0, 255, 0, 200],
    [3, 1, 0, 0, 255, 255]
  ]);
  const cropped = cropToContent(data, 4, 4);
  assert.ok(cropped);
  assert.deepEqual(cropped.bounds, { x: 1, y: 1, width: 3, height: 2 });
  assert.equal(cropped.width, 3);
  assert.equal(cropped.height, 2);
  assert.equal(cropped.data.length, 3 * 2 * 4);
  assert.deepEqual([...cropped.data.slice(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...cropped.data.slice((0 * 3 + 2) * 4, (0 * 3 + 2) * 4 + 4)], [0, 0, 255, 255]);
});

test('a custom threshold is honoured', () => {
  const data = rgba(2, 1, [[0, 0, 9, 9, 9, 120], [1, 0, 9, 9, 9, 130]]);
  assert.deepEqual(contentBounds(data, 2, 1, 125), { x: 1, y: 0, width: 1, height: 1 });
});

test('invalid image sizes are rejected', () => {
  assert.throws(() => contentBounds(new Uint8Array(0), 0, 0), RangeError);
  assert.throws(() => contentBounds(new Uint8Array(3), 1, 1), RangeError);
});
