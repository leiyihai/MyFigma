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
    mixed: options.mixed ?? Symbol('mixed'),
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

test('快照保留渐变、描边、圆角、效果、旋转与父级裁剪', async () => {
  const writes = [];
  const button = makeNode({
    id: '1:5',
    name: '虚线按钮',
    x: 10,
    y: 12,
    width: 120,
    height: 44,
    fills: [],
    strokes: [solid(0, 0, 0, 0.6)],
    strokeWeight: 2,
    strokeAlign: 'INSIDE',
    dashPattern: [4, 2],
    topLeftRadius: 6,
    topRightRadius: 6,
    bottomRightRadius: 6,
    bottomLeftRadius: 6,
    effects: [{ type: 'LAYER_BLUR', radius: 3, visible: true }],
    rotation: 90
  }, writes);
  const frame = makeNode({
    type: 'FRAME',
    id: '1:2',
    name: '主界面',
    x: 0,
    y: 0,
    width: 800,
    height: 600,
    fills: [{
      type: 'GRADIENT_LINEAR',
      gradientTransform: [[0, 1, 0.25], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
      ],
      opacity: 0.8
    }],
    clipsContent: true,
    rotation: -30,
    topLeftRadius: 12,
    topRightRadius: 0,
    bottomRightRadius: 8,
    bottomLeftRadius: 4,
    effects: [{
      type: 'DROP_SHADOW',
      color: { r: 0, g: 0, b: 0, a: 0.25 },
      offset: { x: 0, y: 4 },
      radius: 8,
      spread: 2,
      visible: true,
      blendMode: 'NORMAL'
    }]
  }, writes, [button]);
  button.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  // 渐变填充：变换矩阵、色标与填充不透明度都要原样进入快照。
  assert.equal(root.fill.type, 'GRADIENT_LINEAR');
  assert.deepEqual(root.fill.gradientTransform, [[0, 1, 0.25], [0, 1, 0]]);
  assert.deepEqual(root.fill.stops, [
    { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
    { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
  ]);
  assert.equal(root.fill.opacity, 0.8);
  assert.equal(root.fills.length, 1);
  assert.deepEqual(root.fills[0], root.fill);

  // 几何、裁剪与旋转。
  assert.equal(root.clipsContent, true);
  assert.equal(root.rotation, -30);
  assert.deepEqual(root.cornerRadii, [12, 0, 8, 4]);

  // 效果只带可序列化的纯对象，offset 摊平成 offsetX／offsetY。
  assert.deepEqual(root.effects, [{
    type: 'DROP_SHADOW',
    color: { r: 0, g: 0, b: 0, a: 0.25 },
    offsetX: 0,
    offsetY: 4,
    radius: 8,
    spread: 2
  }]);

  const child = root.children[0];
  assert.deepEqual(child.stroke, {
    paint: { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 0.6 },
    weight: 2,
    align: 'INSIDE',
    dashPattern: [4, 2],
    cap: 'BUTT',
    join: 'MITER'
  });
  assert.deepEqual(child.cornerRadii, [6, 6, 6, 6]);
  assert.equal(child.cornerRadius, 6);
  assert.deepEqual(child.effects, [{ type: 'LAYER_BLUR', radius: 3 }]);
  assert.equal(child.rotation, 90);
  assert.deepEqual(env.writes, []);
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

test('文本节点快照保留原文、字体与排版，字重从字体样式解析', async () => {
  const writes = [];
  const title = makeNode({
    type: 'TEXT',
    id: '1:3',
    name: '标题文本',
    x: 24,
    y: 16,
    width: 320,
    height: 48,
    characters: '你好，世界',
    fontName: { family: 'Microsoft YaHei', style: 'SemiBold Italic' },
    fontSize: 24,
    lineHeight: { unit: 'PIXELS', value: 32 },
    letterSpacing: { unit: 'PERCENT', value: 5 },
    textAlignHorizontal: 'CENTER',
    textAlignVertical: 'CENTER',
    textCase: 'UPPER',
    fills: [solid(1, 1, 1)]
  }, writes);
  const frame = makeNode({
    type: 'FRAME', id: '1:2', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0.1, 0.1, 0.12)]
  }, writes, [title]);
  title.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.deepEqual(root.children[0].text, {
    characters: '你好，世界',
    fontFamily: 'Microsoft YaHei',
    fontStyle: 'SemiBold Italic',
    fontWeight: 600,
    fontSize: 24,
    lineHeight: { unit: 'PIXELS', value: 32 },
    letterSpacing: { unit: 'PERCENT', value: 5 },
    align: 'CENTER',
    verticalAlign: 'CENTER',
    textCase: 'UPPER',
    color: { r: 1, g: 1, b: 1, a: 1 }
  });
});

test('混合字体与混合字号时取第一段样式，原文不丢', async () => {
  const writes = [];
  const MIXED = Symbol('mixed');
  const title = makeNode({
    type: 'TEXT',
    id: '1:3',
    name: '混合文本',
    x: 0,
    y: 0,
    width: 320,
    height: 48,
    characters: '混合样式文本',
    fontName: MIXED,
    fontSize: MIXED,
    lineHeight: MIXED,
    letterSpacing: MIXED,
    textCase: MIXED,
    textAlignHorizontal: 'LEFT',
    fills: [solid(0, 0, 0)],
    getStyledTextSegments: () => [{
      fontName: { family: 'Mixed Sans', style: 'Bold' },
      fontSize: 18,
      lineHeight: { unit: 'AUTO' },
      letterSpacing: { unit: 'PIXELS', value: 0 },
      textCase: 'ORIGINAL'
    }]
  }, writes);
  const frame = makeNode({
    type: 'FRAME', id: '1:2', name: '主界面', x: 0, y: 0, width: 800, height: 600
  }, writes, [title]);
  title.parent = frame;

  const env = setup({ frame, selection: [frame], mixed: MIXED });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;
  const text = root.children[0].text;

  assert.equal(text.characters, '混合样式文本');
  assert.equal(text.fontFamily, 'Mixed Sans');
  assert.equal(text.fontStyle, 'Bold');
  assert.equal(text.fontWeight, 700);
  assert.equal(text.fontSize, 18);
  assert.deepEqual(text.lineHeight, { unit: 'AUTO' });
  assert.deepEqual(text.letterSpacing, { unit: 'PIXELS', value: 0 });
  assert.equal(text.textCase, 'ORIGINAL');
});
