import test from 'node:test';
import assert from 'node:assert/strict';

import { serveCodec } from '../src/plugin/bridge.ts';
import type { RgbaImage } from '../src/core/types.ts';
import { sharpCodec } from './support/sharp-codec.ts';

/** 白底 + 中央黑方块，核心会判为可自动处理。 */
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

function withTimeout<T>(promise: Promise<T>, label: string, ms = 5000): Promise<T> {
  let rejectTimeout: (error: Error) => void = () => {};
  const timeout = new Promise<T>((_, reject) => {
    rejectTimeout = reject;
  });
  const timer = setTimeout(() => rejectTimeout(new Error(`${label} 超时`)), ms);
  timer.unref?.();
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

type AnyMessage = { type?: string; [key: string]: unknown };

/**
 * 用假 Figma + 真实 UI 消息桥跑 `plugin/code.ts`。
 *
 * 这不是"模拟 Figma 渲染"：它验证的是入口的接线——启动后等 UI ready、把选中节点拍成快照、
 * 编解码请求经 postMessage 到 UI 再回来、写回 fill、最后给面板发报告。像素工作用 sharp。
 */
test('插件入口：等 UI ready → 消息桥解码/编码 → 原地写回 → 面板报告 → 还原', async () => {
  const sourceBytes = await sharpCodec.encodePng(iconImage());

  const created: Uint8Array[] = [];
  let hashCounter = 0;
  let onmessage: ((message: unknown) => void) | null = null;

  const textNode = {
    id: '1:2',
    name: '标题文字',
    type: 'TEXT',
    width: 120,
    height: 40,
    fills: [{ type: 'SOLID' }],
  };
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

  let resolveReport: ((message: AnyMessage) => void) | null = null;
  let resolveRestored: ((message: AnyMessage) => void) | null = null;
  let rejectFatal: ((error: Error) => void) | null = null;

  const reportPromise = new Promise<AnyMessage>((resolve) => {
    resolveReport = resolve;
  });
  const restoredPromise = new Promise<AnyMessage>((resolve) => {
    resolveRestored = resolve;
  });
  const fatalPromise = new Promise<never>((_, reject) => {
    rejectFatal = reject;
  });
  fatalPromise.catch(() => {});

  const figma = {
    currentPage: { selection: [node, textNode] },
    showUI(html: string) {
      assert.match(html, /id="status"/, 'showUI 应拿到内联后的 UI HTML');
    },
    getImageByHash(hash: string) {
      if (hash !== 'orig') return null;
      return { hash, getBytesAsync: async () => sourceBytes };
    },
    createImage(bytes: Uint8Array) {
      created.push(bytes);
      hashCounter += 1;
      return { hash: `new:${hashCounter}` };
    },
    ui: {
      get onmessage() {
        return onmessage;
      },
      set onmessage(handler: ((message: unknown) => void) | null) {
        onmessage = handler;
      },
      postMessage(message: AnyMessage) {
        if (message.type?.startsWith('codec/')) {
          server.receive(message as never);
          return;
        }
        if (message.type === 'report') resolveReport?.(message);
        if (message.type === 'restored') resolveRestored?.(message);
        if (message.type === 'fatal') {
          rejectFatal?.(new Error(String(message.message)));
        }
      },
    },
    closePlugin() {},
  };

  // UI 端的编解码服务：回包走 figma.ui.onmessage，等入口把 handler 装好。
  const server = serveCodec(sharpCodec, (response) => {
    figma.ui.onmessage?.(response);
  });

  // 入口读的是这两个全局标识符（Figma 在真实环境里注入）。
  (globalThis as Record<string, unknown>).__html__ = '<html><body><p id="status"></p></body></html>';
  (globalThis as Record<string, unknown>).figma = figma;

  await import('../plugin/code.ts');

  assert.equal(typeof figma.ui.onmessage, 'function', '入口应装好 onmessage');
  assert.equal(created.length, 0, 'UI ready 之前不应开始处理');

  figma.ui.onmessage!({ type: 'ready' });

  const report = await withTimeout(
    Promise.race([reportPromise, fatalPromise]),
    '面板报告',
  );

  assert.deepEqual(report.model?.summary, { applied: 1, kept: 0, skipped: 1 });
  assert.deepEqual(report.model?.kept, []);
  assert.deepEqual(report.model?.skipped, [{ name: '标题文字', detail: '没有图片填充' }]);
  assert.deepEqual(report.model?.applied, ['图标 A']);
  assert.equal(report.canRestore, true);

  assert.equal(created.length, 1);
  assert.equal(node.fills[0].imageHash, 'new:1');
  assert.deepEqual(
    { x: node.x, y: node.y, width: node.width, height: node.height, cornerRadius: node.cornerRadius },
    { x: 12, y: 34, width: 40, height: 40, cornerRadius: 6 },
    '几何量必须原样',
  );

  const output = await sharpCodec.decode(created[0]);
  assert.equal(output.width, 40);
  assert.equal(output.height, 40);
  assert.equal(output.data[3], 0, '输出左上角应透明');

  figma.ui.onmessage!({ type: 'restore' });
  const restored = await withTimeout(restoredPromise, '还原回执');

  assert.equal(restored.count, 1);
  assert.equal(node.fills[0].imageHash, 'orig', '还原后应换回原 imageHash');
});
