import assert from 'node:assert/strict';
import test from 'node:test';
import { invertRGBA } from '../dist/index.js';

test('反相逐通道反转 RGB，保留 Alpha 和输入', () => {
  const input = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 128, 12, 34, 56, 0]);
  const original = Uint8Array.from(input);
  const result = invertRGBA(input, 2, 2);
  assert.deepEqual([...result], [255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 255, 128, 243, 221, 199, 0]);
  assert.deepEqual(Uint8Array.from(input), original);
  assert.deepEqual(invertRGBA(result, 2, 2), original);
});

test('拒绝非法尺寸或错误的 RGBA 字节数', () => {
  assert.throws(() => invertRGBA(new Uint8Array(4), 0, 1), RangeError);
  assert.throws(() => invertRGBA(new Uint8Array(4), 2, 1), RangeError);
});
