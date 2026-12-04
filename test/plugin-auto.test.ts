import test from 'node:test';
import assert from 'node:assert/strict';

import { runAutoMode, restoreApplied } from '../src/plugin/auto.ts';
import type { Codec, LayerSnapshot } from '../src/plugin/contract.ts';
import type { RgbaImage } from '../src/core/types.ts';

/** 白底 + 中央黑方块：核心会判为可自动处理。 */
function iconImage(size = 40, block = 10): RgbaImage {
  const data = new Uint8Array(size * size * 4).fill(255);
  const start = Math.floor((size - block) / 2);
  for (let y = start; y < start + block; y += 1) {
    for (let x = start; x < start + block; x += 1) {
      const offset = (y * size + x) * 4;
      data[offset] = 0;
      data[offset + 1] = 0;
      data[offset + 2] = 0;
    }
  }
  return { data, width: size, height: size };
}

/** 深色背景：核心判不支持，插件必须保持原样。 */
function darkImage(size = 20): RgbaImage {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = 20;
    data[i * 4 + 1] = 20;
    data[i * 4 + 2] = 20;
    data[i * 4 + 3] = 255;
  }
  return { data, width: size, height: size };
}

/**
 * 假编解码：把 imageHash 当文件名，直接查表拿 RGBA；编码结果带尺寸前缀，
 * 方便断言"写回去的是处理后的图，而不是原字节"。
 */
function tableCodec(images: Map<string, RgbaImage>): Codec & { encoded: RgbaImage[] } {
  const encoded: RgbaImage[] = [];
  return {
    encoded,
    async decode(bytes: Uint8Array) {
      const key = new TextDecoder().decode(bytes);
      const image = images.get(key);
      if (!image) throw new Error(`unknown image ${key}`);
      return image;
    },
    async encodePng(image: RgbaImage) {
      encoded.push(image);
      const alphaSum = image.data.reduce((sum, value, index) => (index % 4 === 3 ? sum + value : sum), 0);
      return new TextEncoder().encode(`PNG:${image.width}x${image.height}:${alphaSum}`);
    },
  };
}

type FakeLayer = {
  id: string;
  name: string;
  type: string;
  width: number;
  height: number;
  fills: Array<{ type: string; visible?: boolean; imageHash?: string | null }>;
};

function imageLayer(overrides: Partial<FakeLayer> = {}): FakeLayer {
  return {
    id: '1:1',
    name: '图标 A',
    type: 'RECTANGLE',
    width: 40,
    height: 40,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'hash-a' }],
    ...overrides,
  };
}

/** 假宿主：记录每次读字节与写 fill，图层几何量原样保存供断言。 */
function fakeHost(layers: FakeLayer[], images: Map<string, Uint8Array>) {
  const created: Array<{ hash: string; bytes: Uint8Array }> = [];
  const replaced: Array<{ layerId: string; paintIndex: number; imageHash: string }> = [];
  let counter = 0;
  const host = {
    created,
    replaced,
    layers,
    selection: layers.map((layer) => layer.id),
    getSelection(): LayerSnapshot[] {
      return layers.map((layer) => ({
        id: layer.id,
        name: layer.name,
        type: layer.type,
        width: layer.width,
        height: layer.height,
        fills: layer.fills,
      }));
    },
    async readImageBytes(imageHash: string): Promise<Uint8Array> {
      const bytes = images.get(imageHash);
      if (!bytes) throw new Error(`图片已失效：${imageHash}`);
      return bytes;
    },
    async createImage(bytes: Uint8Array): Promise<string> {
      counter += 1;
      const hash = `created:${counter}`;
      created.push({ hash, bytes });
      return hash;
    },
    async replaceImageFill(layerId: string, paintIndex: number, imageHash: string): Promise<void> {
      const layer = layers.find((candidate) => candidate.id === layerId);
      if (!layer) throw new Error(`图层不存在：${layerId}`);
      const paint = layer.fills[paintIndex];
      if (!paint) throw new Error(`填充不存在：${paintIndex}`);
      paint.imageHash = imageHash;
      replaced.push({ layerId, paintIndex, imageHash });
    },
  };
  return host;
}

/** 把图层按 imageHash 挂上编码后的字节（"hash-a" → 字节 "hash-a"）。 */
function wireImages(hashes: string[]): Map<string, Uint8Array> {
  return new Map(hashes.map((hash) => [hash, new TextEncoder().encode(hash)]));
}

test('自动模式：图片图层原地换成新 image fill，几何量一个都不动', async () => {
  const images = new Map([['hash-a', iconImage()]]);
  const layers = [imageLayer()];
  const host = fakeHost(layers, wireImages(['hash-a']));
  const codec = tableCodec(images);

  const result = await runAutoMode(host, codec);

  assert.equal(result.applied.length, 1);
  assert.equal(result.kept.length, 0);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.applied[0].previousImageHash, 'hash-a');
  assert.equal(layers[0].fills[0].imageHash, result.applied[0].newImageHash);
  assert.equal(layers[0].width, 40);
  assert.equal(layers[0].height, 40);
  assert.equal(codec.encoded.length, 1);
  assert.equal(codec.encoded[0].width, 40, '编码的是核心输出的全尺寸图');
});

test('自动模式：读不到字节的图层只跳过它自己，后续图层继续处理', async () => {
  const layers = [
    imageLayer({ id: '1:1', name: '坏图层', fills: [{ type: 'IMAGE', imageHash: 'gone' }] }),
    imageLayer({ id: '1:2', name: '好图层', fills: [{ type: 'IMAGE', imageHash: 'hash-b' }] }),
  ];
  const host = fakeHost(layers, wireImages(['hash-b']));
  const codec = tableCodec(new Map([['hash-b', iconImage()]]));

  const result = await runAutoMode(host, codec);

  assert.equal(result.applied.length, 1);
  assert.equal(result.applied[0].layerName, '好图层');
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, 'read-failed');
  assert.match(result.skipped[0].detail, /gone/);
});

test('自动模式：解码失败跳过该图层，不碰它的 fill', async () => {
  const layers = [imageLayer({ fills: [{ type: 'IMAGE', imageHash: 'bad-bytes' }] })];
  const host = fakeHost(layers, wireImages(['bad-bytes']));
  const codec: Codec = {
    async decode() {
      throw new Error('不是可读图片');
    },
    async encodePng() {
      throw new Error('不该走到编码');
    },
  };

  const result = await runAutoMode(host, codec);

  assert.equal(result.applied.length, 0);
  assert.equal(result.skipped[0].reason, 'decode-failed');
  assert.match(result.skipped[0].detail, /不是可读图片/);
  assert.equal(layers[0].fills[0].imageHash, 'bad-bytes');
});

test('自动模式：解码后图片超过 4096 的图层被明确拒绝，不缩小、不编码', async () => {
  const layers = [
    imageLayer({ width: 100, height: 100, fills: [{ type: 'IMAGE', imageHash: 'hash-big' }] }),
  ];
  const host = fakeHost(layers, wireImages(['hash-big']));
  let encoded = 0;
  const codec: Codec = {
    async decode() {
      return { data: new Uint8Array(4097 * 8 * 4), width: 4097, height: 8 };
    },
    async encodePng() {
      encoded += 1;
      return new Uint8Array();
    },
  };

  const result = await runAutoMode(host, codec);

  assert.equal(encoded, 0);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, 'too-large');
  assert.equal(result.skipped[0].detail, '尺寸 4097×8 超过 Figma 图片上限 4096×4096');
  assert.equal(layers[0].fills[0].imageHash, 'hash-big');
});

test('自动模式：低置信度图层保持原样，并进入面板的低置信度清单', async () => {
  const layers = [imageLayer({ name: '深色图标', fills: [{ type: 'IMAGE', imageHash: 'hash-dark' }] })];
  const host = fakeHost(layers, wireImages(['hash-dark']));
  const codec = tableCodec(new Map([['hash-dark', darkImage()]]));

  const result = await runAutoMode(host, codec);

  assert.equal(result.applied.length, 0);
  assert.equal(result.kept.length, 1);
  assert.equal(result.kept[0].layerName, '深色图标');
  assert.equal(result.kept[0].reason, 'unsupported');
  assert.equal(layers[0].fills[0].imageHash, 'hash-dark', '原 fill 必须保持原样');
  assert.equal(codec.encoded.length, 0, '低置信度不该编码写回');
});

test('自动模式：写回失败记为 apply-failed，不影响其它图层', async () => {
  const layers = [
    imageLayer({ id: '1:1', name: '排版炸了', fills: [{ type: 'IMAGE', imageHash: 'hash-a' }] }),
    imageLayer({ id: '1:2', name: '正常图层', fills: [{ type: 'IMAGE', imageHash: 'hash-b' }] }),
  ];
  const host = fakeHost(layers, wireImages(['hash-a', 'hash-b']));
  const original = host.replaceImageFill.bind(host);
  let calls = 0;
  host.replaceImageFill = async (layerId, paintIndex, imageHash) => {
    calls += 1;
    if (layerId === '1:1') throw new Error('节点被删除');
    await original(layerId, paintIndex, imageHash);
  };
  const codec = tableCodec(
    new Map([
      ['hash-a', iconImage()],
      ['hash-b', iconImage()],
    ]),
  );

  const result = await runAutoMode(host, codec);

  assert.equal(result.applied.length, 1);
  assert.equal(result.applied[0].layerName, '正常图层');
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].reason, 'apply-failed');
  assert.match(result.skipped[0].detail, /节点被删除/);
  assert.equal(layers[0].fills[0].imageHash, 'hash-a');
  assert.equal(calls, 2);
});

test('还原：把本次换过的 fill 全部换回原 imageHash', async () => {
  const layers = [
    imageLayer({ id: '1:1', fills: [{ type: 'IMAGE', imageHash: 'old-1' }] }),
    imageLayer({ id: '1:2', fills: [{ type: 'IMAGE', imageHash: 'old-2' }] }),
  ];
  const host = fakeHost(layers, wireImages(['old-1', 'old-2']));
  const codec = tableCodec(
    new Map([
      ['old-1', iconImage()],
      ['old-2', iconImage()],
    ]),
  );

  const result = await runAutoMode(host, codec);
  assert.notEqual(layers[0].fills[0].imageHash, 'old-1');

  await restoreApplied(host, result);

  assert.equal(layers[0].fills[0].imageHash, 'old-1');
  assert.equal(layers[1].fills[0].imageHash, 'old-2');
});
