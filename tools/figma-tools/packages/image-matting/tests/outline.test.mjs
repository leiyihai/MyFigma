import assert from 'node:assert/strict';
import test from 'node:test';
import { outlineRGBA, parseOutlineOptions } from '../dist/index.js';

const stroke = { thickness: 1, color: '#00FF00', opacity: 50 };
const pixel = (result, x, y) => [...result.data.subarray((y * result.width + x) * 4, (y * result.width + x + 1) * 4)];

test('全不透明图片仍只按粗细扩边，保留原图与软边', () => {
  const original = [255, 0, 0, 255];
  const input = Uint8Array.from(original);
  const result = outlineRGBA(input, 1, 1, stroke);
  assert.equal(result.kind, 'image');
  assert.deepEqual([result.width, result.height], [3, 3]);
  assert.deepEqual(pixel(result, 1, 1), original);
  assert.deepEqual(pixel(result, 1, 0), [0, 255, 0, 128]);
  assert.deepEqual(pixel(result, 0, 0), [0, 255, 0, 75]);
  assert.deepEqual([...input], original);
});

test('透明孔洞也向内长出外描边，透明边足够时不扩尺寸、不裁边', () => {
  const input = new Uint8Array(11 * 11 * 4);
  for (let y = 2; y <= 8; y++) for (let x = 2; x <= 8; x++) {
    if (x === 2 || y === 2 || x === 8 || y === 8) input[(y * 11 + x) * 4 + 3] = 255;
  }
  const result = outlineRGBA(input, 11, 11, { ...stroke, opacity: 100 });
  assert.deepEqual([result.width, result.height], [11, 11]);
  assert.deepEqual(pixel(result, 2, 5), [0, 0, 0, 255]);
  assert.deepEqual(pixel(result, 1, 5), [0, 255, 0, 255]);
  assert.deepEqual(pixel(result, 3, 5), [0, 255, 0, 255]);
  assert.deepEqual(pixel(result, 5, 5), [0, 0, 0, 0]);
});

test('半透明轮廓在描边上方合成，半透明内部像素保持不变', () => {
  const input = new Uint8Array(3 * 3 * 4);
  for (let i = 0; i < input.length; i += 4) input.set([255, 0, 0, 128], i);
  const result = outlineRGBA(input, 3, 3, stroke);
  assert.deepEqual([result.width, result.height], [7, 7]);
  assert.deepEqual(pixel(result, 3, 3), [255, 0, 0, 128]);
  assert.deepEqual(pixel(result, 3, 2), [170, 85, 0, 192]);
});

test('透明图单侧贴边也对称扩边，描边外留一圈透明像素', () => {
  const input = new Uint8Array(9 * 9 * 4);
  input.set([255, 0, 0, 255], (4 * 9 + 8) * 4);
  const result = outlineRGBA(input, 9, 9, { ...stroke, thickness: 2 });
  assert.deepEqual([result.width, result.height], [15, 15]);
  assert.deepEqual(pixel(result, 11, 7), [255, 0, 0, 255]);
  assert.deepEqual(pixel(result, 13, 7), [0, 255, 0, 128]);
  for (let i = 0; i < 15; i++) {
    for (const [x, y] of [[0, i], [14, i], [i, 0], [i, 14]]) {
      assert.equal(pixel(result, x, y)[3], 0);
    }
  }
});

test('完全透明和 0% 描边不产出图片，越界参数不接受', () => {
  assert.deepEqual(outlineRGBA(new Uint8Array(4), 1, 1, stroke), { kind: 'empty' });
  assert.deepEqual(outlineRGBA(Uint8Array.of(0, 0, 0, 255), 1, 1, { ...stroke, opacity: 0 }), { kind: 'invisible' });
  assert.equal(parseOutlineOptions({ ...stroke, thickness: 65 }), null);
  assert.equal(parseOutlineOptions({ ...stroke, color: '#FFF' }), null);
});
