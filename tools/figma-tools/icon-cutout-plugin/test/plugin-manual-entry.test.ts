import test from 'node:test';
import assert from 'node:assert/strict';

import { serveCodec } from '../src/plugin/bridge.ts';
import { DEFAULT_MANUAL_PARAMS, MANUAL_PARAMS_STORAGE_KEY } from '../src/plugin/manual.ts';
import { sharpCodec } from './support/sharp-codec.ts';

/** 白底 + 中央黑方块，核心会判为可自动处理。 */
function iconBytes(): Promise<Uint8Array> {
  const size = 40;
  const block = 10;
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
  return sharpCodec.encodePng({ data, width: size, height: size });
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
 * 用假 Figma + 真实消息桥跑 `plugin/code.ts` 的手动模式接线。
 *
 * 覆盖的是入口的判断与转发：单选默认进手动模式（**不自动写回**）、拖滑杆只更新预览、
 * 点应用才 createImage + 换 fill、还原换回原图、多选切手动给明确提示、
 * 切回自动模式仍按自动模式的规则处理（票 07 的行为没被破坏）。
 * 真实面板渲染与 Figma 撤销不在这个测试里。
 */
test('插件入口（手动模式）：打开不出图 → 拖滑杆只预览 → 应用才写回 → 还原 → 多选切手动被挡住', async () => {
  const sourceBytes = await iconBytes();
  const created: Uint8Array[] = [];
  const store = new Map<string, unknown>();
  let hashCounter = 0;
  let onmessage: ((message: unknown) => void) | null = null;

  const node = {
    id: '1:1',
    name: '图标 A',
    type: 'RECTANGLE',
    width: 40,
    height: 40,
    x: 12,
    y: 34,
    cornerRadius: 6,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'orig' }],
  };
  const textNode = {
    id: '1:2',
    name: '标题文字',
    type: 'TEXT',
    width: 120,
    height: 40,
    fills: [{ type: 'SOLID' }],
  };

  const inbox: AnyMessage[] = [];
  let notify: (() => void) | null = null;
  const waiters: Array<{ match: (message: AnyMessage) => boolean; resolve: (m: AnyMessage) => void }> = [];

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
    notify?.();
  }

  async function nextMessage(match: (message: AnyMessage) => boolean, label: string): Promise<AnyMessage> {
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
    currentPage: { selection: [node] as Array<typeof node | typeof textNode> },
    showUI(html: string) {
      assert.match(html, /id="manual-section"/, 'showUI 应拿到内联后的手动模式面板');
    },
    getImageByHash(hash: string) {
      // 原图与插件自己写回的图都返回可解码的 PNG 字节，模拟 Figma 的图片表。
      return { hash, getBytesAsync: async () => (hash === 'orig' ? sourceBytes : created.at(-1)!) };
    },
    createImage(bytes: Uint8Array) {
      created.push(bytes);
      hashCounter += 1;
      return { hash: `new:${hashCounter}` };
    },
    clientStorage: {
      async getAsync(key: string) {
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

  // UI 端的编解码服务：回包走 figma.ui.onmessage。
  const server = serveCodec(sharpCodec, (response) => {
    figma.ui.onmessage?.(response);
  });

  (globalThis as Record<string, unknown>).__html__ =
    '<html><body><section id="manual-section"></section><p id="status"></p></body></html>';
  (globalThis as Record<string, unknown>).figma = figma;

  await import('../plugin/code.ts');

  assert.equal(typeof figma.ui.onmessage, 'function', '入口应装好 onmessage');
  figma.ui.onmessage!({ type: 'ready' });

  // 1) 单选默认进手动模式：给出第一张预览，但绝不自动写回。
  const opened = await nextMessage((message) => message.type === 'manual/update', '首张手动预览');
  assert.equal(created.length, 0, '打开手动模式不该建图');
  assert.equal(node.fills[0].imageHash, 'orig', '打开手动模式不该换 fill');
  assert.deepEqual(opened.params, DEFAULT_MANUAL_PARAMS);
  assert.equal(opened.panel?.layerName, '图标 A');
  assert.equal(opened.panel?.view, 'probe');
  assert.equal(opened.panel?.canApply, true);
  assert.equal(opened.panel?.canRestore, false);
  assert.equal(opened.image?.width, 40, '40px 的图不降采样');
  assert.equal(opened.image?.height, 40);

  // 2) 拖滑杆只更新预览。
  figma.ui.onmessage!({
    type: 'manual/params',
    params: { ...DEFAULT_MANUAL_PARAMS, black: 40, white: 2, erode: 4 },
  });
  const previewed = await nextMessage((message) => message.type === 'manual/update', '参数更新后的预览');
  assert.equal(previewed.params?.erode, 4);
  assert.equal(previewed.panel?.erodeSourcePixels, 4);
  assert.equal(created.length, 0, '预览不该建图');
  assert.equal(node.fills[0].imageHash, 'orig');

  // 3) 切到「最终结果」预览：只换图，不写回。
  figma.ui.onmessage!({ type: 'manual/view', view: 'result' });
  const resultView = await nextMessage((message) => message.type === 'manual/update', '结果视图');
  assert.equal(resultView.panel?.view, 'result');
  assert.ok(resultView.image, '切视图应带图');
  assert.equal(created.length, 0);

  // 4) 点应用才写回。
  figma.ui.onmessage!({ type: 'manual/apply' });
  const applied = await nextMessage((message) => message.type === 'manual/update', '应用回执');
  assert.equal(created.length, 1);
  assert.equal(applied.panel?.canRestore, true);
  assert.equal(applied.panel?.canApply, false);
  assert.match(applied.panel?.status, /还原/);
  assert.notEqual(node.fills[0].imageHash, 'orig');
  const appliedHash = node.fills[0].imageHash;
  assert.equal(store.get(MANUAL_PARAMS_STORAGE_KEY)?.erode, 4, '应用时把参数记进 clientStorage');

  // 5) 还原回原图。
  figma.ui.onmessage!({ type: 'manual/restore' });
  const restored = await nextMessage((message) => message.type === 'manual/update', '还原回执');
  assert.equal(node.fills[0].imageHash, 'orig');
  assert.equal(restored.panel?.canRestore, false);
  assert.equal(restored.panel?.canApply, true);
  assert.equal(created.length, 1, '还原只换 fill，不新建图片');

  // 6) 多选时切手动：给明确提示，不读、不写。
  figma.currentPage.selection = [node, textNode];
  figma.ui.onmessage!({ type: 'mode/switch', mode: 'manual' });
  const blocked = await nextMessage((message) => message.type === 'manual/blocked', '多选被挡的提示');
  assert.match(String(blocked.message), /一次只处理一个图层/);
  assert.equal(created.length, 1);

  // 7) 切回自动模式：单选仍然能自动处理（票 07 的行为没被破坏）。
  figma.currentPage.selection = [node];
  figma.ui.onmessage!({ type: 'mode/switch', mode: 'auto' });
  const autoReport = await nextMessage((message) => message.type === 'report', '自动模式报告');
  assert.deepEqual(autoReport.model?.summary, { applied: 1, kept: 0, skipped: 0 });
  assert.equal(created.length, 2);
  assert.notEqual(node.fills[0].imageHash, appliedHash);

  // 8) 自动模式写回后再打开手动模式，拿到的"原图"是自动模式写回的那张，
  //    参数仍然从 clientStorage 取回。
  figma.ui.onmessage!({ type: 'mode/switch', mode: 'manual' });
  const reopened = await nextMessage((message) => message.type === 'manual/update', '重开手动模式');
  assert.equal(reopened.params?.erode, 4);
  assert.equal(reopened.panel?.canRestore, false);
});
