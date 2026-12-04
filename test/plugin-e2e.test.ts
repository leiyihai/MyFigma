import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { runAutoMode, restoreApplied } from '../src/plugin/auto.ts';
import { core } from '../src/core/index.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { createFakeHost, imageLayer } from './support/fake-host.ts';
import type { FakeLayer } from './support/fake-host.ts';
import { sharpCodec } from './support/sharp-codec.ts';

const CORPUS = path.resolve(import.meta.dirname, '../fixtures/corpus/原图');

/** 端到端用的三张真图：都是浅色背景的图标，核心判为可自动处理。 */
const CORPUS_FILES = ['Image 122 (2).png', 'Image 323.png', '内部有白色填充.png'];

async function readSource(name: string): Promise<{ bytes: Uint8Array; image: RgbaImage }> {
  const buffer = await readFile(path.join(CORPUS, name));
  const bytes = new Uint8Array(buffer);
  return { bytes, image: await sharpCodec.decode(bytes) };
}

function alphaAt(image: RgbaImage, x: number, y: number): number {
  return image.data[(y * image.width + x) * 4 + 3];
}

function darkImage(size: number): RgbaImage {
  const data = new Uint8Array(size * size * 4);
  for (let index = 0; index < size * size; index += 1) {
    data[index * 4] = 18;
    data[index * 4 + 1] = 18;
    data[index * 4 + 2] = 18;
    data[index * 4 + 3] = 255;
  }
  return { data, width: size, height: size };
}

test('端到端：3 个图片图层原地换 fill，尺寸坐标圆角不变；非图片跳过；低置信度保持原样并列出', async () => {
  // 三个真图图层 + 两个非图片图层 + 一个深色背景图层（核心判不支持）。
  const sources = await Promise.all(CORPUS_FILES.map((name) => readSource(name)));
  const images = new Map<string, Uint8Array>();
  const layers: FakeLayer[] = [];
  const sourceByLayer = new Map<string, { bytes: Uint8Array; image: RgbaImage }>();

  const geometryBefore = new Map<string, { x: number; y: number; width: number; height: number; cornerRadius: number }>();

  sources.forEach((source, index) => {
    const hash = `corpus:${index}`;
    images.set(hash, source.bytes);
    const layer = imageLayer({
      id: `2:${index}`,
      name: CORPUS_FILES[index],
      width: source.image.width,
      height: source.image.height,
      x: 120 + index * 1200,
      y: 64,
      cornerRadius: 24,
      fills: [{ type: 'IMAGE', visible: true, imageHash: hash }],
    });
    layers.push(layer);
    sourceByLayer.set(layer.id, source);
    geometryBefore.set(layer.id, {
      x: layer.x,
      y: layer.y,
      width: layer.width,
      height: layer.height,
      cornerRadius: layer.cornerRadius,
    });
  });

  layers.push(
    {
      id: '2:9',
      name: '标题文字',
      type: 'TEXT',
      width: 320,
      height: 80,
      x: 40,
      y: 40,
      cornerRadius: 0,
      fills: [{ type: 'SOLID' }],
    },
    {
      id: '2:10',
      name: '装饰矢量',
      type: 'VECTOR',
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      cornerRadius: 0,
      fills: [],
    },
  );

  const darkPng = await sharpCodec.encodePng(darkImage(64));
  images.set('dark:1', darkPng);
  const darkLayer = imageLayer({
    id: '2:11',
    name: '深色背景图',
    width: 64,
    height: 64,
    x: 4000,
    y: 64,
    cornerRadius: 8,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'dark:1' }],
  });
  layers.push(darkLayer);
  geometryBefore.set(darkLayer.id, {
    x: darkLayer.x,
    y: darkLayer.y,
    width: darkLayer.width,
    height: darkLayer.height,
    cornerRadius: darkLayer.cornerRadius,
  });

  const host = createFakeHost(layers, images);

  const result = await runAutoMode(host, sharpCodec);

  // 1) 三个图片图层全部换掉，且换的是新图片（不是原来的字节）。
  assert.equal(result.applied.length, 3);
  assert.deepEqual(
    result.applied.map((entry) => entry.layerName).sort(),
    [...CORPUS_FILES].sort(),
  );
  assert.equal(host.replaced.length, 3);
  assert.equal(host.created.length, 3);

  for (const entry of result.applied) {
    const layer = layers.find((candidate) => candidate.id === entry.layerId)!;
    assert.equal(layer.fills[0].imageHash, entry.newImageHash);
    assert.notEqual(entry.newImageHash, entry.previousImageHash);
  }

  // 2) 尺寸、坐标、圆角一个都没动：换的只是 image fill。
  for (const layer of layers) {
    const before = geometryBefore.get(layer.id);
    if (!before) continue;
    assert.deepEqual(
      { x: layer.x, y: layer.y, width: layer.width, height: layer.height, cornerRadius: layer.cornerRadius },
      before,
      `${layer.name} 的几何量必须原样保留`,
    );
  }

  // 3) 输出 PNG 与原图同尺寸；四角真的透明（垫在下面的图层能透出来），主体仍然不透明。
  for (const entry of result.applied) {
    const source = sourceByLayer.get(entry.layerId)!;
    const created = host.created.find((item) => item.hash === entry.newImageHash)!;
    const decoded = await sharpCodec.decode(created.bytes);

    assert.equal(decoded.width, source.image.width);
    assert.equal(decoded.height, source.image.height);
    assert.equal(alphaAt(decoded, 0, 0), 0, '左上角应完全透明');
    assert.equal(alphaAt(decoded, decoded.width - 1, decoded.height - 1), 0, '右下角应完全透明');

    let transparent = 0;
    let opaque = 0;
    for (let index = 3; index < decoded.data.length; index += 4) {
      if (decoded.data[index] === 0) transparent += 1;
      else if (decoded.data[index] === 255) opaque += 1;
    }
    assert.ok(transparent > 0, '输出里必须有透明像素');
    assert.ok(opaque > 0, '主体必须仍然不透明');
  }

  // 4) 非图片图层跳过并计数（票里的"混合选区"）。
  const skippedNames = result.skipped.map((entry) => entry.layerName);
  assert.deepEqual(skippedNames.sort(), ['标题文字', '装饰矢量'].sort());
  assert.ok(result.skipped.every((entry) => entry.reason === 'no-image-fill'));
  assert.equal(result.applied.length + result.skipped.length + 1, layers.length);

  // 5) 低置信度（这里是深色背景，核心判不支持）保持原样，并出现在报告里。
  assert.equal(result.kept.length, 1);
  assert.equal(result.kept[0].layerName, '深色背景图');
  assert.equal(result.kept[0].reason, 'unsupported');
  assert.equal(darkLayer.fills[0].imageHash, 'dark:1', '低置信度图层的 fill 必须原样');
  assert.equal(result.applied.some((entry) => entry.layerId === darkLayer.id), false);

  // 6) 一次性还原：换回原 imageHash。
  await restoreApplied(host, result);
  for (const entry of result.applied) {
    const layer = layers.find((candidate) => candidate.id === entry.layerId)!;
    assert.equal(layer.fills[0].imageHash, entry.previousImageHash);
  }
});

test('端到端：只按图片像素尺寸挡 4096；图层 bbox 再大也照常处理，不静默缩小', async () => {
  // 图层 5000×5000 但图片本身是 1024²：Figma 的限制约束图片资源，不是图层 bbox。
  const { bytes: smallPng, image: smallImage } = await readSource('内部有白色填充.png');
  const enlargedNode = imageLayer({
    id: '3:1',
    name: '放大展示的图标',
    width: 5000,
    height: 5000,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'small:1' }],
  });

  // 图层很小，但图片本身 4097×8 —— 只有解码后才知道，也必须挡住。
  const wideImage: RgbaImage = { data: new Uint8Array(4097 * 8 * 4).fill(255), width: 4097, height: 8 };
  const widePng = await sharpCodec.encodePng(wideImage);
  const wideImageLayer = imageLayer({
    id: '3:2',
    name: '超宽图片',
    width: 100,
    height: 100,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'wide:1' }],
  });

  const host = createFakeHost(
    [enlargedNode, wideImageLayer],
    new Map([
      ['small:1', smallPng],
      ['wide:1', widePng],
    ]),
  );

  const result = await runAutoMode(host, sharpCodec);

  // 1) 图层 bbox 超限但图片本身没问题：照常换 fill，且输出仍是图片原尺寸（没被缩小）。
  assert.deepEqual(
    result.applied.map((entry) => entry.layerId),
    ['3:1'],
  );
  assert.notEqual(enlargedNode.fills[0].imageHash, 'small:1');
  const written = await sharpCodec.decode(host.created[0].bytes);
  assert.equal(written.width, smallImage.width, '输出必须保持图片像素尺寸');
  assert.equal(written.height, smallImage.height);

  // 2) 图片本身超限：解码后明确拒绝，不缩小、不写回。
  const wide = result.skipped.find((entry) => entry.layerId === '3:2')!;
  assert.equal(wide.reason, 'too-large');
  assert.equal(wide.detail, '尺寸 4097×8 超过 Figma 图片上限 4096×4096');
  assert.equal(wideImageLayer.fills[0].imageHash, 'wide:1');
  assert.equal(host.created.length, 1);
});

test('端到端：语料里的图核心确实判为可自动处理（否则上面那条测试的"换掉"没有意义）', async () => {
  for (const name of CORPUS_FILES) {
    const { image } = await readSource(name);
    const report = core(image).report;
    assert.equal(report.supported, true, `${name} 应被支持`);
    assert.equal(report.autoProcessable, true, `${name} 应可自动处理`);
  }
});
