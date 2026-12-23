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
    this.open = false;
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
    this._text = '';
    this._listeners = new Map();
    this.parentNode = null;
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
    for (const n of nodes) {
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
  removeEventListener(type, fn) {
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatch(type, event = {}) {
    if (!event.target) event.target = this;
    for (const fn of [...(this._listeners.get(type) ?? [])]) fn(event);
  }
  focus() {}
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel) {
    const out = [];
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const tag = !cls ? sel.toUpperCase() : null;
    for (const child of this.children) {
      if ((cls && child.className.split(/\s+/).includes(cls)) || (tag && child.tagName === tag)) {
        out.push(child);
      }
      out.push(...child.querySelectorAll(sel));
    }
    return out;
  }
}

const rootStyleProps = new Map();
const rootClasses = new Set();
const docEl = new FakeNode('HTML');
docEl.style = {
  setProperty: (k, v) => rootStyleProps.set(k, String(v)),
  getPropertyValue: k => rootStyleProps.get(k) ?? '',
  removeProperty: k => rootStyleProps.delete(k),
};
docEl.classList = {
  toggle: (name, force) => {
    if (force) rootClasses.add(name);
    else rootClasses.delete(name);
  },
  contains: name => rootClasses.has(name),
};
docEl.toggleAttribute = (name, force) => {
  if (force) docEl.attributes.set(name, '');
  else docEl.attributes.delete(name);
};

const docListeners = new Map();
globalThis.document = {
  documentElement: docEl,
  createElement: tag => new FakeNode(tag.toUpperCase()),
  createTextNode: text => {
    const n = new FakeNode('#text');
    n._text = String(text);
    return n;
  },
  addEventListener: (type, fn) => {
    const list = docListeners.get(type) ?? [];
    list.push(fn);
    docListeners.set(type, list);
  },
  removeEventListener: (type, fn) => {
    const list = docListeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  },
  dispatch: (type, event = {}) => {
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(event);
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

// 1. Safe Markdown: headings h1-h4, inline emphasis/strike/code, ordered & unordered lists,
//    horizontal rules, streaming unclosed code fences with .aui-code-header + copy, streaming GFM tables,
//    safe non-navigating links, and inert XSS/HTML payloads.
const mdBox = document.createElement('div');
const copiedTexts = [];
const copyFn = async text => { copiedTexts.push(text); return true; };

renderSafeMarkdown(
  mdBox,
  [
    '# 一级标题',
    '## 二级标题',
    '### 三级标题',
    '#### 四级标题',
    '',
    '中文段落含 `code`、**粗体**、*斜体*、~~删除线~~、***粗斜*** 与 snake_case_name。',
    '安全链接：[MyFigma](https://example.com/myfigma?a=1) 与危险链接：[点我](javascript:alert(1)) [数据](data:text/html,boom) ![远端图](https://evil.invalid/a.png)',
    '<script>alert(1)</script><img src=x onerror="window.__xss=1">',
    '',
    '---',
    '',
    '> 引用段落',
    '> 第二行引用',
    '',
    '1. 第一步',
    '2. 第二步含 **加粗**',
    '',
    '- 条目一',
    '- 条目二',
    '',
    '| 列一 | 列二 |',
    '| :--- | ---: |',
    '| 值1 | 值2',
    '',
    '```ts',
    'const veryLongLine = "未闭合流式代码块";',
  ].join('\n'),
  { onCopy: copyFn },
);

assert.equal(mdBox.querySelectorAll('h1').length, 1, '应渲染 h1');
assert.equal(mdBox.querySelectorAll('h2').length, 1, '应渲染 h2');
assert.equal(mdBox.querySelectorAll('h3').length, 1, '应渲染 h3');
assert.equal(mdBox.querySelectorAll('h4').length, 1, '应渲染 h4');
assert.ok(mdBox.querySelectorAll('strong').some(el => el.textContent === '粗体'), '应渲染粗体');
assert.ok(mdBox.querySelectorAll('em').some(el => el.textContent === '斜体'), '应渲染斜体');
assert.ok(mdBox.querySelectorAll('del').some(el => el.textContent === '删除线'), '应渲染删除线');
assert.ok(!mdBox.querySelectorAll('em').some(el => el.textContent.includes('case')), 'snake_case_name 不应被误解析为斜体');
assert.equal(mdBox.querySelectorAll('hr').length, 1, '应渲染水平分割线');
assert.equal(mdBox.querySelectorAll('ol').length, 1, '应渲染有序列表');
assert.equal(mdBox.querySelectorAll('ul').length, 1, '应渲染无序列表');
assert.ok(mdBox.querySelector('.aui-md-blockquote'), '应渲染引用块');
assert.ok(mdBox.querySelector('.aui-md-table-wrapper'), '表格应包裹横滚容器（含流式未完整尾行）');
assert.equal(mdBox.querySelectorAll('td').length, 2, '流式表格尾行应完整渲染');

// Safe non-navigating link display & XSS inertness
assert.equal(mdBox.querySelectorAll('a').length, 0, '不得渲染可导航的 <a> 元素');
assert.equal(mdBox.querySelectorAll('script').length, 0, '不得创建 script 元素');
assert.equal(mdBox.querySelectorAll('img').length, 0, '不得在 Markdown 中创建远程 img 元素');
const safeLinks = mdBox.querySelectorAll('.aui-md-link');
assert.equal(safeLinks.length, 1, '仅 http/https/mailto 链接渲染为安全提示元素');
assert.equal(safeLinks[0].textContent, 'MyFigma');
assert.equal(safeLinks[0].getAttribute('title'), 'https://example.com/myfigma?a=1');
assert.ok(mdBox.textContent.includes('javascript:alert(1)'), 'javascript: 链接应作为纯文本展示');
assert.ok(mdBox.textContent.includes('<script>alert(1)</script>'), 'HTML 标签应保留为纯文本');
assert.ok(mdBox.textContent.includes('<img src=x onerror="window.__xss=1">'), 'img onerror 应保留为纯文本');

// Streaming unclosed fenced code block + .aui-code-header + copy feedback
const codeHeader = mdBox.querySelector('.aui-code-header');
assert.ok(codeHeader, '代码块应包含 .aui-code-header');
assert.ok(codeHeader.textContent.includes('ts'), '代码块头部应显示语言徽章');
const copyBtn = mdBox.querySelector('.aui-md-code-copy');
assert.ok(copyBtn, '代码块应包含复制按钮');
assert.equal(copyBtn.textContent, '复制');
copyBtn.dispatch('click');
await Promise.resolve();
await Promise.resolve();
assert.deepEqual(copiedTexts, ['const veryLongLine = "未闭合流式代码块";'], '点击复制应复制未闭合流式代码内容');
assert.equal(copyBtn.textContent, '已复制', '复制成功后应切换为「已复制」反馈');

// 2. ThreadViewport: user message with PNG blob preview, assistant streaming, tool group, scroll pin
const root = document.createElement('section');
const viewport = document.createElement('div');
viewport.className = 'aui-thread-viewport';
const scrollBtn = document.createElement('button');
scrollBtn.className = 'aui-thread-scroll-to-bottom';
scrollBtn.hidden = true;
root.append(viewport, scrollBtn);

const threadCopied = [];
const copiedImages = [];
const draggedImages = [];
const contextMenus = [];
const thread = new ThreadViewport(root, {
  onCopy: async text => { threadCopied.push(text); return true; },
  onCopyImage: async meta => {
    copiedImages.push(meta);
    return { ok: true, text: '已复制图片，可在画布按 Ctrl+V 粘贴' };
  },
  onImageDragStart: meta => { draggedImages.push(meta); },
  onImageContextMenu: (event, meta) => {
    event.preventDefault?.();
    contextMenus.push(meta);
  },
});
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHklEQVR4nGPQCn/2Hx/+UGuBFzOMGjBqwKgBw8UAAMslhR/S6iDKAAAAAElFTkSuQmCC';
thread.appendUserMessage({ text: '看看这张图', images: [{ data: pngB64, mimeType: 'image/png' }] });
assert.equal(viewport.children.length, 1);
assert.equal(viewport.children[0].className, 'aui-user-message');
assert.equal(createdUrls[0], 'blob:test-1-image/png');

// Reference image: draggable=false, drag >= 6px fires onImageDragStart and suppresses click, right-click fires onImageContextMenu
const userImgBtn = viewport.children[0].querySelector('.aui-message-image-btn');
assert.ok(userImgBtn, '参考图应支持点击放大预览按钮');
assert.equal(userImgBtn.querySelector('img').draggable, false, '参考图应关闭原生 HTML5 拖拽');

userImgBtn.dispatch('pointerdown', { isTrusted: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 });
userImgBtn.dispatch('pointermove', { isTrusted: true, buttons: 1, pointerId: 1, clientX: 18, clientY: 12 });
assert.equal(draggedImages.length, 1, '拖拽超过 6px 应回调 onImageDragStart');
assert.equal(draggedImages[0].base64, pngB64);
const lightbox = root.querySelector('.aui-image-lightbox');
userImgBtn.dispatch('click');
assert.equal(lightbox.hidden, true, '拖拽后紧随 click 不应打开灯箱');

userImgBtn.dispatch('contextmenu', { isTrusted: true, preventDefault() {} });
assert.equal(contextMenus.length, 1, '右键参考图应回调 onImageContextMenu');
assert.equal(contextMenus[0].base64, pngB64);

// Short click opens lightbox, hint visible, Ctrl+C copies image and displays toast
userImgBtn.dispatch('click');
assert.ok(lightbox && lightbox.hidden === false, '点击参考图应打开预览弹层');
assert.equal(lightbox.querySelector('img')?.src, createdUrls[0], '预览弹层应展示被点击图片');
assert.ok(lightbox.querySelector('.aui-image-lightbox-hint')?.textContent.includes('Ctrl+C'), '灯箱应展示 Ctrl+C 提示');
let copyPrevented = false;
document.dispatch('keydown', {
  key: 'c',
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  preventDefault() { copyPrevented = true; },
});
await Promise.resolve();
await Promise.resolve();
assert.equal(copyPrevented, true, '灯箱 Ctrl+C 应阻止默认事件');
assert.equal(copiedImages.length, 1);
assert.equal(copiedImages[0].base64, pngB64);
assert.equal(lightbox.querySelector('.aui-image-lightbox-toast')?.hidden, false, '复制成功应显示灯箱 toast');
document.dispatch('keydown', { key: 'Escape', preventDefault() {} });
assert.equal(lightbox.hidden, true, '按 Esc 应关闭图片预览');

thread.appendAssistantThinkingDelta(1, '先看构图');
const hugeRawOutput = '<script>boom()</script>' + 'X'.repeat(4000);
thread.upsertToolEvent(1, {
  id: 't1',
  name: 'inspect',
  status: '完成',
  durationMs: 180,
  args: '{"node":"<img src=x onerror=1>"}',
  detail: hugeRawOutput,
  isError: false,
});
thread.appendAssistantTextDelta(1, '第一段\n```js\nconst a = 42;\n```\n');
thread.appendAssistantTextDelta(1, '第二段');
assert.equal(viewport.children[1].dataset.streaming, 'true');
const assistantContent = viewport.children[1].querySelector('.aui-assistant-content');
assert.ok(assistantContent.textContent.includes('第一段'));
assert.ok(assistantContent.textContent.includes('第二段'));
assert.ok(!assistantContent.textContent.includes('XXXX'), '工具原始日志不得堆入正文');

const toolGroup = viewport.children[1].querySelector('.aui-tool-group');
assert.equal(toolGroup.hidden, false);
const toolDetails = toolGroup.querySelector('details');
assert.equal(toolDetails.open, false, '工具过程默认折叠');
const toolSummary = toolGroup.querySelector('summary');
assert.ok(
  toolSummary.textContent.includes('inspect') &&
  toolSummary.textContent.includes('完成') &&
  toolSummary.textContent.includes('180ms'),
  `工具摘要应含「工具名 · 状态/耗时」，实际：${toolSummary.textContent}`,
);
assert.equal(toolGroup.querySelectorAll('script').length, 0, '工具输出不得创建 script');
assert.equal(toolGroup.querySelectorAll('img').length, 0, '工具参数不得创建 img');
const toolDetailText = toolGroup.querySelector('.aui-tool-detail').textContent;
assert.ok(toolDetailText.includes('已截断'), '超长工具输出应安全截断');
assert.ok(toolDetailText.length < 3000, '截断后的工具输出长度应受控');

// Code copy inside ThreadViewport uses onCopy callback
const threadCodeCopy = assistantContent.querySelector('.aui-code-copy');
assert.ok(threadCodeCopy, '正文代码块应有复制按钮');
threadCodeCopy.dispatch('click');
await Promise.resolve();
await Promise.resolve();
assert.deepEqual(threadCopied, ['const a = 42;'], 'ThreadViewport 应转发 onCopy 回调');

// Expanding <details> pauses auto-scroll even when currently at bottom
viewport.scrollHeight = 500;
viewport.clientHeight = 200;
viewport.scrollTop = 300; // right at bottom (distance = 0)
viewport.dispatch('scroll');
assert.equal(thread.pinnedToBottom, true);
toolDetails.open = true;
viewport.dispatch('toggle', { target: toolDetails });
assert.equal(thread.pinnedToBottom, false, '展开 <details> 应暂停自动跟随');
assert.equal(thread.disclosurePaused, true, '展开 <details> 应记录暂停状态');
assert.equal(viewport.scrollTop, 300, '展开 <details> 本身不得抢走滚动位置');
viewport.scrollHeight = 650;
thread.appendAssistantTextDelta(1, '\n第三段增量');
assert.equal(viewport.scrollTop, 300, '展开 <details> 后新流式输出不得拉回底部');
assert.equal(scrollBtn.hidden, false, '暂停跟随且有溢出时应显示「回到最新」');

// Manually scrolling back to the bottom clears the disclosure pause and resumes streaming follow
viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
viewport.dispatch('scroll');
assert.equal(thread.disclosurePaused, false, '手动滚回底部后应清除展开详情的暂停状态');
assert.equal(thread.pinnedToBottom, true, '手动滚回底部后应恢复流式跟随');
assert.equal(scrollBtn.hidden, true, '回到底部后应隐藏「回到最新」');
viewport.scrollHeight = 700;
thread.appendAssistantTextDelta(1, '\n第四段增量');
assert.equal(viewport.scrollTop, 700, '恢复跟随后新流式输出应继续滚到底部');

// Clicking the button also scrolls to bottom and resumes follow
viewport.scrollHeight = 750;
viewport.scrollTop = 100;
viewport.dispatch('scroll');
assert.equal(thread.pinnedToBottom, false);
scrollBtn.dispatch('click');
assert.equal(thread.pinnedToBottom, true);
assert.equal(viewport.scrollTop, 750, '点击回到最新应滚动到底部并恢复跟随');

// Scrolling up unpins auto-scroll and shows scroll-to-bottom button
viewport.scrollHeight = 800;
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
assert.equal(viewport.scrollTop, 800, '点击回到最新应滚动到底部');

// Clearing the thread must close an open lightbox before revoking blob URLs
userImgBtn.dispatch('click');
assert.equal(lightbox.hidden, false, 'clear 前预览弹层应已打开');
thread.clear();
assert.equal(lightbox.hidden, true, 'ThreadViewport.clear 必须关闭已打开的图片预览弹层');
assert.equal(lightbox.querySelector('img')?.src, '', 'ThreadViewport.clear 后灯箱 img.src 必须清空');

// 3. Ligma theme sync (dark/light luminance + CSS vars + local font without external stylesheet)
const { applyTheme, parseCssColorLuminance } = await import(
  pathToFileURL(resolve(dist, 'pi-panel', 'theme.js')).href
);
assert.ok(parseCssColorLuminance('#2c2c2c') < 0.5, '深色背景亮度应小于 0.5');
assert.ok(parseCssColorLuminance('rgb(255, 255, 255)') > 0.5, '浅色背景亮度应大于 0.5');

applyTheme({
  bg: '#2c2c2c',
  bgSecondary: '#383838',
  bgTertiary: '#444444',
  border: '#4a4a4a',
  text: '#ffffff',
  textSecondary: 'rgba(255, 255, 255, 0.7)',
  brand: '#0d99ff',
  font: { family: 'IBM Plex Sans', css: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans' },
});
assert.equal(docEl.classList.contains('dark'), true, '深色主题应启用 :root.dark');
assert.equal(docEl.classList.contains('light'), false, '深色主题应关闭 :root.light');
assert.equal(rootStyleProps.get('--bg'), '#2c2c2c');
assert.equal(rootStyleProps.get('--bg-secondary'), '#383838');
assert.equal(rootStyleProps.get('--ligma-font'), '"IBM Plex Sans"');
assert.equal(rootStyleProps.get('--ligma-regular'), '400');

applyTheme({
  bg: 'rgb(255, 255, 255)',
  bgSecondary: '#f5f5f5',
  border: '#e6e6e6',
  text: 'rgba(0, 0, 0, 0.9)',
  textSecondary: 'rgba(0, 0, 0, 0.5)',
  brand: '#0d99ff',
  font: null,
});
assert.equal(docEl.classList.contains('light'), true, '浅色主题应启用 :root.light');
assert.equal(docEl.classList.contains('dark'), false, '浅色主题应关闭 :root.dark');
assert.equal(rootStyleProps.get('--bg'), 'rgb(255, 255, 255)');
assert.equal(rootStyleProps.has('--ligma-font'), false, 'font=null 时应恢复默认字体变量');

console.log('PASS: assistant-ui 消息组件（流式 Markdown、工具折叠、滚动稳定、参考图预览、Ligma 主题同步）');
