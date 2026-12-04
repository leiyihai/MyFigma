import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { core } from '../src/core/index.ts';
import { trimTransparent } from '../src/batch/trim.ts';
import {
  DEFAULT_MANUAL_PARAMS,
  normalizeManualParams,
  previewScale,
  toCutoutOptions,
} from '../src/plugin/manual.ts';
import type { ManualParams } from '../src/plugin/manual.ts';
import {
  applyManual,
  openManual,
  refreshManualPreview,
  restoreManual,
} from '../src/plugin/manual-run.ts';
import type { ManualSession } from '../src/plugin/manual-run.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { createFakeHost, imageLayer } from './support/fake-host.ts';
import { sharpCodec } from './support/sharp-codec.ts';

const CORPUS = path.resolve(import.meta.dirname, '../fixtures/corpus/原图');
/** 1774×887：长边超过 1200，预览一定降采样，收边换算才有可断言的比例。 */
const SLIM = '不想要描边、需要往里切掉黑边的.png';
/** 1024×1024、四周有透明留白：用来验裁边。 */
const PADDED = '内部有白色填充.png';

async function readSource(name: string): Promise<{ bytes: Uint8Array; image: RgbaImage }> {
  const buffer = await readFile(path.join(CORPUS, name));
  const bytes = new Uint8Array(buffer);
  return { bytes, image: await sharpCodec.decode(bytes) };
}

function params(overrides: Partial<ManualParams> = {}): ManualParams {
  return { ...DEFAULT_MANUAL_PARAMS, ...overrides };
}

function alphaSum(image: RgbaImage): number {
  let sum = 0;
  for (let index = 3; index < image.data.length; index += 4) sum += image.data[index];
  return sum;
}

/** 两图的 α 通道逐字节不同的像素数：用来做"与全分辨率核心结果一致"的廉价断言。 */
function alphaDiffCount(a: RgbaImage, b: RgbaImage): number {
  if (a.width !== b.width || a.height !== b.height) return Number.POSITIVE_INFINITY;
  let diff = 0;
  for (let index = 3; index < a.data.length; index += 4) {
    if (a.data[index] !== b.data[index]) diff += 1;
  }
  return diff;
}

test('端到端：单选打开手动模式，预览按长边约 1200px 降采样，未点应用绝不写回', async () => {
  const { bytes, image } = await readSource(SLIM);
  const layer = imageLayer({
    width: image.width,
    height: image.height,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
  });
  const host = createFakeHost([layer], new Map([['orig', bytes]]));

  const opened = await openManual(host, sharpCodec);
  assert.equal(opened.kind, 'manual');
  if (opened.kind !== 'manual') return;
  const session = opened.session;

  // 1) 全分辨率源图留在内存里，应用要用它重算。
  assert.equal(session.source.width, image.width);
  assert.equal(session.source.height, image.height);

  // 2) 预览按比例降采样，且核心拿到的是换算后的收边。
  const scale = previewScale(image.width, image.height);
  assert.equal(scale, 1200 / 1774);
  assert.equal(session.preview.scale, scale);
  assert.equal(session.preview.options.erode, DEFAULT_MANUAL_PARAMS.erode * scale);
  assert.equal(session.preview.result.width, Math.round(image.width * scale));
  assert.equal(session.preview.result.height, Math.round(image.height * scale));
  assert.equal(session.preview.probe.width, session.preview.result.width);

  // 3) 参数来自默认值；面板处于"预览中"。
  assert.deepEqual(session.state.params, DEFAULT_MANUAL_PARAMS);
  assert.equal(session.state.phase, 'preview');

  // 4) 打开手动模式不写任何东西：没有建图、没有换 fill。
  assert.equal(host.created.length, 0);
  assert.equal(host.replaced.length, 0);
  assert.equal(layer.fills[0].imageHash, 'orig');
});

test('端到端：拖滑杆只换预览参数——收边按缩放换算，蒙版跟着变紧；点应用才用全分辨率重算', async () => {
  const { bytes, image } = await readSource(SLIM);
  const layer = imageLayer({
    width: image.width,
    height: image.height,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
  });
  const host = createFakeHost([layer], new Map([['orig', bytes]]));

  const opened = await openManual(host, sharpCodec);
  assert.equal(opened.kind, 'manual');
  if (opened.kind !== 'manual') return;

  const loose = opened.session;
  const tightened = refreshManualPreview(loose, params({ black: 40, white: 4, erode: 6 }));

  // 1) 预览核心拿到的收边是 6 × scale，不是 6：这就是"预览里调好、应用后只切一半"的反面。
  assert.equal(tightened.preview.scale, 1200 / 1774);
  assert.equal(tightened.preview.options.erode, 6 * (1200 / 1774));
  assert.equal(tightened.preview.options.tolerance, 40, '黑场端点是色差，不随缩放换算');
  assert.equal(tightened.preview.options.softness, 4 * (1200 / 1774));
  assert.equal(tightened.preview.options.decontaminate, true);

  // 2) 预览真的变了：收边 6px 之后保留的不透明像素更少。
  assert.ok(
    alphaSum(tightened.preview.result) < alphaSum(loose.preview.result),
    '收边越大，预览里保留下来的主体越少',
  );

  // 3) 预览变紧但还没写回。
  assert.equal(host.created.length, 0);
  assert.equal(layer.fills[0].imageHash, 'orig');
});

test('端到端：应用走全分辨率——输出尺寸不变，且与"源图像素收边"的核心结果逐像素一致', async () => {
  const { bytes, image } = await readSource(SLIM);
  const layer = imageLayer({
    width: image.width,
    height: image.height,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
  });
  const host = createFakeHost([layer], new Map([['orig', bytes]]));

  const opened = await openManual(host, sharpCodec);
  if (opened.kind !== 'manual') throw new Error('应当能进手动模式');

  const appliedParams = params({ black: 40, white: 4, erode: 6 });
  const applied = await applyManual(host, sharpCodec, opened.session, appliedParams);

  // 1) 写回一次，fill 指向新图，原图哈希被记住用于还原。
  assert.equal(host.created.length, 1);
  assert.equal(host.replaced.length, 1);
  assert.equal(layer.fills[0].imageHash, applied.state.appliedImageHash);
  assert.equal(applied.state.originalImageHash, 'orig');
  assert.equal(applied.state.phase, 'applied');

  // 2) 输出按源图分辨率、收边按源图像素：与直接跑核心一致（不是预览的换算值）。
  const written = host.created[0].bytes;
  const output = await sharpCodec.decode(written);
  const expected = core(image, toCutoutOptions(appliedParams));
  assert.equal(output.width, image.width, '插件默认不裁边，尺寸必须与源图一致');
  assert.equal(output.height, image.height);
  assert.equal(alphaDiffCount(output, expected.image), 0, '应用用的就是源图像素收边');

  // 3) 预览用的换算值如果漏进应用，这条会红：6 × 0.676 ≈ 4.06 ≠ 6。
  assert.notEqual(appliedParams.erode, toCutoutOptions(appliedParams).erode! * applied.preview.scale);

  // 4) 应用后参数被记住（关掉插件再打开还能用）。
  assert.deepEqual(normalizeManualParams(host.stored.get('cutout.manual.params')), appliedParams);
});

test('端到端：重新打开插件时从 clientStorage 取回上次的参数', async () => {
  const { bytes, image } = await readSource(SLIM);
  const store = new Map<string, unknown>();
  const makeLayer = (): ReturnType<typeof imageLayer> =>
    imageLayer({
      width: image.width,
      height: image.height,
      fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
    });

  const firstLayer = makeLayer();
  const firstHost = createFakeHost([firstLayer], new Map([['orig', bytes]]), undefined, store);
  const opened = await openManual(firstHost, sharpCodec);
  if (opened.kind !== 'manual') throw new Error('应当能进手动模式');
  const appliedParams = params({ black: 36, white: 2.5, erode: 4, decontaminate: false });
  await applyManual(firstHost, sharpCodec, opened.session, appliedParams);

  // "关掉再打开"：新的宿主、同一份存储。
  const secondHost = createFakeHost([makeLayer()], new Map([['orig', bytes]]), undefined, store);
  const reopened = await openManual(secondHost, sharpCodec);
  if (reopened.kind !== 'manual') throw new Error('重开也应进手动模式');

  assert.deepEqual(reopened.session.state.params, appliedParams);
  assert.deepEqual(reopened.session.state.params, {
    black: 36,
    white: 2.5,
    erode: 4,
    decontaminate: false,
    trim: false,
  });
});

test('端到端：还原把 fill 换回处理前，之后不能再还原', async () => {
  const { bytes, image } = await readSource(SLIM);
  const layer = imageLayer({
    width: image.width,
    height: image.height,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
  });
  const host = createFakeHost([layer], new Map([['orig', bytes]]));

  const opened = await openManual(host, sharpCodec);
  if (opened.kind !== 'manual') throw new Error('应当能进手动模式');
  const applied = await applyManual(host, sharpCodec, opened.session, params({ erode: 2 }));
  assert.notEqual(layer.fills[0].imageHash, 'orig');

  const restored = await restoreManual(host, applied);

  assert.equal(layer.fills[0].imageHash, 'orig');
  assert.equal(restored.state.appliedImageHash, null);
  assert.equal(restored.state.phase, 'restored');
  assert.equal(host.replaced.at(-1)?.imageHash, 'orig');
});

test('端到端：多选与空选被挡住——不读字节、不建图、不写回', async () => {
  const { bytes, image } = await readSource(SLIM);
  const layerA = imageLayer({ id: '1:1', width: image.width, height: image.height });
  const layerB = imageLayer({ id: '1:2', width: image.width, height: image.height });
  const images = new Map([['hash-a', bytes]]);

  const multi = createFakeHost([layerA, layerB], images);
  const blocked = await openManual(multi, sharpCodec);
  assert.equal(blocked.kind, 'blocked');
  if (blocked.kind !== 'blocked') return;
  assert.equal(blocked.reason, 'multiple-layers');
  assert.equal(multi.reads.length, 0, '被挡住时连字节都不该读');
  assert.equal(multi.created.length, 0);

  const empty = createFakeHost([], images);
  const emptyResult = await openManual(empty, sharpCodec);
  assert.equal(emptyResult.kind, 'blocked');
  if (emptyResult.kind !== 'blocked') return;
  assert.equal(emptyResult.reason, 'no-selection');
});

test('端到端：开裁边时应用后图片尺寸缩小；预览也按裁边后的结果走', async () => {
  const { bytes, image } = await readSource(PADDED);
  const layer = imageLayer({
    width: image.width,
    height: image.height,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
  });
  const host = createFakeHost([layer], new Map([['orig', bytes]]));

  const opened = await openManual(host, sharpCodec);
  if (opened.kind !== 'manual') throw new Error('应当能进手动模式');

  const trimParams = params({ trim: true, erode: 1 });
  const preview = refreshManualPreview(opened.session, trimParams);
  const trimmedPreview = trimTransparent(core(preview.source, toCutoutOptions(trimParams)).image);
  assert.equal(preview.preview.result.width, trimmedPreview.width, '预览也应用裁边，所见即所得');
  assert.ok(preview.preview.result.width < image.width, '这张图四周有透明留白，应当被裁掉');

  const applied = await applyManual(host, sharpCodec, opened.session, trimParams);
  const output = await sharpCodec.decode(host.created[0].bytes);
  assert.equal(output.width, trimmedPreview.width);
  assert.equal(output.height, trimmedPreview.height);
  assert.equal(applied.state.phase, 'applied');
});

test('端到端：打开时读不到图片字节 → 明确拒绝，不抛到面板外', async () => {
  const layer = imageLayer({ fills: [{ type: 'IMAGE', visible: true, imageHash: 'gone' }] });
  const host = createFakeHost([layer], new Map());

  const result = await openManual(host, sharpCodec);

  assert.equal(result.kind, 'blocked');
  if (result.kind !== 'blocked') return;
  assert.equal(result.reason, 'read-failed');
  assert.match(result.message, /gone/);
});

/** 类型检查辅助：确保 session 上不存在"顺手加的"旁路字段。 */
test('端到端：会话对象只带状态、源图与预览，没有把参数塞进别处', async () => {
  const { bytes, image } = await readSource(SLIM);
  const layer = imageLayer({ width: image.width, height: image.height });
  const host = createFakeHost([layer], new Map([['hash-a', bytes]]));

  const opened = await openManual(host, sharpCodec);
  if (opened.kind !== 'manual') throw new Error('应当能进手动模式');
  const session: ManualSession = opened.session;

  assert.deepEqual(Object.keys(session).sort(), ['maxLongEdge', 'preview', 'source', 'state']);
});

test('端到端：解码后图片超过 4096 时拒绝手动模式，不静默缩小', async () => {
  const wide: RgbaImage = {
    data: new Uint8Array(4097 * 8 * 4).fill(255),
    width: 4097,
    height: 8,
  };
  const png = await sharpCodec.encodePng(wide);
  const layer = imageLayer({
    width: 100,
    height: 100,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'wide' }],
  });
  const host = createFakeHost([layer], new Map([['wide', png]]));

  const result = await openManual(host, sharpCodec);

  assert.equal(result.kind, 'blocked');
  if (result.kind !== 'blocked') return;
  assert.equal(result.reason, 'too-large');
  assert.match(result.message, /4097×8/);
  assert.equal(host.created.length, 0, '超限时不许缩小后再写回');
});
