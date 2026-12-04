/**
 * UI iframe 的脚本：承担两件事。
 *
 * 1. 编解码服务端：主线程把字节发过来，这里用 canvas 解成 RGBA / 把 RGBA 编成 PNG。
 * 2. 面板：自动模式画三段清单；手动模式画预览、滑杆与按钮。
 *
 * 判断逻辑一行都不在这里：该处理谁、低置信度怎么办、参数怎么映射、面板写什么，
 * 全在 `src/plugin/plan.ts` 与 `src/plugin/manual.ts`（都有纯单测）。UI 只负责画。
 */

import { serveCodec } from '../src/plugin/bridge.ts';
import type { BridgeRequest } from '../src/plugin/bridge.ts';
import { createCanvasCodec } from '../src/plugin/browser-codec.ts';
import type { PanelModel } from '../src/plugin/plan.ts';
import { MANUAL_RANGES } from '../src/plugin/manual.ts';
import type { ManualParams, ManualPanelModel, SliderRange } from '../src/plugin/manual.ts';
import type { RgbaImage } from '../src/core/types.ts';

type ReportMessage = {
  type: 'report';
  model: PanelModel;
  canRestore: boolean;
};

type ManualUpdate = {
  type: 'manual/update';
  panel: ManualPanelModel;
  params: ManualParams;
  scale: number;
  image?: RgbaImage;
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`面板缺少元素 #${id}`);
  return element as T;
}

const status = byId<HTMLParagraphElement>('status');
const autoSection = byId<HTMLElement>('auto-section');
const manualSection = byId<HTMLElement>('manual-section');

// 自动模式的三段清单。
const summary = byId<HTMLDivElement>('summary');
const countApplied = byId<HTMLSpanElement>('count-applied');
const countKept = byId<HTMLSpanElement>('count-kept');
const countSkipped = byId<HTMLSpanElement>('count-skipped');
const appliedSection = byId<HTMLElement>('applied-section');
const appliedList = byId<HTMLUListElement>('applied-list');
const keptSection = byId<HTMLElement>('kept-section');
const keptList = byId<HTMLUListElement>('kept-list');
const skippedSection = byId<HTMLElement>('skipped-section');
const skippedList = byId<HTMLUListElement>('skipped-list');
const restoreButton = byId<HTMLButtonElement>('restore');

// 模式开关。
const modeAuto = byId<HTMLButtonElement>('mode-auto');
const modeManual = byId<HTMLButtonElement>('mode-manual');

// 手动模式面板。
const previewCanvas = byId<HTMLCanvasElement>('preview-canvas');
const previewLabel = byId<HTMLParagraphElement>('preview-label');
const manualStatus = byId<HTMLParagraphElement>('manual-status');
const viewProbe = byId<HTMLButtonElement>('view-probe');
const viewResult = byId<HTMLButtonElement>('view-result');
const blackInput = byId<HTMLInputElement>('black');
const whiteInput = byId<HTMLInputElement>('white');
const erodeInput = byId<HTMLInputElement>('erode');
const blackValue = byId<HTMLOutputElement>('black-value');
const whiteValue = byId<HTMLOutputElement>('white-value');
const erodeValue = byId<HTMLOutputElement>('erode-value');
const decontaminateInput = byId<HTMLInputElement>('decontaminate');
const trimInput = byId<HTMLInputElement>('trim');
const applyButton = byId<HTMLButtonElement>('apply');
const restoreManualButton = byId<HTMLButtonElement>('restore-manual');

const server = serveCodec(createCanvasCodec(), (response) => {
  parent.postMessage({ pluginMessage: response }, '*');
});

/**
 * 滑杆量程只有一份：`src/plugin/manual.ts` 的 `MANUAL_RANGES`。
 *
 * UI 模板里不写 min/max/step/初值——改常量时忘改面板会让滑杆静默拖到越界区间，
 * 而越界值最后会被 `normalizeManualParams` 夹掉，用户看到的是"拖了没反应"。
 */
function applyRange(input: HTMLInputElement, output: HTMLOutputElement, range: SliderRange): void {
  input.min = String(range.min);
  input.max = String(range.max);
  input.step = String(range.step);
  input.value = String(range.value);
  output.textContent = String(range.value);
}

applyRange(blackInput, blackValue, MANUAL_RANGES.black);
applyRange(whiteInput, whiteValue, MANUAL_RANGES.white);
applyRange(erodeInput, erodeValue, MANUAL_RANGES.erode);

function setStatus(text: string, isError = false): void {
  status.textContent = text;
  status.classList.toggle('error', isError);
  status.hidden = false;
}

type Row = { name: string; detail?: string };

/** 用 DOM API 逐项建节点：图层名是用户内容，绝不拼 innerHTML。 */
function fillList(
  section: HTMLElement,
  list: HTMLUListElement,
  rows: readonly Row[],
): void {
  section.hidden = rows.length === 0;
  list.replaceChildren(
    ...rows.map((row) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = row.name;
      item.append(name);
      if (row.detail) {
        const detail = document.createElement('span');
        detail.className = 'detail';
        detail.textContent = row.detail;
        item.append(detail);
      }
      return item;
    }),
  );
}

function renderReport(model: PanelModel, canRestore: boolean): void {
  countApplied.textContent = String(model.summary.applied);
  countKept.textContent = String(model.summary.kept);
  countSkipped.textContent = String(model.summary.skipped);
  summary.hidden = false;

  fillList(
    appliedSection,
    appliedList,
    model.applied.map((name) => ({ name })),
  );
  fillList(keptSection, keptList, model.kept);
  fillList(skippedSection, skippedList, model.skipped);

  restoreButton.hidden = !canRestore;
  restoreButton.disabled = false;

  const total = model.summary.applied + model.summary.kept + model.summary.skipped;
  if (total === 0) {
    setStatus('没有选中可处理的图层：选中含图片填充的图层后重新运行插件。');
  } else if (model.summary.applied > 0) {
    setStatus(`换掉 ${model.summary.applied} 个图层，尺寸与坐标保持不变。`);
  } else {
    setStatus('没有图层被改动：下面列出了原因。');
  }
}

/** 模式开关的高亮与面板切换。 */
function renderMode(mode: 'auto' | 'manual'): void {
  modeAuto.classList.toggle('active', mode === 'auto');
  modeManual.classList.toggle('active', mode === 'manual');
  autoSection.hidden = mode !== 'auto';
  manualSection.hidden = mode !== 'manual';
}

/** 把主线程给的参数写回控件（打开时可能是上次存的参数，不只是用户刚拖的）。 */
function syncInputs(params: ManualParams): void {
  blackInput.value = String(params.black);
  whiteInput.value = String(params.white);
  erodeInput.value = String(params.erode);
  decontaminateInput.checked = params.decontaminate;
  trimInput.checked = params.trim;
  blackValue.textContent = String(params.black);
  whiteValue.textContent = params.white.toFixed(1);
  erodeValue.textContent = params.erode.toFixed(1);
}

/** 把预览的 RGBA 画到 canvas 上；α 直接透出 CSS 背景（棋盘格或纯色）。 */
function drawPreview(image: RgbaImage): void {
  previewCanvas.width = image.width;
  previewCanvas.height = image.height;
  const context = previewCanvas.getContext('2d');
  if (!context) return;
  context.putImageData(
    new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
    0,
    0,
  );
}

function currentParams(): ManualParams {
  return {
    black: Number(blackInput.value),
    white: Number(whiteInput.value),
    erode: Number(erodeInput.value),
    decontaminate: decontaminateInput.checked,
    trim: trimInput.checked,
  };
}

/** 拖滑杆时节流：每 60ms 最多发一次，主线程仍按顺序重算。 */
let pendingParams: ManualParams | null = null;
let paramsTimer: number | null = null;

function sendParams(): void {
  pendingParams = currentParams();
  if (paramsTimer !== null) return;
  paramsTimer = window.setTimeout(() => {
    paramsTimer = null;
    if (!pendingParams) return;
    parent.postMessage({ pluginMessage: { type: 'manual/params', params: pendingParams } }, '*');
    pendingParams = null;
  }, 60);
}

function renderManual(panel: ManualPanelModel, image?: RgbaImage): void {
  renderMode('manual');
  manualStatus.textContent = panel.status;
  manualStatus.classList.toggle('error', false);
  previewLabel.textContent = panel.previewLabel;

  viewProbe.classList.toggle('active', panel.view === 'probe');
  viewResult.classList.toggle('active', panel.view === 'result');
  previewCanvas.classList.toggle('checkerboard', panel.view === 'result');

  applyButton.disabled = !panel.canApply;
  restoreManualButton.disabled = !panel.canRestore;

  if (image) drawPreview(image);
}

modeAuto.addEventListener('click', () => {
  renderMode('auto');
  setStatus('正在处理选中的图层…');
  parent.postMessage({ pluginMessage: { type: 'mode/switch', mode: 'auto' } }, '*');
});

modeManual.addEventListener('click', () => {
  renderMode('manual');
  setStatus('正在打开手动模式…');
  parent.postMessage({ pluginMessage: { type: 'mode/switch', mode: 'manual' } }, '*');
});

viewProbe.addEventListener('click', () => {
  parent.postMessage({ pluginMessage: { type: 'manual/view', view: 'probe' } }, '*');
});

viewResult.addEventListener('click', () => {
  parent.postMessage({ pluginMessage: { type: 'manual/view', view: 'result' } }, '*');
});

for (const input of [blackInput, whiteInput, erodeInput]) {
  input.addEventListener('input', () => {
    blackValue.textContent = blackInput.value;
    whiteValue.textContent = Number(whiteInput.value).toFixed(1);
    erodeValue.textContent = Number(erodeInput.value).toFixed(1);
    sendParams();
  });
}

for (const input of [decontaminateInput, trimInput]) {
  input.addEventListener('change', () => {
    sendParams();
  });
}

applyButton.addEventListener('click', () => {
  applyButton.disabled = true;
  parent.postMessage({ pluginMessage: { type: 'manual/apply' } }, '*');
});

restoreManualButton.addEventListener('click', () => {
  restoreManualButton.disabled = true;
  parent.postMessage({ pluginMessage: { type: 'manual/restore' } }, '*');
});

restoreButton.addEventListener('click', () => {
  restoreButton.disabled = true;
  parent.postMessage({ pluginMessage: { type: 'restore' } }, '*');
});

window.onmessage = (event: MessageEvent) => {
  const data = event.data as { pluginMessage?: { type?: unknown } } | null;
  const message = data?.pluginMessage;
  if (!message || typeof message.type !== 'string') return;

  // 编解码请求：交给 canvas 服务端，结果按同一个 id 发回主线程。
  if (message.type.startsWith('codec/')) {
    server.receive(message as BridgeRequest);
    return;
  }

  if (message.type === 'mode') {
    renderMode((message as { mode?: 'auto' | 'manual' }).mode === 'manual' ? 'manual' : 'auto');
    if (message.mode === 'manual') {
      setStatus('正在打开手动模式…');
    } else {
      setStatus('正在处理选中的图层…');
    }
    return;
  }

  if (message.type === 'manual/update') {
    const update = message as ManualUpdate;
    syncInputs(update.params);
    renderManual(update.panel, update.image);
    return;
  }

  if (message.type === 'manual/blocked' || message.type === 'manual/error') {
    renderMode('manual');
    manualStatus.textContent = String((message as { message?: string }).message ?? '未知错误');
    manualStatus.classList.toggle('error', true);
    if (message.type === 'manual/blocked') {
      // 选区不对：没有可调的目标，按钮都得关掉。
      applyButton.disabled = true;
      restoreManualButton.disabled = true;
    } else {
      // 写回/还原失败：保留按钮，让用户能重试。
      applyButton.disabled = false;
      restoreManualButton.disabled = false;
    }
    return;
  }

  if (message.type === 'report') {
    const report = message as ReportMessage;
    renderMode('auto');
    renderReport(report.model, report.canRestore);
    return;
  }

  if (message.type === 'restored') {
    const count = (message as { count?: number }).count ?? 0;
    summary.hidden = true;
    appliedSection.hidden = true;
    keptSection.hidden = true;
    skippedSection.hidden = true;
    restoreButton.hidden = true;
    setStatus(`已还原 ${count} 个图层的 image fill。`);
    return;
  }

  if (message.type === 'fatal') {
    const text = (message as { message?: string }).message ?? '未知错误';
    restoreButton.hidden = true;
    setStatus(`处理失败：${text}`, true);
  }
};

// onmessage 已装好：告诉主线程可以开始发编解码请求了（早于这条的消息可能丢）。
parent.postMessage({ pluginMessage: { type: 'ready' } }, '*');

export {};
