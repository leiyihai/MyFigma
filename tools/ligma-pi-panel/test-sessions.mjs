// Unit tests for top header session bar: display, inline rename, history popover switching,
// and full `session_hydrated` message + generated image card replay (zero innerHTML).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2]);

// 0. Static checks on HTML & session-bar.js
const html = readFileSync(resolve(dist, 'pi-draft.html'), 'utf8');
assert.match(html, /data-role="session-bar"/, 'pi-draft.html 必须包含 session-bar 顶栏');
assert.match(html, /aria-label="当前会话名称"/, 'pi-draft.html 必须包含当前会话名称按钮');
assert.match(html, /aria-label="重命名会话"/, 'pi-draft.html 必须包含重命名会话按钮');
assert.match(html, /aria-label="历史会话"/, 'pi-draft.html 必须包含历史会话按钮');
assert.match(html, /aria-label="新建会话"/, 'pi-draft.html 必须包含新建会话按钮');

const sessionBarSource = readFileSync(resolve(dist, 'pi-panel', 'session-bar.js'), 'utf8');
assert.doesNotMatch(sessionBarSource, /\.innerHTML\s*=/, 'session-bar.js 不得使用 innerHTML');

// Minimal DOM shim forbidding innerHTML
class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.draggable = true;
    this.open = false;
    this.value = '';
    this.placeholder = '';
    this.title = '';
    this.src = '';
    this.alt = '';
    this.style = {};
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this._text = '';
    this._listeners = new Map();
    this.parentNode = null;
    this.focused = false;
    this.selected = false;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 140, height: 96, right: 140, bottom: 96 };
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get parentElement() { return this.parentNode; }
  set innerHTML(_v) { throw new Error('FORBIDDEN: innerHTML must never be used'); }
  get textContent() {
    if (this.tagName === '#text') return this._text;
    return this._text + this.children.map(c => c.textContent).join('');
  }
  set textContent(v) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = String(v);
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n.parentNode) {
        const idx = n.parentNode.children.indexOf(n);
        if (idx >= 0) n.parentNode.children.splice(idx, 1);
      }
      n.parentNode = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'title') this.title = String(v);
    if (k === 'class') this.className = String(v);
  }
  getAttribute(k) {
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  addEventListener(type, fn) {
    const list = this._listeners.get(type) ?? [];
    list.push(fn);
    this._listeners.set(type, list);
  }
  dispatch(type, event = {}) {
    if (!event.target) event.target = this;
    for (const fn of [...(this._listeners.get(type) ?? [])]) fn(event);
  }
  focus() { this.focused = true; }
  select() { this.selected = true; }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  matches(sel) {
    if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
    const attrMatch = sel.match(/^([a-z]+)?\[([^\]=]+)="([^"]+)"\]$/);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      return this.getAttribute(attr) === val;
    }
    if (/^[a-z]+$/i.test(sel)) return this.tagName === sel.toUpperCase();
    return false;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel) {
    const out = [];
    for (const child of this.children) {
      if (child.matches(sel)) out.push(child);
      out.push(...child.querySelectorAll(sel));
    }
    return out;
  }
}

const body = new FakeNode('BODY');
const header = new FakeNode('HEADER');
header.className = 'pi-header';
header.setAttribute('data-role', 'session-bar');

const headerMain = new FakeNode('DIV');
headerMain.className = 'pi-header-main';
const titleBtn = new FakeNode('BUTTON');
titleBtn.className = 'pi-session-title';
titleBtn.setAttribute('data-role', 'session-title');
titleBtn.setAttribute('aria-label', '当前会话名称');
titleBtn.textContent = '新会话';
const renameBtn = new FakeNode('BUTTON');
renameBtn.className = 'pi-icon-btn pi-session-rename-btn';
renameBtn.setAttribute('data-role', 'session-rename-btn');
renameBtn.setAttribute('aria-label', '重命名会话');
const renameInput = new FakeNode('INPUT');
renameInput.className = 'pi-session-rename-input';
renameInput.setAttribute('data-role', 'session-rename-input');
renameInput.setAttribute('aria-label', '会话名称');
renameInput.hidden = true;
headerMain.append(titleBtn, renameBtn, renameInput);

const headerActions = new FakeNode('DIV');
headerActions.className = 'pi-header-actions';
const historyBtn = new FakeNode('BUTTON');
historyBtn.className = 'pi-icon-btn pi-history-btn';
historyBtn.setAttribute('data-role', 'history-btn');
historyBtn.setAttribute('aria-label', '历史会话');
historyBtn.setAttribute('aria-expanded', 'false');
const newSessionBtn = new FakeNode('BUTTON');
newSessionBtn.className = 'pi-icon-btn pi-new-session';
newSessionBtn.setAttribute('aria-label', '新建会话');
headerActions.append(historyBtn, newSessionBtn);

const sessionPopover = new FakeNode('DIV');
sessionPopover.className = 'pi-session-popover';
sessionPopover.setAttribute('data-role', 'session-popover');
sessionPopover.hidden = true;

header.append(headerMain, headerActions, sessionPopover);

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
const sendBtn = new FakeNode('BUTTON');
sendBtn.className = 'pi-send';
sendBtn.dataset.mode = 'send';
sendBtn.setAttribute('aria-label', '发送');
body.append(header, threadRoot, draftInput, sendBtn);

const docListeners = new Map();
const winListeners = new Map();
const doc = {
  readyState: 'complete',
  hidden: false,
  body,
  documentElement: new FakeNode('HTML'),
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
  dispatch: (type, event = {}) => {
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(event);
  },
};
globalThis.document = doc;
globalThis.window = {
  innerWidth: 306,
  innerHeight: 640,
  addEventListener: (type, fn) => {
    const list = winListeners.get(type) ?? [];
    list.push(fn);
    winListeners.set(type, list);
  },
  dispatch: (type, event = {}) => {
    for (const fn of [...(winListeners.get(type) ?? [])]) fn(event);
  },
};

let blobSeq = 0;
const origCreateObjectURL = URL.createObjectURL;
const origRevokeObjectURL = URL.revokeObjectURL;
URL.createObjectURL = () => `blob:test-sess-${++blobSeq}`;
URL.revokeObjectURL = () => {};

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

let lastStatus = '';
const draftApi = {
  getDraftText: () => '',
  getAttachments: () => [],
  clearDraft: () => {},
  setStatus: (text, isError) => { lastStatus = `${isError ? 'ERR:' : 'OK:'}${text}`; },
  onChange: () => {},
};

const PNG_16X16 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC';

try {
  const { mountPiPanel } = await import(pathToFileURL(resolve(dist, 'pi-panel', 'app.js')).href);
  const mounted = mountPiPanel({
    headerRoot: header,
    threadRoot,
    sendButton: sendBtn,
    newSessionButton: newSessionBtn,
    draftInput,
    draftApi,
    host: fakeHost,
    doc,
  });
  assert.ok(mounted && mounted.sessionBar, 'mountPiPanel 必须挂载 sessionBar');
  assert.ok(historyBtn.children.length > 0, '历史会话按钮应渲染 SVG 图标');
  assert.ok(newSessionBtn.children.length > 0, '新建会话按钮应渲染 SVG 图标');
  assert.ok(renameBtn.children.length > 0, '重命名按钮应渲染 SVG 图标');
  assert.equal(titleBtn.textContent, '新会话', '默认标题应为「新会话」');
  posted.length = 0;

  // 1. session_hydrated replays user/assistant/tools/generated image cards & sets header title fallback
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'session_hydrated',
    sessionId: 'sess-1',
    sessionFile: '2026-01-02_sess1.jsonl',
    sessionName: null,
    messages: [
      {
        role: 'user',
        turnId: 1,
        text: '帮我做一个暗色 HUD 徽章',
        images: [{ data: PNG_16X16, mimeType: 'image/png' }],
      },
      {
        role: 'assistant',
        turnId: 1,
        messageId: 1,
        text: '',
        thinking: '',
        stopReason: 'toolUse',
        tools: [{ id: 'tc-1', name: 'bash', status: '完成', args: 'render out.png', detail: 'ok', isError: false }],
        generatedImages: [{
          imageId: 41,
          turnId: 1,
          messageId: 1,
          mimeType: 'image/png',
          width: 24,
          height: 18,
          data: PNG_16X16,
          source: 'code-render',
          toolName: 'read',
        }],
      },
      {
        role: 'assistant',
        turnId: 1,
        messageId: 2,
        text: '已经生成好了。',
        thinking: '构思配色',
        stopReason: 'stop',
        tools: [],
        generatedImages: [],
      },
    ],
  });

  assert.equal(titleBtn.textContent, '帮我做一个暗色 HUD 徽章', '无显式会话名时标题应回退为首条用户消息预览');
  assert.equal(viewport.querySelectorAll('.aui-user-message').length, 1);
  assert.equal(viewport.querySelectorAll('.aui-assistant-message').length, 2);
  const msg2 = viewport.querySelectorAll('.aui-assistant-message')[1];
  const card = msg2.querySelector('.pi-image-card');
  assert.ok(card, '恢复后的生成图卡片必须挂在本轮最终助手回复下方');

  // Restored card supports drag, lightbox Ctrl+C, and right-click ['复制图片', '查看大图'] (NO 插入当前页面)
  const previewBtn = card.querySelector('.pi-image-card-preview-btn');
  previewBtn.dispatch('pointerdown', { isTrusted: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  previewBtn.dispatch('pointermove', { isTrusted: true, buttons: 1, pointerId: 1, clientX: 25, clientY: 12 });
  assert.equal(posted.at(-1)?.cmd, 'start_generated_image_drag');
  assert.equal(posted.at(-1)?.imageId, 41);

  card.dispatch('contextmenu', { isTrusted: true, clientX: 40, clientY: 80, preventDefault() {} });
  const menu = body.querySelector('.pi-context-menu');
  assert.equal(menu.hidden, false);
  const menuLabels = menu.querySelectorAll('button[role="menuitem"]').map(b => b.getAttribute('aria-label'));
  assert.deepEqual(menuLabels, ['复制图片', '查看大图']);
  doc.dispatch('keydown', { key: 'Escape' });

  // Click preview -> lightbox -> Ctrl+C copies restored card via copy_generated_image
  previewBtn.dispatch('click', { isTrusted: true }); // suppressed right after drag
  previewBtn.dispatch('click', { isTrusted: true });
  const lightbox = threadRoot.querySelector('.aui-image-lightbox');
  assert.equal(lightbox.hidden, false);
  doc.dispatch('keydown', { key: 'c', ctrlKey: true, preventDefault() {} });
  assert.equal(posted.at(-1)?.cmd, 'copy_generated_image');
  assert.equal(posted.at(-1)?.imageId, 41);
  mounted.thread.closeImagePreview();
  posted.length = 0;

  // 2. Inline rename: Esc cancels (and blur after Esc MUST NOT commit), Enter commits rename_session
  titleBtn.dispatch('click', { isTrusted: true });
  assert.equal(renameInput.hidden, false, '点击标题应展开内联重命名输入框');
  assert.equal(titleBtn.hidden, true);
  renameInput.value = '不想保存的名字';
  renameInput.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  renameInput.dispatch('blur');
  assert.equal(renameInput.hidden, true, '按 Esc 应退出重命名态');
  assert.equal(posted.length, 0, 'Esc 取消后失焦不得提交重命名');

  renameBtn.dispatch('click', { isTrusted: true });
  assert.equal(renameInput.hidden, false);
  renameInput.value = 'HUD 徽章定稿';
  renameInput.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].cmd, 'rename_session');
  assert.equal(posted[0].name, 'HUD 徽章定稿');
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'rename_session_result',
    requestId: posted[0].requestId,
    ok: true,
    name: 'HUD 徽章定稿',
  });
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'session_status',
    status: { sessionId: 'sess-1', sessionName: 'HUD 徽章定稿' },
  });
  assert.equal(titleBtn.textContent, 'HUD 徽章定稿');
  assert.equal(renameInput.hidden, true);
  posted.length = 0;

  // 3. Busy locks rename & history switching
  fakeHost.emit({ channel: 'pi-chat', event: 'state', busy: true, sending: false, stopping: false, resetting: false, switching: false });
  assert.equal(renameBtn.disabled, true, '忙碌时应禁用重命名按钮');
  assert.equal(newSessionBtn.disabled, true, '忙碌时应禁用新建会话按钮');
  titleBtn.dispatch('click', { isTrusted: true });
  assert.equal(renameInput.hidden, true, '忙碌时点击标题不得进入重命名');
  fakeHost.emit({ channel: 'pi-chat', event: 'state', busy: false, sending: false, stopping: false, resetting: false, switching: false });

  // 4. History popover: open requests list_sessions, renders items, filters by search, switches on click
  historyBtn.dispatch('click', { isTrusted: true });
  assert.equal(sessionPopover.hidden, false, '点击历史按钮应打开会话列表弹窗');
  assert.equal(historyBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(posted.at(-1)?.cmd, 'list_sessions');

  fakeHost.emit({
    channel: 'pi-chat',
    event: 'sessions_list',
    requestId: posted.at(-1).requestId,
    ok: true,
    currentSessionFile: '2026-01-02_sess1.jsonl',
    currentSessionId: 'sess-1',
    sessions: [
      { key: '2026-01-02_sess1.jsonl', id: 'sess-1', name: 'HUD 徽章定稿', preview: '帮我做一个暗色 HUD 徽章', messageCount: 3, updatedAtMs: Date.now(), isCurrent: true },
      { key: '2026-01-01_sess0.jsonl', id: 'sess-0', name: null, preview: '旧的登录页草图', messageCount: 4, updatedAtMs: Date.now() - 3600_000, isCurrent: false },
    ],
  });

  let items = sessionPopover.querySelectorAll('.pi-session-item');
  assert.equal(items.length, 2, '应渲染 2 条历史会话');
  assert.equal(items[0].dataset.current, 'true');
  assert.equal(items[1].dataset.current, 'false');
  assert.match(items[1].textContent, /旧的登录页草图/);

  // Filter via search input
  const searchInput = sessionPopover.querySelector('.pi-session-search');
  assert.ok(searchInput);
  searchInput.value = '登录页';
  searchInput.dispatch('input');
  items = sessionPopover.querySelectorAll('.pi-session-item');
  assert.equal(items.length, 1);
  assert.equal(items[0].dataset.sessionKey, '2026-01-01_sess0.jsonl');

  // Clicking non-current item sends switch_session
  posted.length = 0;
  items[0].dispatch('click', { isTrusted: true });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].cmd, 'switch_session');
  assert.equal(posted[0].key, '2026-01-01_sess0.jsonl');
  assert.equal(sessionPopover.hidden, true, '选择历史会话后应关闭列表弹窗');

  // Switch hydrates target session cleanly
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'session_hydrated',
    sessionId: 'sess-0',
    sessionFile: '2026-01-01_sess0.jsonl',
    sessionName: null,
    messages: [
      { role: 'user', turnId: 1, text: '旧的登录页草图', images: [] },
      { role: 'assistant', turnId: 1, messageId: 10, text: '已恢复旧会话内容', stopReason: 'stop', tools: [], generatedImages: [] },
    ],
  });
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'switch_session_result',
    requestId: posted[0].requestId,
    ok: true,
    cancelled: false,
  });
  assert.equal(titleBtn.textContent, '旧的登录页草图');
  assert.equal(viewport.querySelectorAll('.pi-image-card').length, 0, '切换会话必须清掉上一会话的图片卡片');
  assert.match(viewport.textContent, /已恢复旧会话内容/);
  assert.match(lastStatus, /^OK:/);

  // Empty sessions list renders empty state
  historyBtn.dispatch('click', { isTrusted: true });
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'sessions_list',
    ok: true,
    sessions: [],
  });
  assert.match(sessionPopover.textContent, /暂无历史会话/);
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(sessionPopover.hidden, true, '按 Esc 应关闭历史会话弹窗');

  console.log('PASS: 顶栏会话名、内联重命名、历史会话切换与 session_hydrated 完整回放');
} finally {
  URL.createObjectURL = origCreateObjectURL;
  URL.revokeObjectURL = origRevokeObjectURL;
}
