/**
 * 插件主线程入口（esbuild 打包成 dist/code.js）。
 *
 * 主线程只有 `figma` 对象与 JS 内建：没有 DOM、没有 canvas。所以这里只做
 * "读选中 → 编排 → 写回"，像素解码/编码通过消息桥交给 UI iframe。
 *
 * 一进入就处理当前选区：这就是自动模式——多选几个图层、运行插件、完事。
 * Figma 会把本次插件运行的全部修改合成**一个撤销步**，Ctrl+Z 整体退回。
 */

import { runAutoMode, restoreApplied } from '../src/plugin/auto.ts';
import { createBridgeCodec } from '../src/plugin/bridge.ts';
import type { BridgeResponse } from '../src/plugin/bridge.ts';
import { createFigmaHost } from '../src/plugin/figma-host.ts';
import type { FigmaApi } from '../src/plugin/figma-host.ts';
import { buildPanelModel } from '../src/plugin/plan.ts';
import type { AutoResult } from '../src/plugin/plan.ts';

declare const __html__: string;

type PluginFigma = FigmaApi & {
  showUI(
    html: string,
    options?: { width?: number; height?: number; themeColors?: boolean; title?: string },
  ): void;
  closePlugin(message?: string): void;
};

declare const figma: PluginFigma;

figma.showUI(__html__, { width: 380, height: 560, themeColors: true, title: 'Cutout 自动去背景' });

const host = createFigmaHost(figma);
const bridge = createBridgeCodec((message) => figma.ui.postMessage(message));

let lastResult: AutoResult | null = null;

/**
 * UI iframe 是异步加载的：在它把 onmessage 装好之前发过去的 postMessage 可能丢失。
 * 所以 UI 脚本加载完会先发一条 `ready`，自动模式等这条消息再开始。
 */
let markUiReady: (() => void) | null = null;
const uiReady = new Promise<void>((resolve) => {
  markUiReady = resolve;
});

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function run(): Promise<void> {
  try {
    // 没有 UI 就没法解码：等它就绪再开始。
    await uiReady;
    const result = await runAutoMode(host, bridge.codec);
    lastResult = result;
    figma.ui.postMessage({
      type: 'report',
      model: buildPanelModel(result),
      canRestore: result.applied.length > 0,
    });
  } catch (error) {
    figma.ui.postMessage({ type: 'fatal', message: message(error) });
  }
}

async function restore(): Promise<void> {
  if (!lastResult) return;
  try {
    const count = lastResult.applied.length;
    await restoreApplied(host, lastResult);
    lastResult = null;
    figma.ui.postMessage({ type: 'restored', count });
  } catch (error) {
    figma.ui.postMessage({ type: 'fatal', message: `还原失败：${message(error)}` });
  }
}

figma.ui.onmessage = (raw: unknown) => {
  const incoming = raw as { type?: unknown } | null;
  if (!incoming || typeof incoming.type !== 'string') return;

  if (incoming.type === 'ready') {
    markUiReady?.();
    markUiReady = null;
    return;
  }

  // 编解码响应：交回桥，让对应的 await 继续。
  if (incoming.type.startsWith('codec/')) {
    bridge.receive(incoming as BridgeResponse);
    return;
  }
  if (incoming.type === 'restore') {
    void restore();
    return;
  }
  if (incoming.type === 'close') {
    figma.closePlugin();
  }
};

void run();
