// Unit test for #98 Pi panel UI lifecycle: Stop, New Session, hide/show persistence, no auto-send.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2]);

// 0. Verify HTML declares 「新建会话」, unified composer card, and single shared Send/Stop icon button
const html = readFileSync(resolve(dist, 'pi-draft.html'), 'utf8');
assert.match(html, /aria-label="新建会话"/, 'pi-draft.html 必须包含「新建会话」按钮');
assert.match(html, /class="pi-composer-box"/, 'pi-draft.html 必须使用统一输入卡片 .pi-composer-box');
assert.match(html, /class="pi-send"[^>]*data-mode="send"/, 'pi-draft.html 必须包含单一发送/停止图标按钮');
assert.doesNotMatch(html, /class="pi-stop"/, 'pi-draft.html 不得保留独立的 .pi-stop 按钮');
assert.match(html, /<p role="status"[^>]*data-idle="true"/, '默认空闲状态提示应标记 data-idle="true"');

// Minimal DOM shim (explicitly forbids innerHTML writes)
class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this._text = '';
    this._listeners = new Map();
  }
  set innerHTML(_v) {
    throw new Error('FORBIDDEN: innerHTML must never be used');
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
    this.attributes.set(k, String(v));
  }
  getAttribute(k) {
    return this.attributes.get(k) ?? null;
  }
  addEventListener(type, fn) {
    const list = this._listeners.get(type) ?? [];
    list.push(fn);
    this._listeners.set(type, list);
  }
  dispatch(type, event = {}) {
    for (const fn of this._listeners.get(type) ?? []) fn(event);
  }
  matches(sel) {
    if (sel.startsWith('.')) {
      return this.className.split(/\s+/).includes(sel.slice(1));
    }
    const attrMatch = sel.match(/^([a-z]+)?\[aria-label="([^"]+)"\]$/);
    if (attrMatch) {
      const [, tag, label] = attrMatch;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      return this.getAttribute('aria-label') === label;
    }
    if (/^[a-z]+$/i.test(sel)) {
      return this.tagName === sel.toUpperCase();
    }
    return false;
  }
  querySelector(sel) {
    for (const child of this.children) {
      if (child.matches(sel)) return child;
      const deep = child.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
}

const body = new FakeNode('BODY');
const header = new FakeNode('HEADER');
const newSessionBtn = new FakeNode('BUTTON');
newSessionBtn.className = 'pi-new-session';
newSessionBtn.setAttribute('aria-label', '新建会话');
newSessionBtn.textContent = '新建会话';
header.append(newSessionBtn);

const threadRoot = new FakeNode('SECTION');
threadRoot.className = 'aui-thread-root';
const viewport = new FakeNode('DIV');
viewport.className = 'aui-thread-viewport';
const scrollBtn = new FakeNode('BUTTON');
scrollBtn.className = 'aui-thread-scroll-to-bottom';
scrollBtn.hidden = true;
threadRoot.append(viewport, scrollBtn);

const draftInput = new FakeNode('TEXTAREA');
draftInput.setAttribute('aria-label', 'Pi 草稿');
const actionBtn = new FakeNode('BUTTON');
actionBtn.className = 'pi-send';
actionBtn.dataset.mode = 'send';
actionBtn.setAttribute('aria-label', '发送');
body.append(header, threadRoot, draftInput, actionBtn);

const docListeners = new Map();
globalThis.document = {
  readyState: 'complete',
  hidden: false,
  createElement: tag => new FakeNode(tag.toUpperCase()),
  createElementNS: (_ns, tag) => new FakeNode(tag.toUpperCase()),
  createTextNode: text => {
    const n = new FakeNode('#text');
    n._text = String(text);
    return n;
  },
  querySelector: sel => body.querySelector(sel),
  addEventListener: (type, fn) => {
    const list = docListeners.get(type) ?? [];
    list.push(fn);
    docListeners.set(type, list);
  },
  dispatchVisibilityChange: () => {
    for (const fn of docListeners.get('visibilitychange') ?? []) fn({});
  },
};

const createdUrls = [];
const revokedUrls = [];
globalThis.URL = {
  createObjectURL: blob => {
    const url = `blob:lifecycle-${createdUrls.length + 1}-${blob.type}`;
    createdUrls.push(url);
    return url;
  },
  revokeObjectURL: url => {
    revokedUrls.push(url);
  },
};

const pngBytes = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC',
    'base64',
  ),
);
globalThis.FileReader = class {
  readAsArrayBuffer(file) {
    this.result = file._bytes.buffer;
    this.onload?.();
  }
};

const posted = [];
const hostListeners = new Map();
const host = {
  postMessage: raw => posted.push(JSON.parse(raw)),
  addEventListener: (type, fn) => {
    const list = hostListeners.get(type) ?? [];
    list.push(fn);
    hostListeners.set(type, list);
  },
  emit: data => {
    for (const fn of hostListeners.get('message') ?? []) fn({ data });
  },
};

const draftChangeListeners = new Set();
let draftText = '';
let draftAttachments = [];
let lastStatus = { text: '', isError: false };
const notifyDraftChange = () => {
  for (const cb of draftChangeListeners) cb();
};

globalThis.window = {
  chrome: { webview: host },
  MyFigmaPiDraft: {
    getDraftText: () => draftText,
    getAttachments: () => draftAttachments.slice(),
    clearDraft: () => {
      draftText = '';
      draftAttachments = [];
      notifyDraftChange();
    },
    setStatus: (text, isError = false) => {
      lastStatus = { text, isError };
    },
    onChange: cb => {
      draftChangeListeners.add(cb);
      return () => draftChangeListeners.delete(cb);
    },
  },
};

await import(pathToFileURL(resolve(dist, 'pi-panel', 'app.js')).href);

// Initial idle state: single pure-icon Send button
assert.equal(actionBtn.dataset.mode, 'send', '空闲时单按钮应为发送模式');
assert.equal(actionBtn.getAttribute('aria-label'), '发送');
assert.equal(actionBtn.textContent, '', '发送/停止按钮应为纯图标，不含文字');
assert.ok(actionBtn.querySelector('svg') && actionBtn.querySelector('path'), '发送态应渲染向上箭头 SVG');
assert.equal(newSessionBtn.disabled, false, '空闲时新建会话按钮应可用');
assert.equal(actionBtn.disabled, true, '草稿为空时发送按钮应禁用');
assert.equal(posted.filter(m => m.cmd === 'ready').length, 1, '初始化应发送 ready 同步状态');

// 1. Enter text + attachment and send
draftText = '帮我检查版式';
draftAttachments = [{ file: { _bytes: pngBytes }, url: 'blob:att-1' }];
notifyDraftChange();
assert.equal(actionBtn.disabled, false);

actionBtn.dispatch('click');
await Promise.resolve();
await Promise.resolve();

const sendMsg = posted.find(m => m.cmd === 'send');
assert.ok(sendMsg, '点击发送应发出 send 命令');
assert.equal(actionBtn.dataset.mode, 'stop', '发送中按钮应原地切换为停止模式');
assert.equal(actionBtn.getAttribute('aria-label'), '停止');
assert.equal(actionBtn.textContent, '', '停止态仍为纯图标');
assert.ok(actionBtn.querySelector('svg') && actionBtn.querySelector('rect'), '停止态应渲染方块停止 SVG');
assert.equal(actionBtn.disabled, false, '发送中停止按钮应可点击');
assert.equal(newSessionBtn.disabled, true, '任务运行中应禁用新建会话按钮');

// Host confirms started + streams first delta
host.emit({
  channel: 'pi-chat',
  event: 'send_result',
  requestId: sendMsg.requestId,
  ok: true,
  disposition: 'started',
});
host.emit({ channel: 'pi-chat', event: 'assistant_start', messageId: 1 });
host.emit({ channel: 'pi-chat', event: 'text_delta', messageId: 1, delta: '第一段分析' });

assert.equal(draftText, '', '发送成功后草稿应清空');
assert.equal(draftAttachments.length, 0, '发送成功后附件应清空');
assert.equal(actionBtn.dataset.mode, 'stop', '流式回复中保持停止模式');
assert.equal(actionBtn.disabled, false, '流式回复中停止按钮可点击');
assert.equal(newSessionBtn.disabled, true, '流式回复中新建会话保持禁用');

// 2. User drafts next prompt + attachment, then switches away (panel hidden) and returns
draftText = '切页后保留的草稿';
draftAttachments = [{ file: { _bytes: pngBytes }, url: 'blob:att-keep' }];
notifyDraftChange();
const sentCountBeforeHide = posted.length;

document.hidden = true;
document.dispatchVisibilityChange();
assert.equal(posted.length, sentCountBeforeHide, '隐藏面板不得发送 abort、prompt 或任何命令');

// Stream continues while panel is hidden
host.emit({ channel: 'pi-chat', event: 'text_delta', messageId: 1, delta: ' · 隐藏期间持续输出' });

// Re-open panel (visible again)
document.hidden = false;
document.dispatchVisibilityChange();
const afterShowCommands = posted.slice(sentCountBeforeHide);
assert.deepEqual(
  afterShowCommands.map(c => c.cmd),
  ['ready'],
  '重新打开面板只应同步 ready 状态，不得自动发送新文件或提示词',
);
assert.equal(draftText, '切页后保留的草稿', '重新打开面板应保留未发送草稿');
assert.equal(draftAttachments.length, 1, '重新打开面板应保留待发送附件');
assert.ok(
  viewport.textContent.includes('隐藏期间持续输出'),
  '重新打开面板应立即看到运行中持续流式输出的内容',
);

// 3. Click shared button in stop mode -> sends abort -> settles cleanly -> returns to send mode
actionBtn.dispatch('click');
const abortMsg = posted.find(m => m.cmd === 'abort');
assert.ok(abortMsg, '点击停止应发出 abort 命令');
assert.equal(actionBtn.dataset.mode, 'stop');
assert.equal(actionBtn.disabled, true, '停止处理中应禁用按钮防重入');
assert.equal(actionBtn.textContent, '', '停止处理中仍为纯图标');

host.emit({
  channel: 'pi-chat',
  event: 'assistant_end',
  messageId: 1,
  text: '第一段分析 · 隐藏期间持续输出',
  stopReason: 'aborted',
});
host.emit({ channel: 'pi-chat', event: 'agent_settled', aborted: true });
host.emit({
  channel: 'pi-chat',
  event: 'abort_result',
  requestId: abortMsg.requestId,
  ok: true,
});
host.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
});

assert.equal(actionBtn.dataset.mode, 'send', '停止完成后应切回发送模式');
assert.equal(actionBtn.getAttribute('aria-label'), '发送');
assert.ok(actionBtn.querySelector('path'), '切回发送模式后应恢复向上箭头 SVG');
assert.equal(newSessionBtn.disabled, false, '停止完成后新建会话应恢复可用');
assert.equal(actionBtn.disabled, false, '停止完成后保留草稿即可继续发送');
const abortedArticle = viewport.children[1];
assert.equal(abortedArticle.dataset.aborted, 'true', '中止的回复应标记 data-aborted=true');
assert.ok(abortedArticle.textContent.includes('已停止'), '中止的回复应显示清晰停止标记');

// 4. Explicit 「新建会话」: cancelled=true preserves messages; ok=true clears history
const countBeforeNewSession = viewport.children.length;
assert.ok(countBeforeNewSession >= 2);
newSessionBtn.dispatch('click');
const ns1 = posted.find(m => m.cmd === 'new_session');
assert.ok(ns1, '点击新建会话应发出 new_session 命令');
assert.equal(newSessionBtn.disabled, true, '新建会话进行中应禁用按钮');

host.emit({
  channel: 'pi-chat',
  event: 'new_session_result',
  requestId: ns1.requestId,
  ok: false,
  cancelled: true,
  error: '新建会话已取消，当前对话已保留。',
});
host.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
});
assert.equal(viewport.children.length, countBeforeNewSession, '新建会话被取消不得清空当前对话');
assert.equal(newSessionBtn.disabled, false);

// Now succeed new_session
newSessionBtn.dispatch('click');
const ns2 = posted.filter(m => m.cmd === 'new_session')[1];
assert.ok(ns2, '再次点击应发出新的 new_session 命令');
host.emit({
  channel: 'pi-chat',
  event: 'new_session_result',
  requestId: ns2.requestId,
  ok: true,
  cancelled: false,
});
host.emit({
  channel: 'pi-chat',
  event: 'state',
  busy: false,
  sending: false,
  stopping: false,
  resetting: false,
});
assert.equal(viewport.children.length, 0, '新建会话成功后应清空当前面板对话历史');
assert.ok(revokedUrls.length >= 1, '清空历史时应释放旧图片 Blob URL');
assert.equal(draftText, '切页后保留的草稿', '新建会话只清历史，不破坏用户正在编辑的草稿');
assert.ok(lastStatus.text.includes('新会话'), `应提示已开启新会话，实际=${lastStatus.text}`);

// Subsequent prompt immediately after new_session succeeds
actionBtn.dispatch('click');
await Promise.resolve();
await Promise.resolve();
assert.equal(posted.filter(m => m.cmd === 'send').length, 2, '新建会话后应可立即发送下一轮消息');

console.log('PASS: #98 生命周期 UI（切页保留任务与草稿、停止任务、新建会话及取消保护、零自动发送）');
