// Focused #100 tests at the structured Pi event contract and user-facing status seams.
// Only the Pi endpoint/bridge event source is simulated; rendering uses real panel modules.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2]);

// 1. Usage bridge: listen to pi-subscription-usage structured event, forward only display fields.
const bridge = (await import(pathToFileURL(resolve(dist, 'pi-panel', 'usage-bridge.js')).href)).default;
const events = new Map();
const lifecycle = new Map();
const pi = {
  events: {
    on(name, fn) {
      events.set(name, fn);
    },
  },
  on(name, fn) {
    lifecycle.set(name, fn);
  },
};
bridge(pi);
assert.ok(events.has('subscription-usage/status/v1'), 'bridge must subscribe to structured usage event');
assert.ok(lifecycle.has('session_start') && lifecycle.has('session_shutdown'));

const forwarded = [];
const ui = {
  setStatus(key, text) {
    forwarded.push({ key, payload: JSON.parse(text) });
  },
};
const readyEvent = {
  v: 1,
  status: 'ready',
  providerId: 'openai-codex',
  capturedAt: 1700000000000,
  displayMode: 'remaining',
  accountEmail: 'private@example.com',
  accessToken: 'must-not-leak',
  windows: [
    {
      kind: 'hourly',
      label: '5h',
      remainingPercent: 84,
      usedPercent: 16,
      displayPercent: 84,
      windowMinutes: 300,
      resetsAt: 1700001800,
      resetCountdown: '30m',
      secretField: 'must-not-leak',
    },
    {
      kind: 'weekly',
      label: '1w',
      remainingPercent: 37,
      usedPercent: 63,
      displayPercent: 37,
      windowMinutes: 10080,
    },
  ],
};
// Event before session_start is remembered and republished once UI is available.
const modelA = { provider: 'opencode-go', id: 'deepseek-v4.1-flash' };
const modelB = { provider: 'opencode-go', id: 'deepseek-v4.1-lite' };
const bridgeStart = Date.now();
events.get('subscription-usage/status/v1')(readyEvent);
assert.equal(forwarded.length, 0);
lifecycle.get('session_start')({}, { ui, model: modelA });
assert.equal(forwarded.length, 1);
assert.equal(forwarded[0].key, 'ligma-companion-usage');
const payload = forwarded[0].payload;
assert.equal(payload.v, 1);
assert.equal(payload.status, 'ready');
assert.equal(payload.providerId, 'openai-codex');
assert.equal(payload.capturedAt, 1700000000000);
assert.equal(payload.windows.length, 2);
assert.equal(payload.model, 'opencode-go/deepseek-v4.1-flash', 'bridge must tag actual Pi context model identity');
assert.ok(Number.isFinite(payload.publishedAtMs) && payload.publishedAtMs >= bridgeStart && payload.publishedAtMs <= Date.now(), 'bridge must record publication time');
assert.deepEqual(Object.keys(payload.windows[0]).sort(), [
  'kind',
  'label',
  'remainingPercent',
  'resetCountdown',
  'resetsAt',
  'usedPercent',
  'windowMinutes',
]);
const bridgeJson = JSON.stringify(forwarded);
assert.equal(bridgeJson.includes('private@example.com'), false, 'bridge must strip account email');
assert.equal(bridgeJson.includes('must-not-leak'), false, 'bridge must strip credential/extra fields');
assert.equal(bridgeJson.includes('displayPercent'), false, 'bridge must strip non-display fields');

// Invalid / empty / unavailable events become sanitized unavailable.
events.get('subscription-usage/status/v1')({ v: 1, status: 'ready', windows: [] });
assert.deepEqual(forwarded.at(-1).payload, { v: 1, status: 'unavailable' });
events.get('subscription-usage/status/v1')({ v: 2, status: 'ready', windows: [readyEvent.windows[0]] });
assert.deepEqual(forwarded.at(-1).payload, { v: 1, status: 'unavailable' });
events.get('subscription-usage/status/v1')({
  v: 1,
  status: 'ready',
  providerId: 'p',
  capturedAt: 1,
  windows: Array.from({ length: 40 }, (_, i) => ({
    kind: 'hourly',
    label: `${i}h`,
    remainingPercent: 50,
    usedPercent: 50,
  })),
});
assert.equal(forwarded.at(-1).payload.windows.length, 32, 'bridge caps forwarded windows to 32');

// A same-provider model switch re-publishes the cached account report for the new model:
// publication time advances, real capturedAt stays intact, and the tagged model follows Pi context.
const switchAt = Date.now();
lifecycle.get('model_select')({ model: modelB }, { ui, model: modelB });
const republishedAt = Date.now();
events.get('subscription-usage/status/v1')({
  ...readyEvent,
  providerId: 'opencode-go',
  windows: [{ ...readyEvent.windows[0], remainingPercent: 55, usedPercent: 45 }],
});
const republished = forwarded.at(-1).payload;
assert.equal(republished.status, 'ready');
assert.equal(republished.model, 'opencode-go/deepseek-v4.1-lite');
assert.equal(republished.capturedAt, 1700000000000, 'must retain real capturedAt for display');
assert.ok(republished.publishedAtMs >= switchAt && republished.publishedAtMs >= republishedAt, 'republished cached observation gets fresh publication time');

// session_shutdown drops the UI handle; next event is retained and republished on reload.
lifecycle.get('session_shutdown')();
const beforeShutdown = forwarded.length;
events.get('subscription-usage/status/v1')({ v: 1, status: 'unavailable' });
assert.equal(forwarded.length, beforeShutdown);
lifecycle.get('session_start')({}, { ui });
assert.deepEqual(forwarded.at(-1).payload, { v: 1, status: 'unavailable' });

// 2. User-facing status seam: status-bar renders summary, all windows, reset time and unavailable state.
class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.type = '';
    this.value = '';
    this.placeholder = '';
    this._text = '';
    this._listeners = new Map();
  }
  set innerHTML(_v) {
    throw new Error('FORBIDDEN: innerHTML must never be used in Pi panel UI');
  }
  get textContent() {
    if (this.tagName === '#text') return this._text;
    return this._text + this.children.map(c => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v);
  }
  append(...nodes) {
    for (const n of nodes) this.children.push(n);
  }
  replaceChildren(...nodes) {
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  setAttribute(k, v) {
    const str = String(v);
    this.attributes.set(k, str);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k) {
    return this.attributes.get(k) ?? null;
  }
  focus() {}
  addEventListener(type, fn) {
    const list = this._listeners.get(type) ?? [];
    list.push(fn);
    this._listeners.set(type, list);
  }
  dispatch(type, event = {}) {
    if (type === 'click' && this.disabled) return;
    for (const fn of this._listeners.get(type) ?? []) fn(event);
  }
  click() {
    this.dispatch('click', { target: this });
  }
  matches(sel) {
    if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
    const attrMatch = sel.match(/^([a-zA-Z0-9_-]*)\[([^\]=]+)="([^"]+)"\]$/);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      return this.getAttribute(attr) === val;
    }
    return this.tagName === sel.toUpperCase();
  }
  querySelector(sel) {
    for (const child of this.children) {
      if (child.matches(sel)) return child;
      const deep = child.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    for (const child of this.children) {
      if (child.matches(sel)) out.push(child);
      out.push(...child.querySelectorAll(sel));
    }
    return out;
  }
}
globalThis.document = {
  createElement: tag => new FakeNode(tag.toUpperCase()),
  createElementNS: (_ns, tag) => new FakeNode(tag.toUpperCase()),
  createTextNode: text => {
    const n = new FakeNode('#text');
    n._text = String(text);
    return n;
  },
};

const {
  StatusBar,
  formatUsageSummary,
  formatUsageDetails,
  formatUsageWindowLabel,
  formatUsagePercent,
} = await import(pathToFileURL(resolve(dist, 'pi-panel', 'status-bar.js')).href);

assert.equal(formatUsageWindowLabel({ kind: 'hourly', label: '5h', windowMinutes: 300 }), '5 小时');
assert.equal(formatUsageWindowLabel({ kind: 'weekly', label: '1w' }), '7 天');
assert.equal(formatUsageWindowLabel({ kind: 'monthly', label: '1m' }), '30 天');
assert.equal(formatUsagePercent(84), '84');
assert.equal(formatUsagePercent(84.5), '84.5');

const root = document.createElement('section');
const bar = new StatusBar(root, {});
const summaryEl = root.querySelector('span[data-role="usage-summary"]');
const detailsEl = root.querySelector('div[data-role="usage-details"]');
const detailsPopover = root.querySelector('div[data-role="details-popover"]');
assert.ok(summaryEl.querySelector('svg'), '无额度时摘要应显示不可用状态图标 SVG');
assert.equal(summaryEl.textContent, '—', '无额度事件时摘要应紧凑显示 —');
assert.equal(summaryEl.getAttribute('title'), '额度不可用');
assert.equal(summaryEl.getAttribute('aria-label'), '额度不可用');
assert.ok(detailsEl.textContent.includes('订阅额度：额度不可用'));
// Clicking usage summary toggles details popover
assert.equal(detailsPopover.hidden, true);
summaryEl.click();
assert.equal(detailsPopover.hidden, false, '点击额度摘要应可打开详情弹层');
summaryEl.click();
assert.equal(detailsPopover.hidden, true, '再次点击额度摘要应可收起详情弹层');

const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const readyUsage = {
  available: true,
  providerId: 'openai-codex',
  capturedAt: Date.now() - 1000,
  windows: [
    { kind: 'hourly', label: '5h', remainingPercent: 84, usedPercent: 16, windowMinutes: 300, resetsAt, resetCountdown: '1h' },
    { kind: 'weekly', label: '1w', remainingPercent: 37, usedPercent: 63, windowMinutes: 10080 },
    { kind: 'monthly', label: '1m', remainingPercent: 80, usedPercent: 20, windowMinutes: 43200 },
  ],
  accountEmail: 'private@example.com',
  accessToken: 'must-not-leak',
};
assert.equal(formatUsageSummary(readyUsage), '5 小时剩 84% · 7 天剩 37%');
assert.equal(formatUsageSummary(readyUsage).includes('30 天'), false);
const detailText = formatUsageDetails(readyUsage);
assert.ok(detailText.includes('订阅额度：openai-codex'));
assert.ok(detailText.includes('5 小时：剩 84%（已用 16%）'));
assert.ok(detailText.includes('7 天：剩 37%（已用 63%）'));
assert.ok(detailText.includes('30 天：剩 80%（已用 20%）'));
assert.ok(detailText.includes('重置 '));
assert.equal(detailText.includes('private@example.com') || detailText.includes('must-not-leak'), false);

const model = { provider: 'opencode-go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000 };
bar.updateStatus({ model, usage: readyUsage, modelChangedAtMs: null });
assert.equal(summaryEl.getAttribute('aria-label'), '5 小时剩 84% · 7 天剩 37%');
assert.equal(summaryEl.querySelectorAll('svg').length, 2, '短窗口和周窗口应各自显示图标 SVG');
const usageChips = summaryEl.querySelectorAll('.pi-usage-chip');
assert.deepEqual(usageChips.map(c => c.textContent), ['84%', '37%'], '底部额度应紧凑显示各窗口剩余百分比');
assert.ok(usageChips[0].getAttribute('title').includes('5 小时剩 84%'));
assert.ok(usageChips[1].getAttribute('title').includes('7 天剩 37%'));
assert.ok(detailsEl.textContent.includes('30 天：剩 80%（已用 20%）'));
assert.ok(detailsEl.textContent.includes('重置 '));
assert.equal(detailsEl.textContent.includes('private@example.com') || detailsEl.textContent.includes('must-not-leak'), false);

// Switching to a same-provider model clears old usage and ignores a late event with older capturedAt.
const switchTime = Date.now();
bar.updateStatus({
  model: { provider: 'opencode-go', id: 'deepseek-v4.1-lite', name: 'DeepSeek V4.1 Lite', contextWindow: 500000 },
  usage: { ...readyUsage, providerId: 'opencode-go' },
  modelChangedAtMs: switchTime,
});
assert.equal(summaryEl.textContent, '—', '切换模型时旧额度不得显示（含同供应商）');
assert.equal(summaryEl.getAttribute('aria-label'), '额度不可用');
assert.ok(detailsEl.textContent.includes('订阅额度：额度不可用'));
assert.equal(detailsEl.textContent.includes('84%') || detailsEl.textContent.includes('37%'), false);

bar.updateStatus({
  usage: {
    ...readyUsage,
    providerId: 'opencode-go',
    capturedAt: switchTime + 10,
    windows: [
      { kind: 'hourly', label: '5h', remainingPercent: 55, usedPercent: 45, windowMinutes: 300 },
      { kind: 'weekly', label: '1w', remainingPercent: 22, usedPercent: 78, windowMinutes: 10080 },
    ],
  },
});
assert.equal(summaryEl.getAttribute('aria-label'), '5 小时剩 55% · 7 天剩 22%');
assert.deepEqual(summaryEl.querySelectorAll('.pi-usage-chip').map(c => c.textContent), ['55%', '22%']);
assert.ok(detailsEl.textContent.includes('5 小时：剩 55%（已用 45%）'));

// Genuinely republished cached observation for the targeted current model is accepted:
// old capturedAt stays for display, fresh publishedAtMs clears the model-switch barrier.
const cachedCapturedAt = switchTime - 5000;
const cachedUsage = {
  ...readyUsage,
  providerId: 'opencode-go',
  model: 'opencode-go/deepseek-v4.1-lite',
  capturedAt: cachedCapturedAt,
  publishedAtMs: switchTime + 50,
  windows: [
    { kind: 'hourly', label: '5h', remainingPercent: 66, usedPercent: 34, windowMinutes: 300 },
    { kind: 'weekly', label: '1w', remainingPercent: 33, usedPercent: 67, windowMinutes: 10080 },
  ],
};
bar.updateStatus({ usage: cachedUsage });
assert.equal(summaryEl.getAttribute('aria-label'), '5 小时剩 66% · 7 天剩 33%', '同一供应商切模型后应接受针对当前模型重新发布的缓存额度');
assert.deepEqual(summaryEl.querySelectorAll('.pi-usage-chip').map(c => c.textContent), ['66%', '33%']);
assert.ok(detailsEl.textContent.includes('5 小时：剩 66%（已用 34%）'));
const cachedDate = new Date(cachedCapturedAt);
const cachedClock = `${String(cachedDate.getHours()).padStart(2, '0')}:${String(cachedDate.getMinutes()).padStart(2, '0')}`;
assert.ok(detailsEl.textContent.includes(`额度更新时间：${cachedClock}`), '详情必须保留真实 capturedAt 显示');

// Late event from the previous model (even same provider and newer publication time) is ignored.
bar.updateStatus({
  usage: {
    ...cachedUsage,
    model: 'opencode-go/deepseek-v4.1-flash',
    publishedAtMs: switchTime + 100,
    windows: [{ kind: 'hourly', label: '5h', remainingPercent: 84, usedPercent: 16, windowMinutes: 300 }],
  },
});
assert.equal(summaryEl.textContent, '—', '同供应商旧模型迟到事件不得显示');
assert.equal(summaryEl.getAttribute('aria-label'), '额度不可用');
assert.equal(detailsEl.textContent.includes('84%'), false);

// Same target model but stale publication time also stays rejected.
bar.updateStatus({ usage: { ...cachedUsage, publishedAtMs: switchTime - 1 } });
assert.equal(summaryEl.textContent, '—', '目标模型但早于切换的发布仍不得显示');
assert.equal(summaryEl.getAttribute('aria-label'), '额度不可用');

bar.updateStatus({ usage: { available: false, providerId: null, capturedAt: 0, windows: [] } });
assert.equal(summaryEl.textContent, '—');
assert.equal(summaryEl.getAttribute('aria-label'), '额度不可用');
assert.ok(detailsEl.textContent.includes('订阅额度：额度不可用'));

// RPC refresh and extension events can be delivered by different native threads
bar.updateStatus({ usage: readyUsage, modelChangedAtMs: null, usageRevision: 2 });
bar.updateStatus({ usage: null, modelChangedAtMs: null, usageRevision: 1, model });
assert.equal(summaryEl.getAttribute('aria-label'), '5 小时剩 84% · 7 天剩 37%', '晚到的状态查询不得覆盖更新的额度');
bar.updateStatus({ usage: null, modelChangedAtMs: switchTime, usageRevision: 3 });
bar.updateStatus({ usage: readyUsage, modelChangedAtMs: null, usageRevision: 2 });
assert.equal(summaryEl.textContent, '—', '晚到的查询不得恢复已清除的旧额度');
assert.equal(summaryEl.getAttribute('aria-label'), '额度不可用');

console.log('PASS: #100 订阅额度桥接字段过滤、摘要短/周窗口、详情窗口与重置时间、切换清除与迟到事件守卫');
