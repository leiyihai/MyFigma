// Fast unit test for extracted assistant-ui ES module (dist/pi-panel/thread.js).
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = resolve(process.argv[2]);

// Minimal DOM shim for verifying pure DOM API rendering (explicitly forbids innerHTML writes).
class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.className = '';
    this.hidden = false;
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this._text = '';
    this._listeners = new Map();
  }
  set innerHTML(_v) {
    throw new Error('FORBIDDEN: innerHTML must never be used on untrusted output');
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
  addEventListener(type, fn) {
    const list = this._listeners.get(type) ?? [];
    list.push(fn);
    this._listeners.set(type, list);
  }
  dispatch(type, event = {}) {
    for (const fn of this._listeners.get(type) ?? []) fn(event);
  }
  querySelector(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    for (const child of this.children) {
      if (cls && child.className.split(/\s+/).includes(cls)) return child;
      const deep = child.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
}

globalThis.document = {
  createElement: tag => new FakeNode(tag.toUpperCase()),
  createTextNode: text => {
    const n = new FakeNode('#text');
    n._text = String(text);
    return n;
  },
};
const createdUrls = [];
globalThis.URL = {
  createObjectURL: blob => {
    const url = `blob:test-${createdUrls.length + 1}-${blob.type}`;
    createdUrls.push(url);
    return url;
  },
};

const { renderSafeMarkdown, ThreadViewport } = await import(
  pathToFileURL(resolve(dist, 'pi-panel', 'thread.js')).href
);

// 1. Safe Markdown: headings, code blocks, lists, inline code, and raw HTML stays literal text
const mdBox = document.createElement('div');
renderSafeMarkdown(
  mdBox,
  '# 标题\n\n第一段含 `code` 与 **粗体**\n<script>alert(1)</script>\n\n> 引用段落\n\n| 列一 | 列二 |\n| --- | --- |\n| 值1 | 值2 |\n\n```js\nconst x = 1;\n```\n\n- 条目一\n- 条目二',
);
assert.ok(mdBox.textContent.includes('<script>alert(1)</script>'), 'HTML 标签应保留为纯文本');
assert.equal(mdBox.children.some(c => c.tagName === 'SCRIPT'), false, '不得创建 script 元素');
assert.ok(mdBox.querySelector('.aui-md-blockquote'), '应渲染引用块');
assert.ok(mdBox.querySelector('.aui-md-table-wrapper'), '表格应包裹横滚容器');
assert.ok(mdBox.querySelector('.aui-md-code-block'), '应渲染代码块');
assert.ok(mdBox.querySelector('.aui-md-code-copy'), '代码块应包含复制按钮');
assert.ok(mdBox.querySelector('.aui-md-list'), '应渲染无序列表');

// 2. ThreadViewport: user message with PNG blob preview, assistant streaming, tool group, scroll pin
const root = document.createElement('section');
const viewport = document.createElement('div');
viewport.className = 'aui-thread-viewport';
const scrollBtn = document.createElement('button');
scrollBtn.className = 'aui-thread-scroll-to-bottom';
scrollBtn.hidden = true;
root.append(viewport, scrollBtn);

const thread = new ThreadViewport(root);
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC';
thread.appendUserMessage({ text: '看看这张图', images: [{ data: pngB64, mimeType: 'image/png' }] });
assert.equal(viewport.children.length, 1);
assert.equal(viewport.children[0].className, 'aui-user-message');
assert.equal(createdUrls[0], 'blob:test-1-image/png');

thread.appendAssistantThinkingDelta(1, '先看构图');
thread.upsertToolEvent(1, { id: 't1', name: 'inspect', status: '完成', detail: 'ok', isError: false });
thread.appendAssistantTextDelta(1, '第一段');
thread.appendAssistantTextDelta(1, '第二段');
assert.equal(viewport.children[1].dataset.streaming, 'true');
assert.ok(viewport.children[1].querySelector('.aui-assistant-content').textContent.includes('第一段第二段'));
assert.equal(viewport.children[1].querySelector('.aui-tool-group').hidden, false);

// Scrolling up unpins auto-scroll and shows scroll-to-bottom button
viewport.scrollHeight = 500;
viewport.clientHeight = 200;
viewport.scrollTop = 100;
viewport.dispatch('scroll');
assert.equal(thread.pinnedToBottom, false);
assert.equal(scrollBtn.hidden, false);

thread.finishAssistantMessage(1, { text: '最终文本', stopReason: 'stop' });
assert.equal(viewport.children[1].dataset.streaming, 'false');
assert.equal(viewport.scrollTop, 100, '上滚阅读历史时不得被新输出拉回底部');

scrollBtn.dispatch('click');
assert.equal(thread.pinnedToBottom, true);
assert.equal(viewport.scrollTop, 500, '点击回到最新应滚动到底部');

console.log('PASS: assistant-ui 最小消息组件（安全 Markdown、流式更新、工具折叠、上滚不抢位置）');
