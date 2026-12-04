/**
 * 插件主线程入口（esbuild 打包成 dist/code.js）。
 *
 * 主线程只有 `figma` 对象与 JS 内建：没有 DOM、没有 canvas。所以这里只做
 * "读选中 → 分派模式 → 编排 → 写回"，像素解码/编码通过消息桥交给 UI iframe。
 *
 * 默认模式由选区决定：**恰好一个图层**进手动模式（用户要微调这张图），
 * 其余（多选、空选）进自动模式。面板上的「自动 / 手动」开关可以随时切回来——
 * 单选也能用自动模式，多选/空选切手动会收到"一次只处理一个图层"的明确提示。
 *
 * Figma 会把本次插件运行的全部修改合成**一个撤销步**，Ctrl+Z 整体退回。
 */

import { runAutoMode, restoreApplied } from '../src/plugin/auto.ts';
import { createBridgeCodec } from '../src/plugin/bridge.ts';
import type { BridgeResponse } from '../src/plugin/bridge.ts';
import { createFigmaHost } from '../src/plugin/figma-host.ts';
import type { FigmaApi } from '../src/plugin/figma-host.ts';
import { buildPanelModel } from '../src/plugin/plan.ts';
import type { AutoResult } from '../src/plugin/plan.ts';
import type { AutoOptions } from '../src/plugin/auto.ts';
import {
  chooseMode,
  manualPanelModel,
  normalizeManualParams,
  toCutoutOptions,
} from '../src/plugin/manual.ts';
import type { ManualParams, ManualView } from '../src/plugin/manual.ts';
import {
  applyManual,
  openManual,
  refreshManualPreview,
  restoreManual,
} from '../src/plugin/manual-run.ts';
import type { ManualSession } from '../src/plugin/manual-run.ts';

declare const __html__: string;

type PluginFigma = FigmaApi & {
  showUI(
    html: string,
    options?: { width?: number; height?: number; themeColors?: boolean; title?: string },
  ): void;
  closePlugin(message?: string): void;
};

declare const figma: PluginFigma;

figma.showUI(__html__, { width: 420, height: 700, themeColors: true, title: 'Cutout 去背景' });

const host = createFigmaHost(figma);
const bridge = createBridgeCodec((message) => figma.ui.postMessage(message));

/** 自动模式本次的结果（用于面板的「还原本次」）。 */
let autoResult: AutoResult | null = null;
/** 手动模式当前会话；不在手动模式时为 null。 */
let session: ManualSession | null = null;
/** 面板正在看哪个预览。 */
let view: ManualView = 'probe';
/** 写回/还原进行中：期间不接受新的参数或重复点击。 */
let busy = false;

/**
 * UI iframe 是异步加载的：在它把 onmessage 装好之前发过去的 postMessage 可能丢失。
 * 所以 UI 脚本加载完会先发一条 `ready`，这里才决定模式并开始。
 */
let markUiReady: (() => void) | null = null;
const uiReady = new Promise<void>((resolve) => {
  markUiReady = resolve;
});

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 把当前会话推给面板。
 *
 * `includeImage` 为 false 时只更新状态与按钮（应用/还原之后像素没变），
 * 避免每次点击都重传上百 KB 的 RGBA。
 */
function postManual(includeImage: boolean): void {
  if (!session) return;
  const payload: Record<string, unknown> = {
    type: 'manual/update',
    panel: manualPanelModel(session.state, view),
    params: session.state.params,
    scale: session.preview.scale,
  };
  if (includeImage) {
    payload.image = view === 'probe' ? session.preview.probe : session.preview.result;
  }
  figma.ui.postMessage(payload);
}

async function openManualSession(): Promise<void> {
  try {
    const opened = await openManual(host, bridge.codec);
    if (opened.kind === 'blocked') {
      session = null;
      figma.ui.postMessage({ type: 'manual/blocked', message: opened.message });
      return;
    }
    session = opened.session;
    view = 'probe';
    postManual(true);
  } catch (error) {
    figma.ui.postMessage({ type: 'fatal', message: message(error) });
  }
}

/**
 * 自动模式要用的核心选项：复用上次手动调好并存进 `clientStorage` 的参数。
 *
 * 这就是用户故事 8——"手动模式里调好的参数被记住，下一批同类图直接用自动模式跑"。
 * 没存过时 `normalizeManualParams(undefined)` 会给默认值（与核心默认一致）；
 * 读存储失败也回落默认值：持久化是锦上添花，不该让整次自动模式跑不起来。
 */
async function autoOptions(): Promise<AutoOptions> {
  try {
    const stored = await host.storage.load();
    return { cutout: toCutoutOptions(normalizeManualParams(stored)) };
  } catch {
    return {};
  }
}

async function runAuto(): Promise<void> {
  try {
    const result = await runAutoMode(host, bridge.codec, await autoOptions());
    autoResult = result;
    figma.ui.postMessage({
      type: 'report',
      model: buildPanelModel(result),
      canRestore: result.applied.length > 0,
    });
  } catch (error) {
    figma.ui.postMessage({ type: 'fatal', message: message(error) });
  }
}

async function restoreAuto(): Promise<void> {
  if (!autoResult) return;
  try {
    const count = autoResult.applied.length;
    await restoreApplied(host, autoResult);
    autoResult = null;
    figma.ui.postMessage({ type: 'restored', count });
  } catch (error) {
    figma.ui.postMessage({ type: 'fatal', message: `还原失败：${message(error)}` });
  }
}

/** 拖滑杆：只重算预览。核心是同步的，消息按到达顺序处理，不会乱序覆盖。 */
function updateParams(raw: unknown): void {
  if (!session || busy) return;
  const params: ManualParams = normalizeManualParams(raw);
  session = refreshManualPreview(session, params);
  postManual(true);
}

async function onApply(): Promise<void> {
  if (!session || busy) return;
  busy = true;
  try {
    session = await applyManual(host, bridge.codec, session);
    postManual(false);
  } catch (error) {
    figma.ui.postMessage({ type: 'manual/error', message: `写回失败：${message(error)}` });
  } finally {
    busy = false;
  }
}

async function onRestore(): Promise<void> {
  if (!session || busy) return;
  busy = true;
  try {
    session = await restoreManual(host, session);
    postManual(false);
  } catch (error) {
    figma.ui.postMessage({ type: 'manual/error', message: `还原失败：${message(error)}` });
  } finally {
    busy = false;
  }
}

async function chooseModeAndStart(): Promise<void> {
  try {
    await uiReady;
    const layers = await host.getSelection();
    const mode = chooseMode(layers);
    figma.ui.postMessage({ type: 'mode', mode });
    if (mode === 'auto') await runAuto();
    else await openManualSession();
  } catch (error) {
    figma.ui.postMessage({ type: 'fatal', message: message(error) });
  }
}

figma.ui.onmessage = (raw: unknown) => {
  const incoming = raw as { type?: unknown; [key: string]: unknown } | null;
  if (!incoming || typeof incoming.type !== 'string') return;
  const type = incoming.type;

  if (type === 'ready') {
    markUiReady?.();
    markUiReady = null;
    return;
  }

  // 编解码响应：交回桥，让对应的 await 继续。
  if (type.startsWith('codec/')) {
    bridge.receive(incoming as BridgeResponse);
    return;
  }

  if (type === 'mode/switch') {
    if (incoming.mode === 'manual') void openManualSession();
    else if (incoming.mode === 'auto') void runAuto();
    return;
  }

  if (type === 'manual/params') {
    updateParams(incoming.params);
    return;
  }

  if (type === 'manual/view') {
    view = incoming.view === 'result' ? 'result' : 'probe';
    postManual(true);
    return;
  }

  if (type === 'manual/apply') {
    void onApply();
    return;
  }

  if (type === 'manual/restore') {
    void onRestore();
    return;
  }

  if (type === 'restore') {
    void restoreAuto();
    return;
  }

  if (type === 'close') {
    figma.closePlugin();
  }
};

void chooseModeAndStart();
