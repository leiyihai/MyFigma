/**
 * UI iframe 的脚本：承担两件事。
 *
 * 1. 编解码服务端：主线程把字节发过来，这里用 canvas 解成 RGBA / 把 RGBA 编成 PNG。
 * 2. 面板：把主线程给的 PanelModel 画成三段清单。
 *
 * 判断逻辑一行都不在这里：哪些图层该处理、低置信度怎么办、面板写什么，
 * 全在 `src/plugin/plan.ts`（有纯单测）。UI 只负责画。
 */

import { serveCodec } from '../src/plugin/bridge.ts';
import type { BridgeRequest } from '../src/plugin/bridge.ts';
import { createCanvasCodec } from '../src/plugin/browser-codec.ts';
import type { PanelModel } from '../src/plugin/plan.ts';

type ReportMessage = {
  type: 'report';
  model: PanelModel;
  canRestore: boolean;
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`面板缺少元素 #${id}`);
  return element as T;
}

const status = byId<HTMLParagraphElement>('status');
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

const server = serveCodec(createCanvasCodec(), (response) => {
  parent.postMessage({ pluginMessage: response }, '*');
});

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

  if (message.type === 'report') {
    const report = message as ReportMessage;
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
