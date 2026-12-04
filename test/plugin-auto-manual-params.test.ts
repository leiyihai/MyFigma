import test from 'node:test';
import assert from 'node:assert/strict';

import { core } from '../src/core/index.ts';
import {
  DEFAULT_MANUAL_PARAMS,
  MANUAL_PARAMS_STORAGE_KEY,
  normalizeManualParams,
  toCutoutOptions,
} from '../src/plugin/manual.ts';
import { serveCodec } from '../src/plugin/bridge.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { sharpCodec } from './support/sharp-codec.ts';

/** 白底 + 中央 20px 黑方块：erode 1 与 erode 6 的结果明显不同，核心判为可自动处理。 */
function iconImage(size = 40, block = 20): RgbaImage {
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

/** 两图 α 通道逐字节不同的像素数。 */
function alphaDiffCount(a: RgbaImage, b: RgbaImage): number {
  if (a.width !== b.width || a.height !== b.height) return Number.POSITIVE_INFINITY;
  let diff = 0;
  for (let index = 3; index < a.data.length; index += 4) {
    if (a.data[index] !== b.data[index]) diff += 1;
  }
  return diff;
}

type AnyMessage = { type?: string; [key: string]: unknown };

function withTimeout<T>(promise: Promise<T>, label: string, ms = 8000): Promise<T> {
  let rejectTimeout: (error: Error) => void = () => {};
  const timeout = new Promise<T>((_, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => rejectTimeout(new Error(`${label} 超时`)), ms);
  timer.unref?.();
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 用假 Figma + 真实消息桥跑 `plugin/code.ts`，验证"手动调好的参数会被自动模式复用"。
 *
 * 这是用户故事 8 的入口级证据：先手动把收边调到 6 并应用（参数写进 clientStorage），
 * 再切自动模式，写回的图必须等于 `core(源图, erode 6)`——而不是核心默认的 erode 1。
 * 另外验一下 clientStorage 读失败时自动模式仍然能跑（回落到核心默认值）。
 */
test('插件入口：手动参数被自动模式复用（erode 6），存储读失败回落默认值', async () => {
  const sourceImage = iconImage();
  const sourceBytes = await sharpCodec.encodePng(sourceImage);
  const created: Uint8Array[] = [];
  const store = new Map<string, unknown>();
  let hashCounter = 0;
  let loadFails = false;
  let onmessage: ((message: unknown) => void) | null = null;

  const node = {
    id: '1:1',
    name: '图标 A',
    type: 'RECTANGLE',
    width: 40,
    height: 40,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
  };

  const inbox: AnyMessage[] = [];
  type Waiter = { match: (message: AnyMessage) => boolean; resolve: (message: AnyMessage) => void };
  const waiters: Waiter[] = [];

  function deliver(message: AnyMessage): void {
    if (message.type?.startsWith('codec/')) {
      server.receive(message as never);
      return;
    }
    const index = waiters.findIndex((waiter) => waiter.match(message));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      waiter.resolve(message);
      return;
    }
    inbox.push(message);
  }

  async function nextMessage(
    match: (message: AnyMessage) => boolean,
    label: string,
  ): Promise<AnyMessage> {
    const found = inbox.findIndex(match);
    if (found >= 0) return inbox.splice(found, 1)[0];
    return withTimeout(
      new Promise<AnyMessage>((resolve) => {
        waiters.push({ match, resolve });
      }),
      label,
    );
  }

  const figma = {
    currentPage: { selection: [node] },
    showUI() {},
    getImageByHash(hash: string) {
      // 插件自己写回的图也当原图返回，模拟 Figma 的图片表按 hash 查字节。
      return { hash, getBytesAsync: async () => (hash === 'orig' ? sourceBytes : created.at(-1)!) };
    },
    createImage(bytes: Uint8Array) {
      created.push(bytes);
      hashCounter += 1;
      return { hash: `new:${hashCounter}` };
    },
    clientStorage: {
      async getAsync(key: string) {
        if (loadFails) throw new Error('clientStorage 读不了（模拟关闭了存储）');
        return store.get(key);
      },
      async setAsync(key: string, value: unknown) {
        store.set(key, value);
      },
    },
    ui: {
      get onmessage() {
        return onmessage;
      },
      set onmessage(handler: ((message: unknown) => void) | null) {
        onmessage = handler;
      },
      postMessage(message: AnyMessage) {
        deliver(message);
      },
    },
    closePlugin() {},
  };

  const server = serveCodec(sharpCodec, (response) => {
    figma.ui.onmessage?.(response);
  });

  (globalThis as Record<string, unknown>).__html__ = '<html><body><p id="status"></p></body></html>';
  (globalThis as Record<string, unknown>).figma = figma;

  await import('../plugin/code.ts');

  figma.ui.onmessage!({ type: 'ready' });
  await nextMessage((message) => message.type === 'manual/update', '首张手动预览');

  // 1) 手动把收边调到 6 并应用：参数进 clientStorage。
  const params = { ...DEFAULT_MANUAL_PARAMS, erode: 6 };
  figma.ui.onmessage!({ type: 'manual/params', params });
  await nextMessage((message) => message.type === 'manual/update', 'erode 6 的预览');

  figma.ui.onmessage!({ type: 'manual/apply' });
  const applied = await nextMessage((message) => message.type === 'manual/update', '应用回执');
  assert.equal(created.length, 1, '应用才建图');
  assert.equal(applied.panel?.canRestore, true);
  assert.equal(store.get(MANUAL_PARAMS_STORAGE_KEY)?.erode, 6, '应用时记住收边 6');

  figma.ui.onmessage!({ type: 'manual/restore' });
  await nextMessage((message) => message.type === 'manual/update', '还原回执');

  // 2) 切自动模式：必须用手动记住的 erode 6，而不是核心默认的 erode 1。
  figma.ui.onmessage!({ type: 'mode/switch', mode: 'auto' });
  const report = await nextMessage((message) => message.type === 'report', '自动模式报告');
  assert.deepEqual(report.model?.summary, { applied: 1, kept: 0, skipped: 0 });
  assert.equal(created.length, 2, '自动模式写回一张');

  const written = await sharpCodec.decode(created[1]);
  const expectedOptions = toCutoutOptions(normalizeManualParams({ ...DEFAULT_MANUAL_PARAMS, erode: 6 }));
  const expected = core(sourceImage, expectedOptions).image;
  assert.equal(written.width, sourceImage.width);
  assert.equal(written.height, sourceImage.height);
  assert.equal(alphaDiffCount(written, expected), 0, '自动模式必须用 erode 6 的蒙版');

  // 3) 存储读失败：自动模式回落到核心默认值，但绝不能因此挡住整次运行。
  loadFails = true;
  figma.ui.onmessage!({ type: 'mode/switch', mode: 'auto' });
  const fallbackReport = await nextMessage((message) => message.type === 'report', '读存储失败后的自动模式报告');
  assert.equal(created.length, 3, '读不到参数也要照常处理');
  assert.ok(
    (fallbackReport.model?.summary.applied ?? 0) >= 1,
    '读不到参数应回落默认值继续跑，而不是整批失败',
  );

  // 4) 复用用的就是那一个键：不该另造一份持久化。
  assert.ok(store.has(MANUAL_PARAMS_STORAGE_KEY), '手动参数只存在这一个键下');
});
