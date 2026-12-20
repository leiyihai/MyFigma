// Unit tests for #101 project-owned generated-image preview card, ChatGPT-like turn placement,
// explicit confirmation / cancel / copy / error handling, and lifecycle cleanup.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2]);

// 0. Static boundary checks: thread.js must remain pure display and markdown.js must never load URLs/paths
const threadSource = readFileSync(resolve(dist, 'pi-panel', 'thread.js'), 'utf8');
assert.doesNotMatch(
  threadSource,
  /propose_generated_insert|confirm_generated_insert|cancel_generated_insert|copy_generated_image|copy_image_png|start_generated_image_drag|start_image_drag|postMessage/,
  'thread.js 不得包含画布写入或宿主回贴消息调用',
);
const markdownSource = readFileSync(resolve(dist, 'pi-panel', 'markdown.js'), 'utf8');
assert.doesNotMatch(
  markdownSource,
  /fetch\s*\(|XMLHttpRequest|createElement\s*\(\s*['"]img['"]\s*\)/,
  'markdown.js 不得抓取外链或按任意路径创建 img',
);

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
    this.draggable = true;
    this.open = false;
    this.value = '';
    this.src = '';
    this.alt = '';
    this.style = {};
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this._text = '';
    this._listeners = new Map();
    this.parentNode = null;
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
  get parentElement() {
    return this.parentNode;
  }
  set innerHTML(_v) {
    throw new Error('FORBIDDEN: innerHTML must never be used');
  }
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
  focus() {}
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  matches(sel) {
    if (sel.startsWith('.')) {
      return this.className.split(/\s+/).includes(sel.slice(1));
    }
    const attrMatch = sel.match(/^([a-z]+)?\[([^\]=]+)="([^"]+)"\]$/);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      return this.getAttribute(attr) === val;
    }
    if (/^[a-z]+$/i.test(sel)) {
      return this.tagName === sel.toUpperCase();
    }
    return false;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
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

const body = new FakeNode('BODY');
const newSessionBtn = new FakeNode('BUTTON');
newSessionBtn.className = 'pi-new-session';
newSessionBtn.setAttribute('aria-label', '新建会话');
newSessionBtn.textContent = '新建会话';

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
body.append(newSessionBtn, threadRoot, draftInput, sendBtn);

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
globalThis.fetch = () => {
  throw new Error('FORBIDDEN: fetch must never be called');
};

let blobSeq = 0;
const createdBlobs = new Set();
const revokedBlobs = new Set();
const origCreateObjectURL = URL.createObjectURL;
const origRevokeObjectURL = URL.revokeObjectURL;
URL.createObjectURL = () => {
  const url = `blob:test-image-${++blobSeq}`;
  createdBlobs.add(url);
  return url;
};
URL.revokeObjectURL = url => {
  revokedBlobs.add(url);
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

const draftApi = {
  getDraftText: () => '',
  getAttachments: () => [],
  clearDraft: () => {},
  setStatus: () => {},
  onChange: () => {},
};

const PNG_16X16 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC';

try {
  const { mountPiPanel } = await import(pathToFileURL(resolve(dist, 'pi-panel', 'app.js')).href);
  const mounted = mountPiPanel({
    threadRoot,
    sendButton: sendBtn,
    newSessionButton: newSessionBtn,
    draftInput,
    draftApi,
    host: fakeHost,
    doc,
  });
  assert.ok(mounted, 'mountPiPanel 必须返回实例');
  posted.length = 0;

  // 1. GPT code-render sequence in turn 1:
  //    assistant #1 (write+bash) -> assistant #2 (read returns generated_image) -> assistant #3 (final Markdown ![out](out.png))
  fakeHost.emit({ channel: 'pi-chat', event: 'assistant_start', turnId: 1, messageId: 1 });
  fakeHost.emit({ channel: 'pi-chat', event: 'tool_start', messageId: 1, id: 'w1', name: 'write' });
  fakeHost.emit({ channel: 'pi-chat', event: 'tool_end', messageId: 1, id: 'w1', name: 'write', isError: false, text: 'ok' });
  fakeHost.emit({ channel: 'pi-chat', event: 'tool_start', messageId: 1, id: 'b1', name: 'bash' });
  fakeHost.emit({ channel: 'pi-chat', event: 'tool_end', messageId: 1, id: 'b1', name: 'bash', isError: false, text: 'rendered out.png' });
  fakeHost.emit({ channel: 'pi-chat', event: 'assistant_end', messageId: 1, text: '', stopReason: 'toolUse', images: [] });

  fakeHost.emit({ channel: 'pi-chat', event: 'assistant_start', turnId: 1, messageId: 2 });
  fakeHost.emit({ channel: 'pi-chat', event: 'tool_start', messageId: 2, id: 'r1', name: 'read' });
  fakeHost.emit({ channel: 'pi-chat', event: 'tool_result', messageId: 2, toolCallId: 'r1', toolName: 'read', isError: false, text: 'Read image out.png' });
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_image',
    turnId: 1,
    messageId: 2,
    imageId: 101,
    mimeType: 'image/png',
    width: 24,
    height: 18,
    data: PNG_16X16,
    source: 'code-render',
    toolName: 'read',
  });
  fakeHost.emit({ channel: 'pi-chat', event: 'assistant_end', messageId: 2, text: '', stopReason: 'toolUse', images: [] });

  // Card must already be visible immediately on message #2, NOT inside <details>
  let cards = viewport.querySelectorAll('.pi-image-card');
  assert.equal(cards.length, 1, '收到 generated_image 必须立即渲染项目自有图片卡片');
  assert.equal(cards[0].closest('details'), null, '图片卡片不得藏在折叠的 <details> 工具区中');
  assert.equal(posted.length, 0, '收到生成图绝不得自动写画布');

  // Now final assistant #3 arrives in the SAME turn 1 with Markdown ![out](out.png)
  fakeHost.emit({ channel: 'pi-chat', event: 'assistant_start', turnId: 1, messageId: 3 });
  fakeHost.emit({ channel: 'pi-chat', event: 'text_delta', messageId: 3, delta: '已生成图标：\n\n![out](out.png)' });
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'assistant_end',
    messageId: 3,
    text: '已生成图标：\n\n![out](out.png)',
    stopReason: 'stop',
    images: [],
  });
  fakeHost.emit({ channel: 'pi-chat', event: 'agent_settled', aborted: false });

  // Verify card relocated beneath assistant #3's reply text (ChatGPT-like placement)
  const msg2 = viewport.querySelectorAll('.aui-assistant-message').find(el => el.dataset.messageId === '2');
  const msg3 = viewport.querySelectorAll('.aui-assistant-message').find(el => el.dataset.messageId === '3');
  assert.ok(msg2 && msg3);
  assert.equal(msg2.querySelectorAll('.pi-image-card').length, 0, '同轮后续回复出现后，旧消息槽位应移出卡片');
  assert.equal(msg3.querySelectorAll('.pi-image-card').length, 1, '卡片必须位于本轮末条回复正文下方');
  assert.match(msg3.querySelector('.aui-assistant-content').textContent, /\[图片：out\]/);

  const card1 = msg3.querySelector('.pi-image-card');
  assert.match(card1.textContent, /24\s*×\s*18/, '卡片必须显示真实像素尺寸');
  assert.equal(card1.querySelector('.pi-image-card-actions'), null, '卡片正文中不得常驻插入/复制按钮行');
  assert.equal(card1.querySelector('button[aria-label="插入当前页面"]'), null, '卡片正文中不得显示「插入当前页面」按钮');
  assert.equal(card1.querySelector('button[aria-label="复制图片"]'), null, '卡片正文中不得显示「复制图片」按钮');
  const previewImg = card1.querySelector('img');
  assert.ok(previewImg && previewImg.src.startsWith('blob:'), '预览必须使用 blob: URL');
  assert.equal(previewImg.draggable, false, '图片必须禁用 HTML5 原生拖拽以免拦截指针');

  // Helper to open context menu on an element and return menu + item getter
  const openContextMenuOn = (target, x = 80, y = 120) => {
    let prevented = false;
    target.dispatch('contextmenu', {
      isTrusted: true,
      clientX: x,
      clientY: y,
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true, '右键图片必须阻止默认浏览器菜单');
    const menu = body.querySelector('.pi-context-menu');
    assert.ok(menu && menu.hidden === false, '右键图片应显示自定义上下文菜单');
    assert.equal(menu.getAttribute('role'), 'menu');
    return {
      menu,
      item: label => menu.querySelector(`button[aria-label="${label}"]`),
      labels: () => menu.querySelectorAll('button[role="menuitem"]').map(b => b.getAttribute('aria-label')),
    };
  };

  // Clicking preview thumbnail opens existing ThreadViewport lightbox
  const previewBtn = card1.querySelector('.pi-image-card-preview-btn');
  assert.ok(previewBtn, '预览缩略图必须可点击放大');
  previewBtn.dispatch('click', { isTrusted: true });
  const lightbox = threadRoot.querySelector('.aui-image-lightbox');
  assert.equal(lightbox.hidden, false, '点击缩略图应打开现有灯箱预览');
  assert.equal(lightbox.querySelector('img').src, previewImg.src);

  // Lightbox Ctrl+C copies viewed generated image via copy_generated_image and shows toast
  let ctrlCPrevented = false;
  doc.dispatch('keydown', {
    key: 'c',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault() { ctrlCPrevented = true; },
  });
  assert.equal(ctrlCPrevented, true, '灯箱内按 Ctrl+C 应拦截默认行为');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].cmd, 'copy_generated_image');
  assert.equal(posted[0].imageId, 101);
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_copy_result',
    requestId: posted[0].requestId,
    imageId: 101,
    ok: true,
    text: '已复制图片，可手动粘贴。',
  });
  await Promise.resolve();
  await Promise.resolve();
  const lbToast = lightbox.querySelector('.aui-image-lightbox-toast');
  assert.ok(lbToast && lbToast.hidden === false && lbToast.textContent.includes('Ctrl+V'), '灯箱复制成功后应展示粘贴提示');
  mounted.thread.closeImagePreview();
  posted.length = 0;

  // Pointer drag (>= 6px) starts native shell drag and suppresses click-to-lightbox
  previewBtn.dispatch('pointerdown', { isTrusted: true, button: 0, pointerId: 1, clientX: 20, clientY: 20 });
  previewBtn.dispatch('pointermove', { isTrusted: true, buttons: 1, pointerId: 1, clientX: 30, clientY: 22 });
  assert.equal(posted.length, 1, '拖拽超过 6px 应发送 start_generated_image_drag');
  assert.equal(posted[0].cmd, 'start_generated_image_drag');
  assert.equal(posted[0].imageId, 101);
  previewBtn.dispatch('click', { isTrusted: true });
  assert.equal(lightbox.hidden, true, '触发拖拽后的紧随 click 不得误打开灯箱');
  posted.length = 0;

  // 2. Context menu on generated image card: isTrusted and !document.hidden guards
  let cm = openContextMenuOn(card1);
  assert.deepEqual(cm.labels(), ['插入当前页面', '复制图片', '查看大图']);
  const insertItemUntrusted = cm.item('插入当前页面');
  const copyItemUntrusted = cm.item('复制图片');
  insertItemUntrusted.dispatch('click', { isTrusted: false });
  copyItemUntrusted.dispatch('click', { isTrusted: false });
  doc.hidden = true;
  insertItemUntrusted.dispatch('click', { isTrusted: true });
  copyItemUntrusted.dispatch('click', { isTrusted: true });
  doc.hidden = false;
  assert.equal(posted.length, 0, '伪点击或隐藏态点击不得发送任何回贴或复制消息');

  // Context menu dismisses on Escape, scroll, blur, outside click
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(cm.menu.hidden, true, '按 Esc 应关闭右键菜单');
  cm = openContextMenuOn(card1);
  viewport.dispatch('scroll');
  assert.equal(cm.menu.hidden, true, '滚动对话区应关闭右键菜单');
  cm = openContextMenuOn(card1);
  window.dispatch('blur');
  assert.equal(cm.menu.hidden, true, '窗口失焦应关闭右键菜单');
  cm = openContextMenuOn(card1);
  doc.dispatch('pointerdown', { target: draftInput });
  assert.equal(cm.menu.hidden, true, '点击外部应关闭右键菜单');

  // Context menu 「查看大图」 opens lightbox
  cm = openContextMenuOn(card1);
  cm.item('查看大图').dispatch('click', { isTrusted: true });
  assert.equal(cm.menu.hidden, true);
  assert.equal(lightbox.hidden, false, '点击右键菜单「查看大图」应打开灯箱');
  mounted.thread.closeImagePreview();

  // 3. Trusted propose via context menu -> inline target confirmation -> confirm -> cancel
  cm = openContextMenuOn(card1);
  cm.item('插入当前页面').dispatch('click', { isTrusted: true });
  assert.equal(cm.menu.hidden, true, '点击菜单项后应关闭右键菜单');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].cmd, 'propose_generated_insert');
  assert.equal(posted[0].imageId, 101);
  const propReqId = posted[0].requestId;

  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_insert_confirm',
    requestId: propReqId,
    imageId: 101,
    ticket: 5,
    tab: 2,
    target: {
      fileKey: 'KeyA123',
      fileName: 'Design A',
      pageId: '1:2',
      pageName: 'HUD Page',
      documentEpoch: 999,
    },
  });
  const confirmBox1 = card1.querySelector('.pi-image-card-confirm');
  assert.equal(confirmBox1.hidden, false, '收到目标确认后应显示内联确认框');
  assert.match(confirmBox1.textContent, /Design A/);
  assert.match(confirmBox1.textContent, /HUD Page/);
  assert.match(confirmBox1.textContent, /页签 2/);
  assert.match(confirmBox1.textContent, /KeyA123/);
  assert.match(confirmBox1.textContent, /1:2/);

  // Untrusted confirm click ignored
  const confirmBtn1 = card1.querySelector('button[aria-label="确认插入"]');
  const cancelBtn1 = card1.querySelector('button[aria-label="取消"]');
  confirmBtn1.dispatch('click', { isTrusted: false });
  assert.equal(posted.length, 1);

  // Trusted cancel sends cancel_generated_insert and hides prompt
  cancelBtn1.dispatch('click', { isTrusted: true });
  assert.equal(posted.length, 2);
  assert.equal(posted[1].cmd, 'cancel_generated_insert');
  assert.equal(posted[1].ticket, 5);
  assert.equal(confirmBox1.hidden, true);
  assert.match(card1.querySelector('.pi-image-card-status').textContent, /已取消/);

  // 4. Second turn adds second card; turn 1's card MUST stay under turn 1!
  fakeHost.emit({ channel: 'pi-chat', event: 'assistant_start', turnId: 2, messageId: 4 });
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_image',
    turnId: 2,
    messageId: 4,
    imageId: 102,
    mimeType: 'image/png',
    width: 32,
    height: 32,
    data: PNG_16X16,
    source: 'tool',
    toolName: 'generate_image',
  });
  fakeHost.emit({ channel: 'pi-chat', event: 'assistant_end', messageId: 4, text: '第二张', stopReason: 'stop', images: [] });
  assert.equal(msg3.querySelectorAll('.pi-image-card').length, 1, '新回合不得挪走旧回合的结果卡片');
  const msg4 = viewport.querySelectorAll('.aui-assistant-message').find(el => el.dataset.messageId === '4');
  const card2 = msg4.querySelector('.pi-image-card');
  assert.ok(card2);

  // Single active prompt: propose on card 1, then propose on card 2 -> clears card 1's prompt
  openContextMenuOn(card1).item('插入当前页面').dispatch('click', { isTrusted: true });
  const req1 = posted.at(-1).requestId;
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_insert_confirm',
    requestId: req1,
    imageId: 101,
    ticket: 6,
    tab: 2,
    target: { fileKey: 'KeyA123', fileName: 'Design A', pageId: '1:2', pageName: 'HUD Page', documentEpoch: 999 },
  });
  assert.equal(confirmBox1.hidden, false);

  openContextMenuOn(card2).item('插入当前页面').dispatch('click', { isTrusted: true });
  assert.equal(confirmBox1.hidden, true, '另一张卡片发起回贴时必须清除旧确认框');
  const req2 = posted.at(-1).requestId;
  assert.equal(posted.at(-1).cmd, 'propose_generated_insert');
  assert.equal(posted.at(-1).imageId, 102);

  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_insert_confirm',
    requestId: req2,
    imageId: 102,
    ticket: 7,
    tab: 2,
    target: { fileKey: 'KeyB456', fileName: 'Design B', pageId: '2:1', pageName: 'Page 2', documentEpoch: 1000 },
  });

  // 5. Confirm -> stale / unavailable / unknown errors preserve preview, keep Copy enabled via context menu, zero retry
  const confirmBtn2 = card2.querySelector('button[aria-label="确认插入"]');
  const sentBeforeConfirm = posted.length;
  confirmBtn2.dispatch('click', { isTrusted: true });
  assert.equal(posted.length, sentBeforeConfirm + 1);
  assert.equal(posted.at(-1).cmd, 'confirm_generated_insert');
  assert.equal(posted.at(-1).imageId, 102);
  assert.equal(posted.at(-1).ticket, 7);

  for (const [outcome, msg] of [
    ['stale', '回贴目标已变化或确认已过期，未执行写入。请重新确认。'],
    ['unavailable', '无法确认可写的回贴目标，未执行写入。'],
    ['unknown', '写入结果未知。请检查目标页面；不会自动重试。'],
  ]) {
    fakeHost.emit({
      channel: 'pi-chat',
      event: 'generated_insert_status',
      requestId: posted.at(-1).requestId,
      imageId: 102,
      ok: false,
      outcome,
      text: msg,
    });
    assert.equal(card2.querySelector('.pi-image-card-status').textContent, msg);
    assert.equal(card2.querySelector('img').src.startsWith('blob:'), true, `${outcome} 必须保留预览`);
    assert.equal(posted.length, sentBeforeConfirm + 1, `${outcome} 不得自动重试`);
  }

  // Copy image via context menu works as fallback
  openContextMenuOn(card2).item('复制图片').dispatch('click', { isTrusted: true });
  assert.equal(posted.at(-1).cmd, 'copy_generated_image');
  assert.equal(posted.at(-1).imageId, 102);
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_copy_result',
    requestId: posted.at(-1).requestId,
    imageId: 102,
    ok: true,
    text: '已复制图片，可手动粘贴。',
  });
  assert.match(card2.querySelector('.pi-image-card-status').textContent, /已复制图片/);

  // 5b. process_exited closes open confirmation prompts & resets busy without destroying cards or breaking Copy
  const confirmBox2 = card2.querySelector('.pi-image-card-confirm');
  openContextMenuOn(card2).item('插入当前页面').dispatch('click', { isTrusted: true });
  assert.equal(openContextMenuOn(card1).item('插入当前页面').disabled, true, '回贴进行中右键菜单插入项应禁用');
  doc.dispatch('keydown', { key: 'Escape' });
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_insert_confirm',
    requestId: posted.at(-1).requestId,
    imageId: 102,
    ticket: 8,
    tab: 2,
    target: { fileKey: 'KeyB456', fileName: 'Design B', pageId: '2:1', pageName: 'Page 2', documentEpoch: 1000 },
  });
  assert.equal(confirmBox2.hidden, false, '退出前确认框应处于打开状态');
  fakeHost.emit({ channel: 'pi-chat', event: 'process_exited', error: 'Pi 进程意外退出' });
  assert.equal(confirmBox2.hidden, true, 'process_exited 必须关闭已打开的确认框');
  assert.equal(viewport.querySelectorAll('.pi-image-card').length, 2, 'process_exited 不得销毁已有图片卡片');
  assert.equal(revokedBlobs.size, 0, 'process_exited 不得回收已有卡片的 blob URL');

  // Also test process_exited while insert request is in-flight (busy === true)
  openContextMenuOn(card1).item('插入当前页面').dispatch('click', { isTrusted: true });
  assert.equal(openContextMenuOn(card1).item('插入当前页面').disabled, true, '请求进行中插入项应禁用');
  fakeHost.emit({ channel: 'pi-chat', event: 'process_exited', error: 'Pi 进程再次退出' });
  assert.equal(openContextMenuOn(card1).item('插入当前页面').disabled, false, 'process_exited 必须重置 busy 状态');
  assert.equal(openContextMenuOn(card2).item('插入当前页面').disabled, false, 'process_exited 必须重新启用所有卡片的插入项');
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(viewport.querySelectorAll('.pi-image-card').length, 2);

  // Copy image via context menu still works after process_exited
  const postedBeforeCopyAfterExit = posted.length;
  openContextMenuOn(card2).item('复制图片').dispatch('click', { isTrusted: true });
  assert.equal(posted.length, postedBeforeCopyAfterExit + 1);
  assert.equal(posted.at(-1).cmd, 'copy_generated_image');
  assert.equal(posted.at(-1).imageId, 102);
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'generated_copy_result',
    requestId: posted.at(-1).requestId,
    imageId: 102,
    ok: true,
    text: '已复制图片，可手动粘贴。',
  });
  assert.match(card2.querySelector('.pi-image-card-status').textContent, /已复制图片/);

  // 5c. User-sent reference image: right-click context menu (复制图片 / 查看大图), lightbox Ctrl+C, and drag-to-canvas
  mounted.thread.appendUserMessage({ text: '参考图', images: [{ data: PNG_16X16, mimeType: 'image/png' }] });
  const userMsg = viewport.querySelector('.aui-user-message');
  const refBtn = userMsg?.querySelector('.aui-message-image-btn');
  assert.ok(refBtn);
  assert.equal(refBtn.querySelector('img').draggable, false);
  const refMenu = openContextMenuOn(refBtn);
  assert.deepEqual(refMenu.labels(), ['复制图片', '查看大图'], '参考图右键菜单只含「复制图片」与「查看大图」');
  const beforeRefCopy = posted.length;
  refMenu.item('复制图片').dispatch('click', { isTrusted: true });
  assert.equal(posted.length, beforeRefCopy + 1);
  assert.equal(posted.at(-1).cmd, 'copy_image_png');
  assert.equal(posted.at(-1).data, PNG_16X16);
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'copy_image_result',
    requestId: posted.at(-1).requestId,
    ok: true,
    text: '已复制图片，可在画布按 Ctrl+V 粘贴。',
  });

  // Reference image pointer drag -> start_image_drag, suppresses click-to-lightbox
  const beforeRefDrag = posted.length;
  refBtn.dispatch('pointerdown', { isTrusted: true, button: 0, pointerId: 2, clientX: 10, clientY: 10 });
  refBtn.dispatch('pointermove', { isTrusted: true, buttons: 1, pointerId: 2, clientX: 20, clientY: 12 });
  assert.equal(posted.length, beforeRefDrag + 1);
  assert.equal(posted.at(-1).cmd, 'start_image_drag');
  assert.equal(posted.at(-1).data, PNG_16X16);
  refBtn.dispatch('click', { isTrusted: true });
  assert.equal(lightbox.hidden, true, '参考图拖拽后紧随 click 不得误打开灯箱');

  // Reference image lightbox Ctrl+C -> copy_image_png + toast
  refBtn.dispatch('click', { isTrusted: true });
  assert.equal(lightbox.hidden, false);
  const beforeLbRefCopy = posted.length;
  doc.dispatch('keydown', {
    key: 'c',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    preventDefault() {},
  });
  assert.equal(posted.length, beforeLbRefCopy + 1);
  assert.equal(posted.at(-1).cmd, 'copy_image_png');
  assert.equal(posted.at(-1).data, PNG_16X16);
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'copy_image_result',
    requestId: posted.at(-1).requestId,
    ok: true,
    text: '已复制图片，可在画布按 Ctrl+V 粘贴。',
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(lightbox.querySelector('.aui-image-lightbox-toast').hidden, false);
  mounted.thread.closeImagePreview();

  // 6. new_session closes any open lightbox AND context menu, clears all cards, and revokes all their blob: URLs
  const cardBlobUrls = [card1.querySelector('img').src, card2.querySelector('img').src];
  openContextMenuOn(card1);
  card1.querySelector('.pi-image-card-preview-btn').dispatch('click', { isTrusted: true });
  assert.equal(lightbox.hidden, false, '新建会话前预览灯箱应处于打开状态');
  assert.equal(lightbox.querySelector('img').src, cardBlobUrls[0]);
  fakeHost.emit({
    channel: 'pi-chat',
    event: 'new_session_result',
    requestId: 'ns-1',
    ok: true,
    cancelled: false,
  });
  assert.equal(body.querySelector('.pi-context-menu').hidden, true, '新建会话后必须关闭右键菜单');
  assert.equal(lightbox.hidden, true, '新建会话后必须关闭已打开的图片预览灯箱');
  assert.equal(lightbox.querySelector('img').src, '', '新建会话后灯箱不得残留已回收的 blob URL');
  assert.equal(viewport.querySelectorAll('.pi-image-card').length, 0, '新建会话后必须清除所有图片卡片');
  for (const url of cardBlobUrls) {
    assert.equal(revokedBlobs.has(url), true, `新建会话必须回收 blob URL: ${url}`);
  }

  console.log('PASS #101: generated-image preview card, turn placement, confirm/cancel/copy/error & cleanup');
} finally {
  URL.createObjectURL = origCreateObjectURL;
  URL.revokeObjectURL = origRevokeObjectURL;
}
