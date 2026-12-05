const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { builtPath, PANEL_SIZE } = require('./built-plugin.cjs');

const INVALID = '请只选一个 Frame';

/** 记录写操作：导出只读画布，任何 setter 被调用都算违约。 */
function guardWrites(node, writes) {
  for (const key of ['name', 'x', 'y', 'width', 'height', 'visible', 'fills']) {
    let value = node[key];
    Object.defineProperty(node, key, {
      configurable: true,
      enumerable: true,
      get: () => value,
      set: next => { writes.push(key); value = next; }
    });
  }
  node.setPluginData = () => writes.push('setPluginData');
  node.getPluginData = () => '';
  node.appendChild = () => writes.push('appendChild');
  node.remove = () => writes.push('remove');
  node.resize = () => writes.push('resize');
  return node;
}

function makeNode(overrides, writes, children = []) {
  return guardWrites({
    type: 'RECTANGLE', id: 'node-0', name: '图层', x: 0, y: 0, width: 100, height: 40,
    visible: true, fills: [], children, ...overrides
  }, writes);
}

function solid(r, g, b, opacity) {
  return { type: 'SOLID', color: { r, g, b }, opacity };
}

/** 一个 800 × 600 的 Frame：文本、纯色底板、嵌套按钮、图片填充与隐藏装饰。 */
function makeFrame(writes, overrides = {}) {
  const button = makeNode({
    id: '1:5', name: '按钮 底', x: 16, y: 24, width: 120, height: 44,
    fills: [solid(0, 0.5, 1)]
  }, writes);
  const panel = makeNode({
    id: '1:4', name: '底板', x: 40, y: 80, width: 400, height: 240,
    fills: [solid(1, 0.4, 0.2, 0.5)]
  }, writes, [button]);
  button.parent = panel;
  const title = makeNode({
    type: 'TEXT', id: '1:3', name: '标题文本', x: 24, y: 16, width: 320, height: 40,
    fills: [solid(0, 0, 0)]
  }, writes);
  const picture = makeNode({
    id: '1:6', name: '背景图', x: 500, y: 80, width: 200, height: 120,
    fills: [{ type: 'IMAGE', imageHash: 'hash-a', scaleMode: 'FILL' }]
  }, writes);
  const hidden = makeNode({
    id: '1:7', name: '隐藏装饰', x: 8, y: 8, width: 16, height: 16, visible: false,
    fills: [solid(1, 0, 0)]
  }, writes);
  const frame = makeNode({
    type: 'FRAME', id: '1:2', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0.1, 0.1, 0.12)], ...overrides
  }, writes, [title, panel, picture, hidden]);
  for (const child of frame.children) child.parent = frame;
  return frame;
}

function setup(options = {}) {
  const events = {};
  const messages = [];
  const writes = [];
  const frame = options.frame ?? makeFrame(writes);
  const selection = options.selection ?? [frame];
  const page = {
    type: 'PAGE', id: 'page-0', name: options.pageName ?? '主页面',
    selection, children: [frame],
    async loadAsync() {}
  };
  let uiHtml = null;
  let uiOptions = null;
  const figma = {
    root: { type: 'DOCUMENT', name: options.sourceName ?? '示例文件' },
    currentPage: page,
    mixed: Symbol('mixed'),
    showUI(html, options) { uiHtml = html; uiOptions = options; },
    on(name, handler) { events[name] = handler; },
    ui: {
      postMessage(message) { messages.push(message); },
      onmessage: null
    }
  };
  vm.runInNewContext(fs.readFileSync(builtPath('main'), 'utf8'), {
    figma, __html__: '<html>panel</html>', console, setTimeout, clearTimeout
  });
  return { figma, page, frame, selection, messages, writes, events, uiHtml, uiOptions };
}

async function flush() {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setImmediate(resolve));
}

function latest(env, type) {
  return env.messages.filter(message => message.type === type).at(-1);
}

async function ready(env) {
  await env.figma.ui.onmessage({ type: 'ui-ready' });
  await flush();
  return latest(env, 'selection');
}

async function exportOnce(env) {
  await env.figma.ui.onmessage({ type: 'export' });
  await flush();
  return { snapshot: latest(env, 'snapshot'), failed: latest(env, 'export-failed') };
}

test('面板以工具箱尺寸打开，并把 UI 的 HTML 交给 Figma', async () => {
  const env = setup();
  assert.equal(env.uiHtml, '<html>panel</html>');
  assert.deepEqual({ width: env.uiOptions.width, height: env.uiOptions.height }, PANEL_SIZE);
});

test('空选区提示请只选一个 Frame，导出时不产生任何快照', async () => {
  const env = setup({ selection: [] });
  const selection = await ready(env);
  assert.equal(selection.state, 'invalid');
  assert.equal(selection.reason, 'empty');
  assert.match(selection.message, new RegExp(INVALID));
  assert.match(selection.message, /没有选中/);

  const { snapshot, failed } = await exportOnce(env);
  assert.equal(snapshot, undefined, '非法选区不产生快照，因此不会产生文件');
  assert.match(failed.message, new RegExp(INVALID));
});

test('多选对象时提示请只选一个 Frame，不做包围盒合成', async () => {
  const env = setup();
  const second = makeFrame([], { id: '1:9', name: '另一个 Frame' });
  env.page.selection = [env.frame, second];
  const selection = await ready(env);
  assert.equal(selection.state, 'invalid');
  assert.equal(selection.reason, 'multiple');
  assert.match(selection.message, new RegExp(INVALID));
  assert.match(selection.message, /2 个对象/);

  const { snapshot } = await exportOnce(env);
  assert.equal(snapshot, undefined);
});

test('选中 Group 时提示请只选一个 Frame，不递归找里面的 Frame', async () => {
  const writes = [];
  const inner = makeFrame(writes, { id: '1:11' });
  const group = makeNode({ type: 'GROUP', id: '1:10', name: '一组按钮' }, writes, [inner]);
  const env = setup({ frame: inner, selection: [group] });
  const selection = await ready(env);
  assert.equal(selection.state, 'invalid');
  assert.equal(selection.reason, 'group');
  assert.match(selection.message, new RegExp(INVALID));
  assert.match(selection.message, /组/);

  const { snapshot } = await exportOnce(env);
  assert.equal(snapshot, undefined);
});

test('选中普通图层时提示请只选一个 Frame', async () => {
  const writes = [];
  const rectangle = makeNode({ id: '1:12', name: '按钮底图' }, writes);
  const env = setup({ selection: [rectangle] });
  const selection = await ready(env);
  assert.equal(selection.state, 'invalid');
  assert.equal(selection.reason, 'not-frame');
  assert.match(selection.message, new RegExp(INVALID));
  assert.match(selection.message, /按钮底图/);

  const { snapshot } = await exportOnce(env);
  assert.equal(snapshot, undefined);
});

test('导出单个 Frame 时把可序列化快照与导出上下文交给 UI，且不改动文件', async () => {
  const env = setup();
  const selection = await ready(env);
  assert.equal(selection.state, 'ready');
  assert.equal(selection.frame.id, '1:2');
  assert.equal(selection.frame.name, '主界面');
  assert.equal(selection.frame.width, 800);
  assert.equal(selection.frame.height, 600);

  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  assert.ok(snapshot, '合法选区必须产出快照');

  // 快照必须是可序列化数据（跨线程消息只放纯对象），再按本地对象断言结构。
  const delivered = JSON.parse(JSON.stringify(snapshot));
  const root = delivered.root;
  assert.equal(root.id, '1:2');
  assert.equal(root.name, '主界面');
  assert.equal(root.kind, 'FRAME');
  assert.equal(root.w, 800);
  assert.equal(root.h, 600);
  assert.equal(root.x, 0);
  assert.equal(root.y, 0);
  assert.equal(root.visible, true);
  assert.deepEqual(root.fill, { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.12 }, opacity: 1 });

  const [title, panel, picture, hidden] = root.children;
  assert.equal(title.kind, 'TEXT');
  assert.deepEqual([title.x, title.y, title.w, title.h], [24, 16, 320, 40]);

  assert.equal(panel.kind, 'VECTOR');
  assert.deepEqual(panel.fill, { type: 'SOLID', color: { r: 1, g: 0.4, b: 0.2 }, opacity: 0.5 });
  // 子图层坐标相对父图层。
  assert.deepEqual([panel.children[0].x, panel.children[0].y], [16, 24]);
  assert.equal(panel.children[0].name, '按钮 底');

  assert.equal(picture.kind, 'IMAGE');
  assert.equal(picture.imageHash, 'hash-a');
  assert.equal(picture.imageScaleMode, 'FILL');
  assert.equal(picture.fill, null);

  assert.equal(hidden.visible, false);

  assert.equal(delivered.meta.sourceName, '示例文件');
  assert.equal(delivered.meta.pageName, '主页面');
  assert.equal(delivered.meta.promptVersion, 'v1');
  assert.match(delivered.meta.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  // 导出只读画布：没有写图层、没有改选区。
  assert.deepEqual(env.writes, []);
  assert.deepEqual(env.page.selection, [env.frame]);
});
