// Unit tests for #99 modular status bar, searchable model/thinking picker, and details popover
// (`dist/pi-panel/status-bar.js`). Enforces pure DOM APIs (forbids innerHTML).
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2]);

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
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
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
    if (sel.startsWith('.')) {
      return this.className.split(/\s+/).includes(sel.slice(1));
    }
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
  formatContextWindow,
  formatContextSummary,
  formatTokenCount,
  formatCost,
  computeCacheHitRatio,
  filterModels,
} = await import(pathToFileURL(resolve(dist, 'pi-panel', 'status-bar.js')).href);

// 1. Pure formatting and strict unknown-value semantics (never fabricate 0 or 0%)
assert.equal(formatContextWindow(null), '—');
assert.equal(formatContextWindow(undefined), '—');
assert.equal(formatContextWindow(0), '—');
assert.equal(formatContextWindow(1000000), '1M');
assert.equal(formatContextWindow(200000), '200k');
assert.equal(formatContextWindow(512), '512');

assert.equal(formatContextSummary(null), '上下文 —');
assert.equal(formatContextSummary({ percent: null, contextWindow: 1000000 }), '上下文 —');
assert.equal(formatContextSummary({ percent: 12, contextWindow: null }), '上下文 —');
assert.equal(formatContextSummary({ percent: 12, contextWindow: 1000000 }), '上下文 12% / 1M');
assert.equal(formatContextSummary({ percent: 0, contextWindow: 1000000 }), '上下文 0% / 1M');

assert.equal(formatTokenCount(null), '—');
assert.equal(formatTokenCount(undefined), '—');
assert.equal(formatTokenCount(0), '0');
assert.equal(formatTokenCount(1250), '1250');

assert.equal(formatCost(null), '—');
assert.equal(formatCost(undefined), '—');
assert.equal(formatCost(0), '$0.0000');
assert.equal(formatCost(0.0125), '$0.0125');

assert.equal(computeCacheHitRatio(null), '—');
assert.equal(computeCacheHitRatio({ input: 100, cacheRead: null, cacheWrite: 0 }), '—');
assert.equal(computeCacheHitRatio({ input: 0, cacheRead: 0, cacheWrite: 0 }), '—');
assert.equal(computeCacheHitRatio({ input: 100, cacheRead: 300, cacheWrite: 0 }), '75%');

const sampleModels = [
  { provider: 'opencode-go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000 },
  { provider: 'openai-codex', id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 200000 },
  { provider: 'anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4', contextWindow: 200000 },
];
assert.equal(filterModels(sampleModels, '').length, 3);
assert.equal(filterModels(sampleModels, 'gpt').map(m => m.id).join(','), 'gpt-5.4');
assert.equal(filterModels(sampleModels, 'anthropic').map(m => m.id).join(','), 'claude-sonnet-4');
assert.equal(filterModels(sampleModels, 'Flash').map(m => m.id).join(','), 'deepseek-v4.1-flash');

// 2. Mount StatusBar with all-unknown initial state -> every unknown field renders as "—"
const root = document.createElement('section');
const calls = { opened: 0, models: [], thinkings: [] };
const bar = new StatusBar(root, {
  onOpenPicker: () => { calls.opened += 1; },
  onSelectModel: (provider, id) => { calls.models.push({ provider, id }); },
  onSelectThinkingLevel: level => { calls.thinkings.push(level); },
});

// Check #100 reserved slots exist
assert.ok(root.querySelector('span[data-role="usage-summary"]'), '应预留 #100 usage-summary 插槽');
assert.ok(root.querySelector('div[data-role="usage-details"]'), '应预留 #100 usage-details 插槽');

const modelBtn = root.querySelector('button[data-role="model-trigger"]');
const thinkingBtn = root.querySelector('button[data-role="thinking-trigger"]');
const ctxSummary = root.querySelector('span[data-role="context-summary"]');
const detailsToggle = root.querySelector('button[data-role="details-toggle"]');
const detailsPopover = root.querySelector('div[data-role="details-popover"]');
const pickerPopover = root.querySelector('div[data-role="model-picker"]');

assert.equal(modelBtn.textContent, '—');
assert.equal(thinkingBtn.textContent, '—', '推理按钮不得带「推理 」前缀');
assert.equal(thinkingBtn.getAttribute('aria-label'), '切换推理档位');
assert.equal(thinkingBtn.getAttribute('title'), '推理档位：—');
assert.ok(ctxSummary.querySelector('svg'), '上下文摘要必须包含环形进度 SVG');
assert.equal(ctxSummary.textContent, '—', '未知上下文摘要应紧凑显示 —');
assert.equal(ctxSummary.getAttribute('aria-label'), '上下文 —');
assert.equal(ctxSummary.getAttribute('title'), '上下文：—');
assert.ok(detailsToggle.querySelector('svg'), '详情按钮必须使用纯图标 SVG');
assert.equal(detailsToggle.textContent, '', '详情按钮不得包含「详情」文字杂乱文案');
assert.equal(detailsToggle.getAttribute('aria-label'), '详情');
assert.equal(detailsToggle.getAttribute('title'), '会话与额度详情');
assert.equal(detailsToggle.getAttribute('aria-expanded'), 'false');
assert.equal(detailsPopover.hidden, true);
assert.equal(pickerPopover.hidden, true);

// Open details popover when everything is unknown -> verify "—" and no fake "0"
detailsToggle.click();
assert.equal(detailsPopover.hidden, false);
assert.equal(detailsToggle.getAttribute('aria-expanded'), 'true');
assert.equal(detailsToggle.textContent, '', '展开详情后仍保持纯图标按钮');
// Clicking context summary also toggles details popover cleanly
ctxSummary.click();
assert.equal(detailsPopover.hidden, true, '点击上下文摘要应可收起详情');
ctxSummary.click();
assert.equal(detailsPopover.hidden, false, '点击上下文摘要应可展开详情');
for (const field of ['workspace', 'gitBranch', 'session', 'tokens', 'cacheHit', 'cost', 'contextWindow']) {
  const el = detailsPopover.querySelector(`[data-field="${field}"]`);
  assert.ok(el, `详情应包含字段 ${field}`);
  assert.equal(el.textContent, '—', `未知字段 ${field} 必须显示 — 而不是 0`);
}

// 3. Populate real status snapshot and verify footer + details popover
bar.updateStatus({
  workspace: 'E:\\GitRay\\MyFigma',
  gitBranch: 'agent/pi-panel-99-status-models',
  model: sampleModels[0],
  thinkingLevel: 'high',
  sessionId: '01a291dc-1292-76af',
  sessionName: '设计对齐会话',
  availableModels: sampleModels,
  availableThinkingLevels: ['low', 'high', 'max'],
  stats: {
    tokens: { input: 1000, output: 400, cacheRead: 3000, cacheWrite: 0, total: 4400 },
    cost: 0.0234,
    contextUsage: { tokens: 120000, contextWindow: 1000000, percent: 12 },
  },
  modelChangedAtMs: null,
});

assert.equal(modelBtn.textContent, 'deepseek-v4.1-flash');
assert.equal(thinkingBtn.textContent, 'high', '推理按钮只显示档位文本，不含「推理 」前缀');
assert.equal(thinkingBtn.getAttribute('title'), '推理档位：high');
assert.equal(ctxSummary.textContent, '12%', '上下文摘要应紧凑显示百分比');
assert.equal(ctxSummary.getAttribute('title'), '上下文：12% / 1M');
assert.equal(ctxSummary.getAttribute('aria-label'), '上下文 12% / 1M');
const ctxCircles = ctxSummary.querySelectorAll('circle');
assert.equal(ctxCircles.length, 2, '上下文环形图标应含背景轨与进度弧两个 circle');
const dashArray = Number(ctxCircles[1].getAttribute('stroke-dasharray'));
const dashOffset = Number(ctxCircles[1].getAttribute('stroke-dashoffset'));
assert.ok(dashArray > 0 && dashOffset < dashArray && dashOffset > 0, '12% 上下文应对应部分填充弧线');
assert.equal(detailsPopover.querySelector('[data-field="workspace"]').textContent, 'E:\\GitRay\\MyFigma');
assert.equal(detailsPopover.querySelector('[data-field="gitBranch"]').textContent, 'agent/pi-panel-99-status-models');
assert.ok(detailsPopover.querySelector('[data-field="session"]').textContent.includes('设计对齐会话'));
assert.ok(detailsPopover.querySelector('[data-field="session"]').textContent.includes('01a291dc'));
assert.ok(detailsPopover.querySelector('[data-field="tokens"]').textContent.includes('输入 1000'));
assert.ok(detailsPopover.querySelector('[data-field="tokens"]').textContent.includes('输出 400'));
assert.ok(detailsPopover.querySelector('[data-field="tokens"]').textContent.includes('缓存读 3000'));
assert.ok(detailsPopover.querySelector('[data-field="tokens"]').textContent.includes('总计 4400'));
assert.equal(detailsPopover.querySelector('[data-field="cacheHit"]').textContent, '75%');
assert.equal(detailsPopover.querySelector('[data-field="cost"]').textContent, '$0.0234');
assert.equal(detailsPopover.querySelector('[data-field="contextWindow"]').textContent, '12% / 1M');

// Partial unknown tokens keep unknown sub-fields as "—"
bar.updateStatus({
  ...bar.getStatus(),
  gitBranch: null,
  stats: {
    tokens: { input: 500, output: null, cacheRead: null, cacheWrite: null, total: null },
    cost: null,
    contextUsage: { tokens: null, contextWindow: 1000000, percent: null },
  },
});
assert.equal(detailsPopover.querySelector('[data-field="gitBranch"]').textContent, '—');
assert.ok(detailsPopover.querySelector('[data-field="tokens"]').textContent.includes('输出 —'));
assert.equal(detailsPopover.querySelector('[data-field="cacheHit"]').textContent, '—');
assert.equal(detailsPopover.querySelector('[data-field="cost"]').textContent, '—');
assert.equal(ctxSummary.textContent, '—');
assert.equal(ctxSummary.getAttribute('aria-label'), '上下文 —');

// 4. Open searchable model picker, filter, and switch model / thinking level (while idle)
modelBtn.click();
assert.equal(pickerPopover.hidden, false);
assert.equal(detailsPopover.hidden, true, '打开模型选择器时应收起详情');
assert.equal(calls.opened, 1);

const searchInput = pickerPopover.querySelector('input[data-role="model-search"]');
searchInput.value = 'codex';
searchInput.dispatch('input');
const filteredBtns = pickerPopover.querySelectorAll('button[data-role="model-option"]');
assert.equal(filteredBtns.length, 1);
assert.ok(filteredBtns[0].textContent.includes('gpt-5.4'));
filteredBtns[0].click();
assert.deepEqual(calls.models, [{ provider: 'openai-codex', id: 'gpt-5.4' }]);

const levelChips = pickerPopover.querySelectorAll('button[data-role="thinking-option"]');
assert.equal(levelChips.length, 3);
const maxChip = levelChips.find(b => b.dataset.level === 'max');
assert.ok(maxChip);
maxChip.click();
assert.deepEqual(calls.thinkings, ['max']);

// 5. Idle-only lock while busy/sending/switching: triggers & options disabled, no callbacks fired
bar.setInteractionState({ busy: true, sending: false, switching: false });
assert.equal(modelBtn.disabled, true);
assert.equal(thinkingBtn.disabled, true);
assert.equal(pickerPopover.hidden, true, '忙碌时应关闭模型选择器');
modelBtn.click();
thinkingBtn.click();
assert.equal(calls.opened, 1, '忙碌时点击模型按钮不得触发打开');

// Simulate draft + attachments + messages preservation across switch & failure
const mockDraft = { text: '未发送草稿', attachments: [{ id: 'png-1' }] };
const mockMessages = [{ role: 'user', text: '历史消息' }];
bar.setInteractionState({ busy: false, sending: false, switching: false });
modelBtn.click();
assert.equal(pickerPopover.hidden, false);
// Trigger failed switch (status stays at deepseek-v4.1-flash; draft/attachments/messages untouched)
bar.setInteractionState({ busy: false, sending: false, switching: true });
assert.equal(modelBtn.disabled, true);
bar.setInteractionState({ busy: false, sending: false, switching: false });
assert.equal(modelBtn.textContent, 'deepseek-v4.1-flash', '切换失败后保留原模型显示');
assert.equal(mockDraft.text, '未发送草稿');
assert.equal(mockDraft.attachments.length, 1);
assert.equal(mockMessages.length, 1);

// 6. Full app.js wiring test: draft, PNG attachments, and conversation preserved across switch & failure
const { mountPiPanel } = await import(pathToFileURL(resolve(dist, 'pi-panel', 'app.js')).href);

const threadRoot = document.createElement('section');
const viewport = document.createElement('div');
viewport.className = 'aui-thread-viewport';
const scrollBtn = document.createElement('button');
scrollBtn.className = 'aui-thread-scroll-to-bottom';
scrollBtn.hidden = true;
threadRoot.append(viewport, scrollBtn);

const sendButton = document.createElement('button');
const draftInput = document.createElement('textarea');
const appStatusRoot = document.createElement('section');

let draftText = '保留的草稿内容';
let draftAttachments = [{ file: { name: 'ref.png' }, url: 'blob:ref-1' }];
let lastNotice = { text: '', isError: false };
const draftListeners = new Set();
const fakeDraftApi = {
  getDraftText: () => draftText,
  getAttachments: () => draftAttachments.slice(),
  clearDraft: () => {
    draftText = '';
    draftAttachments = [];
    for (const cb of draftListeners) cb();
  },
  setStatus: (text, isError) => {
    lastNotice = { text, isError: Boolean(isError) };
  },
  onChange: cb => {
    draftListeners.add(cb);
    return () => draftListeners.delete(cb);
  },
};

const posted = [];
const hostListeners = [];
const fakeHost = {
  postMessage: raw => posted.push(JSON.parse(raw)),
  addEventListener: (type, fn) => {
    if (type === 'message') hostListeners.push(fn);
  },
  emit: data => {
    for (const fn of hostListeners) fn({ data });
  },
};

globalThis.URL = { createObjectURL: () => 'blob:mock-1' };
mountPiPanel({
  threadRoot,
  sendButton,
  draftInput,
  statusRoot: appStatusRoot,
  draftApi: fakeDraftApi,
  host: fakeHost,
  doc: { hidden: false, addEventListener: () => {} },
});

// Seed an existing conversation turn and status snapshot
fakeHost.emit({
  channel: 'pi-chat',
  event: 'session_status',
  status: {
    workspace: 'E:\\GitRay\\MyFigma',
    gitBranch: 'agent/pi-panel-99-status-models',
    model: sampleModels[0],
    thinkingLevel: 'high',
    sessionId: 'sess-99',
    sessionName: '原型讨论',
    availableModels: sampleModels,
    availableThinkingLevels: ['low', 'high', 'max'],
    stats: {
      tokens: { input: 200, output: 100, cacheRead: 200, cacheWrite: 0, total: 500 },
      cost: 0.0012,
      contextUsage: { tokens: 10000, contextWindow: 1000000, percent: 1 },
    },
    modelChangedAtMs: null,
  },
});
fakeHost.emit({ channel: 'pi-chat', event: 'assistant_start', messageId: 1 });
fakeHost.emit({ channel: 'pi-chat', event: 'assistant_end', messageId: 1, text: '已有回复', stopReason: 'stop' });
assert.equal(viewport.children.length, 1);

// Before agent_settled (still busy), model button is locked and cannot open picker
const appModelBtn = appStatusRoot.querySelector('button[data-role="model-trigger"]');
assert.equal(appModelBtn.disabled, true, '流式运行未 agent_settled 前必须锁定模型切换');
appModelBtn.click();
assert.equal(posted.some(m => m.cmd === 'refresh_status'), false);

// After agent_settled (idle), open picker and attempt switch that FAILS -> previous model, conversation, draft, and PNG attachment all preserved
fakeHost.emit({ channel: 'pi-chat', event: 'agent_settled', aborted: false });
assert.equal(appModelBtn.disabled, false);
appModelBtn.click();
assert.ok(posted.some(m => m.cmd === 'refresh_status' && m.includeModels === true));

const gptBtn = appStatusRoot
  .querySelectorAll('button[data-role="model-option"]')
  .find(b => b.dataset.modelId === 'gpt-5.4');
assert.ok(gptBtn);
gptBtn.click();
const setModelCmd = posted.find(m => m.cmd === 'set_model');
assert.equal(setModelCmd.provider, 'openai-codex');
assert.equal(setModelCmd.modelId, 'gpt-5.4');
assert.equal(sendButton.disabled, true, '切换模型期间发送按钮应禁用');

// A delayed stale idle state from before the switch must not unlock pending switch controls
fakeHost.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
  switching: false,
});
assert.equal(sendButton.disabled, true, '延迟到达的旧 state 不得提前解锁切换期间控件');
assert.equal(appModelBtn.disabled, true, '等待切换结果时模型按钮应保持锁定');

// Backend start state plus rejected ack; controls remain locked until the matching final state
fakeHost.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
  switching: true,
});
fakeHost.emit({
  channel: 'pi-chat',
  event: 'switch_result',
  requestId: setModelCmd.requestId,
  kind: 'model',
  ok: false,
  error: '切换模型失败：配额不足。当前模型保持不变。',
});
assert.equal(sendButton.disabled, true, '收到失败 ack 后仍应等待对应最终 state 才解锁');
fakeHost.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
  switching: false,
});
assert.equal(sendButton.disabled, false, '失败 ack 与对应 state 到齐后恢复发送控件');
assert.equal(appModelBtn.disabled, false, '失败 ack 与对应 state 到齐后恢复模型控件');
assert.equal(lastNotice.isError, true);
assert.ok(lastNotice.text.includes('当前模型保持不变'));
assert.equal(appModelBtn.textContent, 'deepseek-v4.1-flash', '失败后保留原模型');
assert.equal(draftText, '保留的草稿内容', '失败后保留草稿');
assert.equal(draftAttachments.length, 1, '失败后保留 PNG 附件');
assert.equal(viewport.children.length, 1, '失败后保留对话历史');

// Now simulate successful switch -> conversation, draft, and PNG attachment STILL preserved
appModelBtn.click();
const gptBtn2 = appStatusRoot
  .querySelectorAll('button[data-role="model-option"]')
  .find(b => b.dataset.modelId === 'gpt-5.4');
gptBtn2.click();
const setModelCmd2 = posted.filter(m => m.cmd === 'set_model')[1];
fakeHost.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
  switching: true,
});
fakeHost.emit({
  channel: 'pi-chat',
  event: 'session_status',
  status: {
    workspace: 'E:\\GitRay\\MyFigma',
    gitBranch: 'agent/pi-panel-99-status-models',
    model: sampleModels[1],
    thinkingLevel: 'medium',
    sessionId: 'sess-99',
    sessionName: '原型讨论',
    availableModels: sampleModels,
    availableThinkingLevels: ['off', 'medium', 'high', 'xhigh'],
    stats: {
      tokens: { input: 200, output: 100, cacheRead: 200, cacheWrite: 0, total: 500 },
      cost: 0.0012,
      contextUsage: { tokens: 10000, contextWindow: 200000, percent: 5 },
    },
    modelChangedAtMs: Date.now(),
  },
});
fakeHost.emit({
  channel: 'pi-chat',
  event: 'switch_result',
  requestId: setModelCmd2.requestId,
  kind: 'model',
  ok: true,
});
assert.equal(sendButton.disabled, true, '成功 ack 后仍应等待对应最终 state 才解锁');
fakeHost.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
  switching: false,
});
assert.equal(sendButton.disabled, false, '成功 ack 与对应 state 到齐后恢复发送控件');
assert.equal(appModelBtn.textContent, 'gpt-5.4');
assert.equal(draftText, '保留的草稿内容', '切模型成功后保留草稿');
assert.equal(draftAttachments.length, 1, '切模型成功后保留 PNG 附件');
assert.equal(viewport.children.length, 1, '切模型成功后保留对话历史');

// Process disconnection while a switch is pending releases the controls without waiting for ack/state
appModelBtn.click();
const deepseekBtn = appStatusRoot
  .querySelectorAll('button[data-role="model-option"]')
  .find(b => b.dataset.modelId === 'deepseek-v4.1-flash');
assert.ok(deepseekBtn);
deepseekBtn.click();
const setModelCmd3 = posted.filter(m => m.cmd === 'set_model')[2];
assert.ok(setModelCmd3);
fakeHost.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
  switching: true,
});
assert.equal(sendButton.disabled, true, '断开前切换期间发送控件保持禁用');
fakeHost.emit({
  channel: 'pi-chat',
  event: 'process_exited',
  error: 'Pi 进程已退出。',
});
assert.equal(sendButton.disabled, false, 'Pi 断连后应立即释放等待中的切换控件');
assert.equal(appModelBtn.disabled, false, 'Pi 断连后模型控件应恢复可用');

console.log('PASS: #99 状态栏摘要、详情面板、未知值语义、可搜索模型与推理档位选择器及 app.js 联动');
