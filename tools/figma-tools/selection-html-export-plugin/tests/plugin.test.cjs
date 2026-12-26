const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { builtPath, PANEL_SIZE } = require('./built-plugin.cjs');

const INVALID = '请选择一个或多个 Frame';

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
  node.setSharedPluginData = () => writes.push('setSharedPluginData');
  if (typeof node.getSharedPluginData !== 'function') {
    const shared = node._sharedPluginData ?? {};
    node.getSharedPluginData = (ns, key) => (shared[ns] && typeof shared[ns][key] === 'string' ? shared[ns][key] : '');
  }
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
  const images = options.images ?? {};
  const figma = {
    root: { type: 'DOCUMENT', name: options.sourceName ?? '示例文件' },
    currentPage: page,
    mixed: options.mixed ?? Symbol('mixed'),
    showUI(html, options) { uiHtml = html; uiOptions = options; },
    on(name, handler) { events[name] = handler; },
    // 图片素材替身：`getBytesAsync` 返回源文件字节，失败时抛出（主线程要记缺项而不是整次失败）。
    getImageByHash(hash) {
      const entry = images[hash];
      if (!entry) return null;
      return {
        hash,
        async getBytesAsync() {
          if (entry.fail) throw new Error(entry.fail);
          return entry.bytes ?? Uint8Array.from([1, 2, 3]);
        },
        async getSizeAsync() {
          if (entry.sizeFails) throw new Error('size unavailable');
          return { width: entry.width ?? 0, height: entry.height ?? 0 };
        }
      };
    },
    ui: {
      postMessage(message) { messages.push(message); },
      onmessage: null
    }
  };
  const intervals = new Map();
  let nextIntervalId = 1;
  const fakeSetInterval = (fn, ms) => {
    const id = nextIntervalId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  const fakeClearInterval = id => { intervals.delete(id); };
  const tickIntervals = () => {
    for (const entry of [...intervals.values()]) entry.fn();
  };
  const sandbox = { figma, __html__: '<html>panel</html>', console, setTimeout, clearTimeout };
  if (options.withIntervals) {
    sandbox.setInterval = fakeSetInterval;
    sandbox.clearInterval = fakeClearInterval;
  }
  vm.runInNewContext(fs.readFileSync(builtPath('main'), 'utf8'), sandbox);
  return { figma, page, frame, selection, messages, writes, events, uiHtml, uiOptions, intervals, tickIntervals };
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

for (const positions of [['1-2', '2-2', '3-2'], ['2-1', '2-2', '2-3']]) {
  test(`快照识别退化为三片的九宫格 ${positions.join('/')}`, async () => {
    const writes = [];
    const slices = positions.map((position, index) => makeNode({
      id: `slice-${index}`, name: `切片 ${position}`,
      fills: [{ type: 'IMAGE', imageHash: 'shared', scaleMode: 'CROP', imageTransform: [[1, 0, 0], [0, 1, 0]] }]
    }, writes));
    const frame = makeNode({ type: 'FRAME', id: 'root', name: '底板' }, writes, slices);
    const env = setup({ frame });
    const { snapshot } = await exportOnce(env);
    assert.ok(snapshot);
    assert.ok(snapshot.root.children.every(child => child.nineSlice === true));
    assert.deepEqual(writes, []);
  });
}

test('面板以工具箱尺寸打开，并把 UI 的 HTML 交给 Figma', async () => {
  const env = setup();
  assert.equal(env.uiHtml, '<html>panel</html>');
  assert.deepEqual({ width: env.uiOptions.width, height: env.uiOptions.height }, PANEL_SIZE);
});

test('空选区提示请选择一个或多个 Frame，导出时不产生任何快照', async () => {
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

test('多选混入非 Frame 对象时提示请选择一个或多个 Frame，不做包围盒合成', async () => {
  const writes = [];
  const env = setup();
  const rect = makeNode({ id: '1:9', name: '混入矩形' }, writes);
  env.page.selection = [env.frame, rect];
  const selection = await ready(env);
  assert.equal(selection.state, 'invalid');
  assert.equal(selection.reason, 'mixed');
  assert.match(selection.message, new RegExp(INVALID));
  assert.match(selection.message, /混入矩形/);

  const { snapshot, failed } = await exportOnce(env);
  assert.equal(snapshot, undefined);
  assert.match(failed.message, new RegExp(INVALID));
});

test('选中 Group 时提示请选择一个或多个 Frame，不递归找里面的 Frame', async () => {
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

test('选中普通图层时提示请选择一个或多个 Frame', async () => {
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
  assert.equal(delivered.meta.promptVersion, 'v8');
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

/** 把 `assets` 批次摊平成素材清单，保持消息顺序。 */
function assetItems(env) {
  return env.messages
    .filter(message => message.type === 'assets')
    .flatMap(message => message.items);
}

function imageFrame(writes, images, overrides = {}) {
  const children = images.map((image, index) => makeNode({
    id: image.id ?? `1:${20 + index}`,
    name: image.name ?? `图片 ${index + 1}`,
    x: index * 60,
    y: 0,
    width: 60,
    height: 60,
    fills: [{
      type: 'IMAGE',
      imageHash: image.hash,
      scaleMode: image.scaleMode ?? 'FILL',
      imageTransform: image.imageTransform,
      scalingFactor: image.scalingFactor,
      rotation: image.rotation
    }]
  }, writes));
  const frame = makeNode({
    type: 'FRAME', id: '1:2', name: '图片界面', x: 0, y: 0, width: 800, height: 600, fills: []
  }, writes, children);
  for (const child of children) child.parent = frame;
  return { ...frame, ...overrides };
}

test('图片字节按 hash 去重后分批交给 UI，顺序是先快照、再素材、最后 assets-done', async () => {
  const writes = [];
  const frame = imageFrame(writes, [
    { id: '1:20', name: '背景图', hash: 'hash-a' },
    { id: '1:21', name: '缩略图', hash: 'hash-b' },
    { id: '1:22', name: '背景图 再用', hash: 'hash-a' }
  ]);
  const env = setup({
    frame,
    images: {
      'hash-a': { bytes: Uint8Array.from([1, 2, 3, 4]), width: 800, height: 600 },
      'hash-b': { bytes: Uint8Array.from([9, 8, 7]), width: 320, height: 240 }
    }
  });

  const { failed } = await exportOnce(env);
  assert.equal(failed, undefined);

  const types = env.messages.map(message => message.type);
  assert.ok(types.indexOf('snapshot') < types.indexOf('assets'), '先发快照再发素材');
  assert.ok(types.indexOf('assets') < types.indexOf('assets-done'), '素材发完再结束');

  const items = assetItems(env);
  assert.deepEqual(items.map(item => item.hash), ['hash-a', 'hash-b'], '同一 hash 只取一次，按首次出现顺序');
  assert.deepEqual([...items[0].bytes], [1, 2, 3, 4]);
  assert.deepEqual([...items[1].bytes], [9, 8, 7]);
  assert.deepEqual([items[0].width, items[0].height], [800, 600]);
  assert.deepEqual([items[1].width, items[1].height], [320, 240]);

  const done = latest(env, 'assets-done');
  assert.deepEqual(Array.from(done.missing), []);
  assert.deepEqual(env.writes, []);
});

test('素材数量多时分成多个批次，避免一次性搬运超大字节', async () => {
  const writes = [];
  const nodes = Array.from({ length: 20 }, (_, index) => ({
    id: `1:${30 + index}`,
    name: `图 ${index}`,
    hash: `hash-${index}`
  }));
  const env = setup({ frame: imageFrame(writes, nodes), images: {} });
  env.figma.getImageByHash = hash => ({
    hash,
    getBytesAsync: async () => Uint8Array.from([1]),
    getSizeAsync: async () => ({ width: 10, height: 10 })
  });

  const { snapshot } = await exportOnce(env);
  assert.ok(snapshot, '导出不因分批而失败');
  const batches = env.messages.filter(message => message.type === 'assets');
  assert.ok(batches.length >= 2, `20 张素材应拆成多批，实际 ${batches.length} 批`);
  assert.equal(batches.flatMap(batch => batch.items).length, 20);
  assert.equal(latest(env, 'assets-done').missing.length, 0);
});

test('单张素材取字节失败只记缺项，其余素材照常发出、导出仍继续', async () => {
  const writes = [];
  const frame = imageFrame(writes, [
    { id: '1:20', name: '坏图', hash: 'hash-bad' },
    { id: '1:21', name: '好图', hash: 'hash-good' }
  ]);
  const env = setup({
    frame,
    images: {
      'hash-bad': { fail: 'boom' },
      'hash-good': { bytes: Uint8Array.from([5, 5]), width: 100, height: 100 }
    }
  });

  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined, '单张素材失败不算整次导出失败');
  assert.ok(snapshot, '快照照常产出');
  assert.deepEqual(assetItems(env).map(item => item.hash), ['hash-good']);

  const done = latest(env, 'assets-done');
  assert.equal(done.missing.length, 1);
  assert.equal(done.missing[0].hash, 'hash-bad');
  assert.equal(done.missing[0].name, '坏图');
  assert.equal(done.missing[0].kind, 'asset', '图片取字节失败记为素材缺项');
  assert.match(done.missing[0].reason, /取图片字节失败：boom/);
});

test('图片素材不存在或字节为空时也记缺项，不中断导出', async () => {
  const writes = [];
  const frame = imageFrame(writes, [
    { id: '1:20', name: '不存在的图', hash: 'hash-none' },
    { id: '1:21', name: '空字节', hash: 'hash-empty' }
  ]);
  const env = setup({
    frame,
    images: { 'hash-empty': { bytes: Uint8Array.from([]), width: 10, height: 10 } }
  });

  const { snapshot } = await exportOnce(env);
  assert.ok(snapshot, '缺素材不影响快照');
  assert.deepEqual(assetItems(env), []);
  const missing = Array.from(latest(env, 'assets-done').missing);
  assert.deepEqual(missing.map(item => item.name), ['不存在的图', '空字节']);
  assert.match(missing[0].reason, /找不到这张图片/);
  assert.match(missing[1].reason, /图片字节为空/);
  for (const item of missing) assert.equal(item.kind, 'asset');
});

test('快照带上图片的裁切矩阵、平铺倍数与旋转角', async () => {
  const writes = [];
  const frame = imageFrame(writes, [
    {
      id: '1:20',
      name: '裁切图',
      hash: 'hash-crop',
      scaleMode: 'CROP',
      imageTransform: [[0.5, 0, 0.25], [0, 0.5, 0.1]]
    },
    {
      id: '1:21',
      name: '平铺图',
      hash: 'hash-tile',
      scaleMode: 'TILE',
      scalingFactor: 0.25,
      rotation: 90
    }
  ]);
  const env = setup({ frame, images: {} });

  const { snapshot: delivered } = await exportOnce(env);
  const snapshot = JSON.parse(JSON.stringify(delivered)).root;
  const [crop, tile] = snapshot.children;

  assert.equal(crop.imageScaleMode, 'CROP');
  assert.deepEqual(crop.imageTransform, [[0.5, 0, 0.25], [0, 0.5, 0.1]]);
  assert.equal(tile.imageScaleMode, 'TILE');
  assert.equal(tile.scalingFactor, undefined, '相机字段不串位');
  assert.equal(tile.imageScalingFactor, 0.25);
  assert.equal(tile.imageRotation, 90);
  // 图片填充仍然不落到 fills 里（由 imageHash 单独表达）。
  assert.equal(crop.fill, null);
  assert.deepEqual(crop.fills, []);
  assert.deepEqual(env.writes, []);
});

/** 给节点挂一个记录导出设置的 PNG 导出替身（主线程整块贴图走 exportAsync）。 */
function stubExport(node, records, bytes = Uint8Array.from([9, 8, 7])) {
  node.exportAsync = async settings => {
    records.push({ id: node.id, settings });
    if (bytes instanceof Error) throw bytes;
    return bytes;
  };
  return node;
}

test('噪点效果把最近的不透明 Frame 整块导出，并以不透明位图走素材管线', async () => {
  const writes = [];
  const exports = [];
  const leaf = makeNode({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE', visible: true }], fills: [solid(1, 0, 0)] }, writes);
  const panel = makeNode({
    id: '1:2', type: 'FRAME', name: '噪点面板', x: 40, y: 80, width: 400, height: 240,
    fills: [solid(1, 1, 1)]
  }, writes, [leaf]);
  leaf.parent = panel;
  stubExport(panel, exports, Uint8Array.from([9, 8, 7]));
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0.2, 0.4, 0.6)]
  }, writes, [panel]);
  panel.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  const root = JSON.parse(JSON.stringify(snapshot)).root;
  const flat = root.children[0];

  // 粒度是最近的不透明 Frame，不是只贴出问题图层。
  assert.equal(root.children.length, 1);
  assert.equal(flat.id, '1:2');
  assert.equal(flat.kind, 'FLAT');
  assert.equal(flat.isFlat, true);
  assert.match(flat.flatReason, /噪点效果/);
  assert.equal(flat.imageHash, 'flat:1:2');
  assert.deepEqual(flat.children, [], '整块贴图后不再展开子树');
  assert.equal(root.children.some(child => child.id === '1:3'), false);

  // 导出设置：PNG、2x 高清、仅导出节点自身子树（不把画布背后其他层烤进位图），未旋转时按渲染包围盒保留溢出子层与界外阴影。
  assert.deepEqual(JSON.parse(JSON.stringify(exports.map(entry => entry.settings))), [{
    format: 'PNG',
    constraint: { type: 'SCALE', value: 2 },
    contentsOnly: true,
    useAbsoluteBounds: false
  }]);

  const items = assetItems(env);
  assert.equal(items.length, 1);
  assert.equal(items[0].hash, 'flat:1:2');
  assert.equal(items[0].name, '噪点面板');
  assert.equal(items[0].flat, true);
  assert.equal(
    items[0].background,
    '#ffffff',
    '合成底色取 boundary 自身的填充，不再取父级链上的颜色'
  );
  assert.deepEqual([...items[0].bytes], [9, 8, 7]);
  assert.deepEqual(env.writes, []);
});

test('没有命中整块贴图条件时不导出位图，也不产生 flat 素材', async () => {
  const env = setup();
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.isFlat, undefined);
  for (const child of root.children) assert.equal(child.isFlat, undefined);
  assert.deepEqual(assetItems(env).filter(item => item.flat), []);
});

test('图层名后缀 #flat 强制整块、#dom 强制拆 DOM', async () => {
  const writes = [];
  const exports = [];
  const card = makeNode({
    id: '1:3', name: '卡片 #flat', x: 10, y: 10, width: 120, height: 60,
    fills: [solid(0.5, 0.5, 0.5)]
  }, writes);
  const overlay = makeNode({
    id: '1:4', name: '叠加 #dom', x: 200, y: 10, width: 120, height: 60,
    blendMode: 'MULTIPLY', fills: [solid(1, 0, 0)]
  }, writes);
  stubExport(card, exports);
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)]
  }, writes, [card, overlay]);
  card.parent = frame;
  overlay.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  const forcedFlat = root.children.find(child => child.id === '1:3');
  assert.equal(forcedFlat.isFlat, true);
  assert.match(forcedFlat.flatReason, /#flat/);
  assert.equal(forcedFlat.imageHash, 'flat:1:3');

  const forcedDom = root.children.find(child => child.id === '1:4');
  assert.equal(forcedDom.isFlat, undefined, '#dom 必须保持 DOM');
  assert.equal(forcedDom.kind, 'VECTOR');

  assert.deepEqual(assetItems(env).map(item => item.hash), ['flat:1:3']);
  assert.deepEqual(exports.map(entry => entry.id), ['1:3']);
});

test('超过 400 个节点的实例整块贴图，快照不再展开它的子树', async () => {
  const writes = [];
  const exports = [];
  const children = Array.from({ length: 400 }, (_, index) => makeNode({
    id: `2:${index + 1}`, name: `子层 ${index + 1}`, x: 0, y: 0, width: 8, height: 8
  }, writes));
  const instance = makeNode({
    id: '2:0', type: 'INSTANCE', name: '大实例', x: 0, y: 0, width: 200, height: 100
  }, writes, children);
  for (const child of children) child.parent = instance;
  stubExport(instance, exports);
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)]
  }, writes, [instance]);
  instance.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;
  const flat = root.children[0];

  assert.equal(flat.isFlat, true);
  assert.match(flat.flatReason, /400/);
  assert.equal(flat.imageHash, 'flat:2:0');
  assert.deepEqual(flat.children, []);
  assert.deepEqual(exports.map(entry => entry.id), ['2:0']);
  assert.deepEqual(assetItems(env).map(item => item.hash), ['flat:2:0']);
});

test('整块贴图导出失败只记缺项，快照与导出流程仍然继续', async () => {
  const writes = [];
  const leaf = makeNode({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE', visible: true }], fills: [solid(1, 0, 0)] }, writes);
  const panel = makeNode({
    id: '1:2', type: 'FRAME', name: '叠加面板', x: 40, y: 80, width: 400, height: 240,
    fills: [solid(1, 1, 1)]
  }, writes, [leaf]);
  leaf.parent = panel;
  panel.exportAsync = async () => { throw new Error('boom'); };
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)]
  }, writes, [panel]);
  panel.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined, '单张位图导出失败不算整次导出失败');
  assert.equal(JSON.parse(JSON.stringify(snapshot)).root.children[0].isFlat, true);
  assert.deepEqual(assetItems(env), []);

  const missing = Array.from(latest(env, 'assets-done').missing);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].hash, 'flat:1:2');
  assert.equal(missing[0].name, '叠加面板');
  assert.equal(missing[0].kind, 'node', '节点位图导出失败记为节点缺项，不和图片缺项混在一起');
  assert.match(missing[0].reason, /整块贴图导出失败：boom/);
});

test('选区帧自身命中触发条件时整块导出整个 Frame', async () => {
  const writes = [];
  const exports = [];
  const leaf = makeNode({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE', visible: true }], fills: [solid(0, 1, 0)] }, writes);
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)]
  }, writes, [leaf]);
  leaf.parent = frame;
  stubExport(frame, exports);

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.isFlat, true);
  assert.equal(root.kind, 'FLAT');
  assert.match(root.flatReason, /噪点效果/);
  assert.equal(root.imageHash, 'flat:1:1');
  assert.deepEqual(root.children, []);
  assert.deepEqual(exports.map(entry => entry.id), ['1:1']);
  assert.equal(assetItems(env).length, 1);
  assert.equal(assetItems(env)[0].background, '#000000');
});
test('不可见图层的混合模式不触发整块贴图', async () => {
  const writes = [];
  const hidden = makeNode({
    id: '1:3', name: '隐藏叠加', blendMode: 'MULTIPLY', visible: false, fills: [solid(1, 0, 0)]
  }, writes);
  const frame = makeNode({
    type: 'FRAME', id: '1:1', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)]
  }, writes, [hidden]);
  hidden.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.children[0].isFlat, undefined);
  assert.deepEqual(assetItems(env), []);
});

test('#dom 祖先迫使以子树为单位贴图：边界取该祖先的下一层，原因写进快照', async () => {
  const writes = [];
  const exports = [];
  const leaf = makeNode({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE', visible: true }], fills: [solid(1, 0, 0)] }, writes);
  const card = makeNode({
    id: '1:4', type: 'GROUP', name: '卡片', x: 20, y: 20, width: 200, height: 100,
    fills: [solid(0.5, 0.5, 0.5)], children: [leaf]
  }, writes);
  leaf.parent = card;
  const panel = makeNode({
    id: '1:2', type: 'FRAME', name: '面板 #dom', x: 0, y: 0, width: 400, height: 300,
    fills: [solid(1, 1, 1)], children: [card]
  }, writes);
  card.parent = panel;
  stubExport(card, exports);
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)], children: [panel]
  }, writes);
  panel.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  // #dom 面板保持 DOM；贴图边界是它下面那一层子树，而不是只贴出问题的叶子层。
  const panelNode = root.children[0];
  assert.equal(panelNode.id, '1:2');
  assert.equal(panelNode.isFlat, undefined);
  const flat = panelNode.children[0];
  assert.equal(flat.id, '1:4');
  assert.equal(flat.isFlat, true);
  assert.match(flat.flatReason, /噪点效果/);
  assert.match(flat.flatReason, /#dom 祖先迫使以子树为单位贴图/);
  assert.deepEqual(flat.children, [], '子树整体贴图，不再展开子层');
  assert.deepEqual(exports.map(entry => entry.id), ['1:4']);
  assert.deepEqual(assetItems(env).map(item => item.hash), ['flat:1:4']);
});

test('整块贴图底色取 boundary 自身填充；不是不透明纯色时记为近似色并写进原因', async () => {
  const writes = [];
  const exports = [];
  const leaf = makeNode({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE', visible: true }], fills: [solid(1, 0, 0)] }, writes);
  const panel = makeNode({
    id: '1:2', type: 'FRAME', name: '渐变面板', x: 40, y: 80, width: 400, height: 240,
    fills: [{
      type: 'GRADIENT_LINEAR',
      gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
      ]
    }],
    children: [leaf]
  }, writes);
  leaf.parent = panel;
  stubExport(panel, exports);
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)], children: [panel]
  }, writes);
  panel.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const flat = JSON.parse(JSON.stringify(snapshot)).root.children[0];

  assert.equal(flat.isFlat, true);
  assert.match(flat.flatReason, /背景为近似色/);
  const item = assetItems(env)[0];
  assert.equal(item.background, '#ff0000', '近似色取 boundary 自身渐变的第一个色标');
  // 没有父级链上的颜色混进来。
  assert.notEqual(item.background, '#000000');
});

test('透明容器子树被整块贴图时不铺黑底、只导出自身子树（防止背景残影）', async () => {
  const writes = [];
  const exports = [];
  const noiseChild = makeNode({ id: '1:4', name: '奖券噪点', effects: [{ type: 'NOISE', visible: true }], fills: [solid(0.5, 0.2, 0.8)] }, writes);
  const chestItem = makeNode({
    id: '1:3', type: 'FRAME', name: '5 抽宝箱', x: 0, y: 0, width: 120, height: 64,
    fills: [], children: [noiseChild]
  }, writes);
  noiseChild.parent = chestItem;
  stubExport(chestItem, exports);
  const glow = makeNode({
    id: '1:5', type: 'RECTANGLE', name: '光效', blendMode: 'COLOR_DODGE', fills: [solid(1, 0.8, 0.2)]
  }, writes);
  const container = makeNode({
    id: '1:2', type: 'FRAME', name: '累计宝箱', x: 527, y: 163, width: 120, height: 389,
    fills: [], children: [chestItem, glow]
  }, writes);
  chestItem.parent = container;
  glow.parent = container;
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '召唤秘阵', x: 0, y: 0, width: 1280, height: 720,
    fills: [solid(0.1, 0.1, 0.2)], children: [container]
  }, writes);
  container.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const flat = JSON.parse(JSON.stringify(snapshot)).root.children[0].children[0];

  assert.equal(flat.id, '1:3');
  assert.equal(flat.isFlat, true);
  assert.doesNotMatch(flat.flatReason, /#17171a/, '透明子树不再强行用 #17171a 铺底');
  assert.equal(exports.length, 1);
  assert.equal(exports[0].settings.contentsOnly, true);
  assert.equal(exports[0].settings.useAbsoluteBounds, false);
  const item = assetItems(env)[0];
  assert.equal(item.background, undefined, '透明子树不传不透明铺底色');
});

test('未裁剪子树内容超出框顶边时，整块贴图按 absoluteRenderBounds 扩展位置与尺寸，不裁切溢出内容', async () => {
  const writes = [];
  const exports = [];
  const noiseChild = makeNode({ id: '1:4', name: '奖券噪点', effects: [{ type: 'NOISE', visible: true }], fills: [solid(0.5, 0.2, 0.8)] }, writes);
  const chestItem = makeNode({
    id: '1:3', type: 'FRAME', name: '5 抽宝箱', x: 0, y: 0, width: 120, height: 64,
    fills: [], children: [noiseChild],
    absoluteBoundingBox: { x: 527, y: 163, width: 120, height: 64 },
    absoluteRenderBounds: { x: 525, y: 155, width: 124, height: 72 }
  }, writes);
  noiseChild.parent = chestItem;
  stubExport(chestItem, exports);
  const glow = makeNode({
    id: '1:5', type: 'RECTANGLE', name: '光效', blendMode: 'COLOR_DODGE', fills: [solid(1, 0.8, 0.2)]
  }, writes);
  const container = makeNode({
    id: '1:2', type: 'FRAME', name: '累计宝箱', x: 527, y: 163, width: 120, height: 389,
    fills: [], children: [chestItem, glow]
  }, writes);
  chestItem.parent = container;
  glow.parent = container;
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '召唤秘阵', x: 0, y: 0, width: 1280, height: 720,
    fills: [solid(0.1, 0.1, 0.2)], children: [container]
  }, writes);
  container.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const flat = JSON.parse(JSON.stringify(snapshot)).root.children[0].children[0];

  assert.equal(flat.x, -2, '向左溢出 2px 应同步偏移 x');
  assert.equal(flat.y, -8, '向上溢出 8px（宝箱盖／头像头顶）应同步偏移 y');
  assert.equal(flat.w, 124);
  assert.equal(flat.h, 72);
  assert.equal(exports[0].settings.useAbsoluteBounds, false);
  const item = assetItems(env)[0];
  assert.equal(item.width, 248, '2× 导出像素宽应为渲染框宽度的 2 倍');
  assert.equal(item.height, 144, '2× 导出像素高应为渲染框高度的 2 倍');
});

test('宝箱内的非蒙版布尔勾选仅贴自身（2× 透明 PNG），箱体与红点保持清晰 DOM', async () => {
  const writes = [];
  const exports = [];
  const boolCheck = makeNode({
    id: '5:3', type: 'BOOLEAN_OPERATION', name: '已领取勾选', x: 40, y: 18, width: 20, height: 20,
    fills: [solid(0.1, 0.9, 0.2)]
  }, writes);
  stubExport(boolCheck, exports);
  const chestArt = makeNode({
    id: '5:4', name: '箱体美术', x: 10, y: 6, width: 52, height: 48,
    fills: [{ type: 'IMAGE', imageHash: 'chest-blue', scaleMode: 'FILL' }]
  }, writes);
  const chest = makeNode({
    id: '5:2', type: 'FRAME', name: '5 抽宝箱', x: 0, y: 0, width: 120, height: 64,
    fills: [solid(0.1, 0.1, 0.15)], children: [chestArt, boolCheck]
  }, writes);
  chestArt.parent = chest;
  boolCheck.parent = chest;
  const frame = makeNode({
    id: '5:1', type: 'FRAME', name: '召唤秘阵', x: 0, y: 0, width: 1280, height: 720,
    fills: [solid(0.05, 0.05, 0.08)], children: [chest]
  }, writes);
  chest.parent = frame;

  const env = setup({
    frame,
    selection: [frame],
    images: { 'chest-blue': { bytes: Uint8Array.from([1, 2, 3]), width: 617, height: 524 } }
  });
  const { snapshot } = await exportOnce(env);
  const chestSnap = JSON.parse(JSON.stringify(snapshot)).root.children[0];
  assert.equal(chestSnap.isFlat, undefined, '宝箱本身保持 DOM，不被布尔勾选拍扁');
  assert.equal(chestSnap.children[0].imageHash, 'chest-blue');
  assert.equal(chestSnap.children[1].isFlat, true);
  assert.equal(chestSnap.children[1].id, '5:3');
  assert.deepEqual(exports.map(e => ({ id: e.id, scale: e.settings.constraint.value })), [{ id: '5:3', scale: 2 }]);
  const flatAsset = assetItems(env).find(item => item.flat);
  assert.equal(flatAsset.background, undefined, '非矩形布尔节点必须保留透明通道，不铺实心色');
});

test('导出时自动收集实例关联的主组件变体集与同前缀兄弟组件，复用图片去重且不写画布', async () => {
  const writes = [];
  const varS = makeNode({
    id: '90:1', type: 'COMPONENT', name: '品质=S', x: 100, y: 20, width: 112, height: 80,
    fills: [{ type: 'IMAGE', imageHash: 'bg-s', scaleMode: 'FILL' }]
  }, writes);
  const varC = makeNode({
    id: '90:2', type: 'COMPONENT', name: '品质=C', x: 240, y: 20, width: 112, height: 80,
    fills: [{ type: 'IMAGE', imageHash: 'bg-c', scaleMode: 'FILL' }]
  }, writes);
  const compSet = makeNode({
    id: '90:0', type: 'COMPONENT_SET', name: '品质底图', x: 0, y: 0, width: 400, height: 120,
    children: [varS, varC]
  }, writes);
  varS.parent = compSet;
  varC.parent = compSet;

  const badgeA = makeNode({
    id: '91:1', type: 'COMPONENT', name: '品质角标/A', x: 0, y: 0, width: 24, height: 24,
    fills: [{ type: 'IMAGE', imageHash: 'badge-a', scaleMode: 'FILL' }]
  }, writes);
  const badgeC = makeNode({
    id: '91:2', type: 'COMPONENT', name: '品质角标/C', x: 30, y: 0, width: 24, height: 24,
    fills: [{ type: 'IMAGE', imageHash: 'badge-c', scaleMode: 'FILL' }]
  }, writes);
  const compSection = makeNode({
    id: '91:0', type: 'FRAME', name: '组件区', x: 0, y: 0, width: 400, height: 200,
    children: [badgeA, badgeC]
  }, writes);
  badgeA.parent = compSection;
  badgeC.parent = compSection;

  const cardInst = makeNode({
    id: '92:1', type: 'INSTANCE', name: 'C牌实例', x: 40, y: 40, width: 112, height: 80,
    fills: [{ type: 'IMAGE', imageHash: 'bg-c', scaleMode: 'FILL' }],
    async getMainComponentAsync() { return varC; }
  }, writes);
  const badgeInst = makeNode({
    id: '92:2', type: 'INSTANCE', name: 'C角标实例', x: 10, y: 10, width: 24, height: 24,
    fills: [{ type: 'IMAGE', imageHash: 'badge-c', scaleMode: 'FILL' }],
    async getMainComponentAsync() { return badgeC; }
  }, writes);
  const frame = makeNode({
    id: '92:0', type: 'FRAME', name: '牌阵屏', x: 0, y: 0, width: 1280, height: 720,
    fills: [solid(0.1, 0.1, 0.15)], children: [cardInst, badgeInst]
  }, writes);
  cardInst.parent = frame;
  badgeInst.parent = frame;

  const env = setup({
    frame,
    selection: [frame],
    images: {
      'bg-s': { bytes: Uint8Array.from([1, 1]), width: 112, height: 80 },
      'bg-c': { bytes: Uint8Array.from([2, 2]), width: 112, height: 80 },
      'badge-a': { bytes: Uint8Array.from([3, 3]), width: 24, height: 24 },
      'badge-c': { bytes: Uint8Array.from([4, 4]), width: 24, height: 24 }
    }
  });
  const { snapshot } = await exportOnce(env);
  const snapObj = JSON.parse(JSON.stringify(snapshot));
  assert.equal(snapObj.components.length, 4, '应打包 品质底图(S/C) 与 品质角标(A/C) 共 4 个关联组件');
  assert.deepEqual(
    snapObj.components.map(c => `${c.setName}:${c.variantName}:${c.source}`),
    ['品质底图:品质=S:set-variant', '品质底图:品质=C:set-variant', '品质角标:A:prefix-sibling', '品质角标:C:prefix-sibling']
  );
  assert.equal(snapObj.components[0].snapshot.x, 0, '打包组件坐标归一为 0,0');
  assert.equal(snapObj.components[0].snapshot.y, 0);
  // 原屏没出场的 bg-s 与 badge-a 也一并被去重拉取，且 bg-c/badge-c 只发一次。
  assert.deepEqual(assetItems(env).map(i => i.hash).sort(), ['badge-a', 'badge-c', 'bg-c', 'bg-s']);
  assert.deepEqual(env.writes, [], '收集关联组件严格只读画布');

  // 关闭开关时不再收集关联组件。
  env.messages.length = 0;
  await env.figma.ui.onmessage({ type: 'export', includeComponents: false });
  await flush();
  const snapOff = JSON.parse(JSON.stringify(latest(env, 'snapshot')));
  assert.deepEqual(snapOff.components, []);
});

test('非蒙版 VECTOR 路径节点（如绿色加号）拍入 vectorPaths 并在导出稿中渲染为内联 SVG，而非实心方块', async () => {
  const writes = [];
  const plus = makeNode({
    id: '1:9',
    type: 'VECTOR',
    name: '可购买标识',
    x: 52,
    y: 22,
    width: 14,
    height: 14,
    fills: [solid(0.18, 0.95, 0.16)],
    strokes: [solid(0, 0, 0)],
    strokeWeight: 1,
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M5 0H9V5H14V9H9V14H5V9H0V5H5V0Z' }]
  }, writes);
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '货币栏', x: 0, y: 0, width: 120, height: 60,
    fills: [solid(0.1, 0.1, 0.1)], children: [plus]
  }, writes);
  plus.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;
  const plusSnap = root.children[0];
  assert.deepEqual(plusSnap.vectorPaths, [{ windingRule: 'NONZERO', data: 'M5 0H9V5H14V9H9V14H5V9H0V5H5V0Z' }]);

  const { generateExport } = require('../dist/generator.cjs');
  const out = generateExport({ root, meta: { sourceName: 't', pageName: 'p', exportedAt: '2026-01-01T00:00:00.000Z', promptVersion: 'v4' } });
  assert.match(out.html, /<svg class="layer-svg" viewBox="0 0 14 14"/);
  assert.match(out.html, /d="M5 0H9V5H14V9H9V14H5V9H0V5H5V0Z"/);
  const plusDiv = out.html.match(/<div class="layer" data-layer="可购买标识"[^>]*>/)[0];
  assert.doesNotMatch(plusDiv, /background-color:/, '外层 div 不再画成实心绿色方块');
});

test('角度渐变被 #dom 覆盖时不再静默降级：快照带降级原因，颜色按首色标近似', async () => {
  const writes = [];
  const gradient = makeNode({
    id: '1:3', name: '角度渐变 #dom', x: 10, y: 10, width: 200, height: 100,
    fills: [{
      type: 'GRADIENT_ANGULAR',
      gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0.5, b: 0, a: 1 } },
        { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }
      ]
    }]
  }, writes);
  const frame = makeNode({
    id: '1:1', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600, fills: [],
    children: [gradient]
  }, writes);
  gradient.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const node = JSON.parse(JSON.stringify(snapshot)).root.children[0];

  // #dom 要求这一层保持 DOM，于是按首色标近似；降级原因必须带出去，不许静默。
  assert.equal(node.isFlat, undefined);
  assert.match(node.fillDegraded, /角度／菱形渐变/);
  assert.deepEqual(node.fill, {
    type: 'SOLID',
    color: { r: 1, g: 0.5, b: 0, a: 1 },
    opacity: 1
  });
});

test('主线程只读读取 Pigma 共享插件数据（ligma/3d 与分块），保护模型层不被自动整块吞掉', async () => {
  const { REAL_SETTINGS, packModel, buildCubeGlb } = require('./model-fixtures.cjs');
  const packed = packModel('cube.glb', { 'cube.glb': buildCubeGlb() }, 250);
  const shared = {
    ligma: {
      '3d': JSON.stringify({ ...REAL_SETTINGS, file: 'cube.glb' }),
      '3d-model': String(packed.chunks.length)
    }
  };
  packed.chunks.forEach((chunk, i) => { shared.ligma[`3d-model-${i}`] = chunk; });

  const writes = [];
  const exports = [];
  const modelNode = makeNode({
    id: '188:206', name: '英雄模型', x: 10, y: 20, width: 300, height: 320,
    fills: [{ type: 'IMAGE', imageHash: 'preview-hash', scaleMode: 'FILL' }],
    _sharedPluginData: shared
  }, writes);
  const noiseSibling = makeNode({
    id: '188:207', name: '噪点装饰', x: 0, y: 0, width: 50, height: 50,
    effects: [{ type: 'NOISE', visible: true }], fills: [solid(1, 0, 0)]
  }, writes);
  stubExport(noiseSibling, exports);
  const panel = makeNode({
    id: '157:7638', type: 'FRAME', name: '英雄展示', x: 0, y: 0, width: 508, height: 590,
    fills: [solid(0.1, 0.1, 0.1)], children: [modelNode, noiseSibling]
  }, writes);
  modelNode.parent = panel;
  noiseSibling.parent = panel;
  const frame = makeNode({
    id: '157:7632', type: 'FRAME', name: '召唤秘阵', x: 0, y: 0, width: 1280, height: 720,
    fills: [solid(0, 0, 0)], children: [panel]
  }, writes);
  panel.parent = frame;

  const env = setup({
    frame,
    selection: [frame],
    images: { 'preview-hash': { bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), width: 300, height: 320 } }
  });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);

  const root = JSON.parse(JSON.stringify(snapshot)).root;
  const heroPanel = root.children[0];
  assert.equal(heroPanel.isFlat, undefined, '含模型的祖先不能被自动整块吞掉');
  const exportedModel = heroPanel.children[0];
  assert.equal(exportedModel.id, '188:206');
  assert.equal(exportedModel.imageHash, 'preview-hash', '预览图仍保留用于降级');
  assert.deepEqual(exportedModel.model, { file: 'cube.glb' });

  const modelMessages = JSON.parse(JSON.stringify(env.messages.filter(m => m.type === 'model')));
  assert.equal(modelMessages.length, 1);
  assert.equal(modelMessages[0].model.nodeId, '188:206');
  assert.equal(modelMessages[0].model.chunkCount, packed.chunks.length);
  assert.deepEqual(modelMessages[0].model.chunks, packed.chunks);
  assert.equal(modelMessages[0].model.settings.file, 'cube.glb');

  // 严格只读：不能有任何写操作或 setSharedPluginData。
  assert.deepEqual(writes, []);
});

test('主线程读取损坏的 ligma/3d 或缺失分块计数：记录失败但不阻断其它图层', async () => {
  const writes = [];
  const badJsonNode = makeNode({
    id: '2:1', name: '损坏设置模型', x: 0, y: 0, width: 100, height: 100,
    fills: [{ type: 'IMAGE', imageHash: 'p1', scaleMode: 'FILL' }],
    _sharedPluginData: { ligma: { '3d': '{not-json' } }
  }, writes);
  const missingCountNode = makeNode({
    id: '2:2', name: '缺分块模型', x: 120, y: 0, width: 100, height: 100,
    fills: [{ type: 'IMAGE', imageHash: 'p2', scaleMode: 'FILL' }],
    _sharedPluginData: { ligma: { '3d': JSON.stringify({ model: 'm2', file: 'm2.glb' }) } }
  }, writes);
  const normalNode = makeNode({
    id: '2:3', name: '正常卡片', x: 240, y: 0, width: 100, height: 100,
    fills: [solid(0.2, 0.4, 0.8)]
  }, writes);
  const frame = makeNode({
    id: '2:0', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0, 0, 0)], children: [badJsonNode, missingCountNode, normalNode]
  }, writes);

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  assert.equal(snapshot.root.children.length, 3, '所有图层照常导出');
  assert.equal(snapshot.root.children[2].name, '正常卡片');

  const failureMsg = env.messages.find(m => m.type === 'model-failures');
  assert.ok(failureMsg, '应上报模型读取失败');
  assert.equal(failureMsg.failures.length, 2);
  assert.equal(failureMsg.failures[0].nodeId, '2:1');
  assert.equal(failureMsg.failures[0].category, 'parse');
  assert.equal(failureMsg.failures[1].nodeId, '2:2');
  assert.equal(failureMsg.failures[1].category, 'missing');
  assert.deepEqual(writes, []);
});

test('#103 图层混合模式原样拍进快照，不触发整块贴图；普通模式不写 blendMode', async () => {
  const writes = [];
  const chestBody = makeNode({
    id: '2:1', name: '箱体', blendMode: 'PASS_THROUGH', fills: [solid(0.4, 0.3, 0.2)]
  }, writes);
  const glow = makeNode({
    id: '2:2', name: '特效1', blendMode: 'COLOR_DODGE', fills: [solid(0.9, 0.7, 0.3)]
  }, writes);
  const screenLayer = makeNode({
    id: '2:3', name: '特效', blendMode: 'SCREEN', fills: [solid(0.5, 0.5, 0.5)]
  }, writes);
  const linearLayer = makeNode({
    id: '2:4', name: '线性光效', blendMode: 'LINEAR_DODGE', fills: [solid(0.3, 0.3, 0.3)]
  }, writes);
  const unsupported = makeNode({
    id: '2:5', name: '正片叠底', blendMode: 'MULTIPLY', fills: [solid(0.2, 0.2, 0.2)]
  }, writes);
  const chest = makeNode({
    id: '2:0', type: 'FRAME', name: '可领取宝箱', x: 0, y: 0, width: 200, height: 200,
    fills: [solid(0.1, 0.1, 0.1)],
    children: [chestBody, glow, screenLayer, linearLayer, unsupported]
  }, writes);
  for (const child of chest.children) child.parent = chest;

  const env = setup({ frame: chest, selection: [chest] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.isFlat, undefined);
  assert.deepEqual(assetItems(env).filter(item => item.flat), []);
  assert.equal(root.children[0].blendMode, undefined, 'PASS_THROUGH 不写 blendMode');
  assert.equal(root.children[1].blendMode, 'COLOR_DODGE');
  assert.equal(root.children[2].blendMode, 'SCREEN');
  assert.equal(root.children[3].blendMode, 'LINEAR_DODGE');
  assert.equal(root.children[4].blendMode, 'MULTIPLY');
});

test('#103 可见效果带非普通混合模式（如 DROP_SHADOW LINEAR_DODGE）时按层记录 compatIssues', async () => {
  const writes = [];
  const coin = makeNode({
    id: '3:1', name: '床币',
    fills: [solid(0.6, 0.6, 0.6)],
    effects: [
      {
        type: 'DROP_SHADOW',
        visible: true,
        blendMode: 'LINEAR_DODGE',
        color: { r: 0.7, g: 0.6, b: 0.5, a: 1 },
        offset: { x: 0, y: 0 },
        radius: 12,
        spread: 2
      },
      {
        type: 'DROP_SHADOW',
        visible: false,
        blendMode: 'MULTIPLY',
        color: { r: 0, g: 0, b: 0, a: 1 },
        offset: { x: 0, y: 2 },
        radius: 4,
        spread: 0
      }
    ]
  }, writes);
  const frame = makeNode({
    id: '3:0', type: 'FRAME', name: '主界面', x: 0, y: 0, width: 400, height: 300,
    fills: [solid(0, 0, 0)], children: [coin]
  }, writes);
  coin.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const node = JSON.parse(JSON.stringify(snapshot)).root.children[0];

  assert.equal(node.isFlat, undefined);
  assert.deepEqual(node.compatIssues, [{
    reason: '效果「DROP_SHADOW」的混合模式「LINEAR_DODGE」无法用 CSS 单独还原，已按普通混合渲染',
    feature: 'blend'
  }]);
});

test('#103 宝箱内含布尔图标与 COLOR_DODGE 光效时，宝箱与光效不被布尔触发吞掉', async () => {
  const writes = [];
  const exports = [];
  const boolIcon = makeNode({ id: '4:2', type: 'BOOLEAN_OPERATION', name: '宝箱券图标' }, writes);
  stubExport(boolIcon, exports);
  const chestBody = makeNode({ id: '4:3', name: '箱体', fills: [solid(0.5, 0.4, 0.2)] }, writes);
  const glow = makeNode({ id: '4:4', name: '特效1', blendMode: 'COLOR_DODGE', fills: [solid(0.9, 0.7, 0.3)] }, writes);
  const chest = makeNode({
    id: '4:1', type: 'FRAME', name: '可领取宝箱', x: 0, y: 0, width: 300, height: 300,
    fills: [solid(0.1, 0.1, 0.1)], children: [boolIcon, chestBody, glow]
  }, writes);
  for (const child of chest.children) child.parent = chest;

  const env = setup({ frame: chest, selection: [chest] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.isFlat, undefined, '包含受保护光效的宝箱不整块贴图');
  assert.equal(root.children[0].isFlat, true, '只贴布尔图标本身');
  assert.equal(root.children[1].isFlat, undefined);
  assert.equal(root.children[2].blendMode, 'COLOR_DODGE');
  assert.deepEqual(exports.map(entry => entry.id), ['4:2']);
});

function closeTo(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${message || '数值'}：期望 ${expected}，实际 ${actual}`);
}

test('矢量 Alpha 蒙版进入快照：GROUP 子层坐标归一，蒙版形状保留 windingRule/data', async () => {
  const writes = [];
  const maskPathData = 'M 560 0 L 49 0 L 43.5 6.5 L 0 39.5 L 0 439.5 L 7.5 448 L 516 448 Z';
  const mask = makeNode({
    type: 'VECTOR', id: '218:11990', name: 'Vector 2',
    x: 12.5, y: 9.5, width: 565.5, height: 448,
    fills: [solid(1, 1, 1)], strokes: [solid(0, 0, 0)],
    isMask: true, maskType: 'ALPHA',
    vectorPaths: [{ windingRule: 'NONE', data: maskPathData }],
    relativeTransform: [[1, 0, 12.5], [0, 1, 9.5]]
  }, writes);
  const doorLeaf = makeNode({
    id: '218:12636', name: '门左', x: 20, y: 20, width: 260, height: 430,
    fills: [solid(0, 0.5, 1)]
  }, writes);
  const doorFrame = makeNode({
    type: 'FRAME', id: '218:12009', name: '开启动画素材',
    x: 1.6981201171875, y: -3.5196533203125, width: 584.7999877929688, height: 471.03948974609375,
    fills: [],
    relativeTransform: [[1, 0, 1.6981201171875], [0, 1, -3.5196533203125]]
  }, writes, [doorLeaf]);
  doorLeaf.parent = doorFrame;
  const group = makeNode({
    type: 'GROUP', id: '218:12010', name: '开奖动画',
    x: 12.5, y: 9.5, width: 565.5, height: 448,
    relativeTransform: [[1, 0, 12.5], [0, 1, 9.5]]
  }, writes, [mask, doorFrame]);
  mask.parent = group;
  doorFrame.parent = group;
  const inner = makeNode({ id: '1:20', name: '普通子层', x: 20, y: 30, width: 40, height: 20 }, writes);
  const plainFrame = makeNode({
    type: 'FRAME', id: '1:19', name: '普通 Frame', x: 700, y: 300, width: 200, height: 100,
    fills: []
  }, writes, [inner]);
  inner.parent = plainFrame;
  const frame = makeNode({
    type: 'FRAME', id: '157:7632', name: '召唤秘阵／开池前', x: 0, y: 0, width: 1280, height: 720,
    fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [plainFrame, group]);
  plainFrame.parent = frame;
  group.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  // 跨线程前必须能 JSON 往返：形状只含纯对象，不含任何 Figma 节点引用。
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  const plain = root.children[0];
  assert.equal(plain.x, 700);
  assert.equal(plain.children[0].x, 20, '普通 Frame 的子层坐标仍相对父 Frame，不能跟着 GROUP 规则改');
  assert.equal(plain.children[0].y, 30);

  const doorGroup = root.children[1];
  assert.equal(doorGroup.kind, 'GROUP');
  assert.equal(doorGroup.x, 12.5);
  assert.equal(doorGroup.y, 9.5);
  assert.deepEqual(doorGroup.children.map(child => child.id), ['218:11990', '218:12009']);

  // GROUP 的直接子层 x/y 与 relativeTransform 平移都是 group 的父坐标系；
  // 快照统一减掉 group.x/y，生成器才能按 DOM 嵌套直接放。
  const maskSnap = doorGroup.children[0];
  closeTo(maskSnap.x, 0, '蒙版 x 归一');
  closeTo(maskSnap.y, 0, '蒙版 y 归一');
  assert.equal(maskSnap.transform, undefined, '归一后恒等位移不再写矩阵');
  assert.equal(maskSnap.isMask, true);
  assert.equal(maskSnap.maskType, 'ALPHA');
  assert.deepEqual(maskSnap.maskShape, {
    kind: 'paths',
    paths: [{ windingRule: 'NONE', data: maskPathData }]
  });

  const frameSnap = doorGroup.children[1];
  closeTo(frameSnap.x, 1.6981201171875 - 12.5, '开启动画素材 x 归一');
  closeTo(frameSnap.y, -3.5196533203125 - 9.5, '开启动画素材 y 归一');
  assert.equal(frameSnap.transform, undefined);
  // FRAME 内部仍是普通父 Frame 坐标，不受 GROUP 归一影响。
  assert.equal(frameSnap.children[0].x, 20);
  assert.equal(frameSnap.children[0].y, 20);
  assert.equal(frameSnap.children[0].name, '门左');
  assert.deepEqual(env.writes, []);
});

test('GROUP 里的旋转子层与整块贴图子层同样归一坐标和相对矩阵', async () => {
  const writes = [];
  const exports = [];
  const rotated = makeNode({
    id: '1:20', name: '旋转门扇', x: 30, y: 40, width: 100, height: 50, rotation: 30,
    relativeTransform: [[0.8660254, -0.5, 30], [0.5, 0.8660254, 40]],
    fills: [solid(1, 0, 0)]
  }, writes);
  const flat = makeNode({
    id: '1:21', name: '卡片 #flat', x: 20, y: 30, width: 100, height: 50,
    relativeTransform: [[1, 0, 20], [0, 1, 30]]
  }, writes);
  stubExport(flat, exports);
  const rotatedFlat = makeNode({
    id: '1:22', name: '旋转卡片 #flat', x: 40, y: 50, width: 80, height: 60, rotation: 90,
    relativeTransform: [[0, -1, 40], [1, 0, 50]]
  }, writes);
  stubExport(rotatedFlat, exports);
  const group = makeNode({
    type: 'GROUP', id: '1:10', name: '组', x: 12.5, y: 9.5, width: 300, height: 200,
    relativeTransform: [[1, 0, 12.5], [0, 1, 9.5]]
  }, writes, [rotated, flat, rotatedFlat]);
  for (const child of group.children) child.parent = group;
  const frame = makeNode({
    type: 'FRAME', id: '1:1', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [group]);
  group.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const groupSnap = JSON.parse(JSON.stringify(snapshot)).root.children[0];

  const rotatedSnap = groupSnap.children[0];
  assert.equal(rotatedSnap.isFlat, undefined);
  closeTo(rotatedSnap.x, 17.5, '旋转子层 x');
  closeTo(rotatedSnap.y, 30.5, '旋转子层 y');
  assert.equal(rotatedSnap.rotation, 30);
  const matrix = rotatedSnap.transform;
  assert.ok(matrix, '旋转子层应有相对矩阵');
  closeTo(matrix[0], 0.8660254, 'a');
  closeTo(matrix[1], 0.5, 'b');
  closeTo(matrix[2], -0.5, 'c');
  closeTo(matrix[3], 0.8660254, 'd');
  closeTo(matrix[4], 17.5, '矩阵 tx 归一');
  closeTo(matrix[5], 30.5, '矩阵 ty 归一');

  const flatSnap = groupSnap.children[1];
  assert.equal(flatSnap.kind, 'FLAT');
  assert.equal(flatSnap.isFlat, true);
  closeTo(flatSnap.x, 7.5, '整块贴图子层 x');
  closeTo(flatSnap.y, 20.5, '整块贴图子层 y');
  assert.equal(flatSnap.transform, undefined, '恒等位移的 flat 子层不写矩阵');

  const rotatedFlatSnap = groupSnap.children[2];
  assert.equal(rotatedFlatSnap.kind, 'FLAT');
  closeTo(rotatedFlatSnap.x, 27.5, '旋转 flat 子层 x');
  closeTo(rotatedFlatSnap.y, 40.5, '旋转 flat 子层 y');
  assert.ok(rotatedFlatSnap.transform, '旋转 flat 子层应带矩阵');
  closeTo(rotatedFlatSnap.transform[4], 27.5, 'flat 矩阵 tx 归一');
  closeTo(rotatedFlatSnap.transform[5], 40.5, 'flat 矩阵 ty 归一');
  assert.deepEqual(writes, []);
});

test('支持的矢量 Alpha 蒙版保留 DOM，含蒙版的祖先不会被其它自动贴图条件吞掉', async () => {
  const writes = [];
  const exports = [];
  const maskPathData = 'M 0 0 L 100 0 L 100 100 L 0 100 Z';
  const mask = makeNode({
    type: 'VECTOR', id: '218:11990', name: 'Vector 2',
    x: 12.5, y: 9.5, width: 100, height: 100,
    fills: [solid(1, 1, 1)], isMask: true, maskType: 'ALPHA',
    vectorPaths: [{ windingRule: 'NONZERO', data: maskPathData }]
  }, writes);
  const door = makeNode({
    type: 'FRAME', id: '218:12009', name: '开启动画素材',
    x: 12.5, y: 9.5, width: 120, height: 120, fills: [], children: [
      makeNode({ id: '218:12636', name: '门左', x: 0, y: 0, width: 40, height: 80, fills: [solid(0, 0.5, 1)] }, writes)
    ]
  }, writes);
  const group = makeNode({
    type: 'GROUP', id: '218:12010', name: '开奖动画',
    x: 12.5, y: 9.5, width: 100, height: 100
  }, writes, [mask, door]);
  mask.parent = group;
  door.parent = group;
  // 另一个不可用 CSS 还原的自动贴图触发条件（噪点），它原本会把不透明父 Frame 整块贴图。
  const noise = makeNode({
    id: '9:1', name: '噪点装饰', x: 200, y: 20, width: 80, height: 80,
    effects: [{ type: 'NOISE', visible: true }]
  }, writes);
  stubExport(noise, exports);
  const frame = makeNode({
    type: 'FRAME', id: '1:1', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [group, noise]);
  group.parent = frame;
  noise.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.isFlat, undefined, '不透明父 Frame 不能因为噪点兄弟把支持蒙版的门组一起吞掉');
  const groupSnap = root.children.find(child => child.id === '218:12010');
  assert.ok(groupSnap, '门组保持 DOM');
  assert.equal(groupSnap.isFlat, undefined);
  const maskSnap = groupSnap.children[0];
  assert.equal(maskSnap.isMask, true);
  assert.equal(maskSnap.maskShape.kind, 'paths');
  assert.equal(groupSnap.children[1].id, '218:12009');
  assert.equal(groupSnap.children[1].children[0].id, '218:12636');

  const flatNoise = root.children.find(child => child.id === '9:1');
  assert.equal(flatNoise.kind, 'FLAT');
  assert.equal(flatNoise.isFlat, true);
  assert.match(flatNoise.flatReason, /噪点/);
  assert.deepEqual(exports.map(entry => entry.id), ['9:1']);
  assert.deepEqual(env.writes, []);
});

test('不支持的蒙版或读不到轮廓的可见蒙版：按层挂在 snapshot.compatIssues，隐藏祖先与 #flat 子树不泄漏', async () => {
  const { generateExport } = require('../dist/generator.cjs');
  const writes = [];
  const exports = [];
  const vectorChild = makeNode({
    type: 'VECTOR', id: '216:11988', name: 'Rectangle 6 (angle)',
    x: 0, y: 0, width: 100, height: 80, fills: [solid(1, 1, 1)]
  }, writes);
  const boolMask = makeNode({
    type: 'BOOLEAN_OPERATION', id: '216:11987', name: '范围 #dom',
    x: 20, y: 20, width: 100, height: 80, fills: [solid(1, 1, 1)],
    booleanOperation: 'SUBTRACT', isMask: true, maskType: 'ALPHA', children: [vectorChild]
  }, writes, [vectorChild]);
  vectorChild.parent = boolMask;
  const luminanceMask = makeNode({
    type: 'VECTOR', id: '30:2', name: '亮度蒙版 #dom',
    x: 200, y: 20, width: 60, height: 60, fills: [solid(1, 1, 1)],
    isMask: true, maskType: 'LUMINANCE',
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 60 0 L 60 60 L 0 60 Z' }]
  }, writes);
  const hiddenMask = makeNode({
    type: 'BOOLEAN_OPERATION', id: '30:3', name: '隐藏蒙版 #dom',
    x: 300, y: 20, width: 60, height: 60, visible: false,
    fills: [solid(1, 1, 1)], booleanOperation: 'UNION',
    isMask: true, maskType: 'ALPHA'
  }, writes);
  const hiddenAncestorMask = makeNode({
    type: 'VECTOR', id: '30:5', name: '隐藏祖先里的亮度蒙版',
    x: 0, y: 0, width: 40, height: 40, visible: true,
    fills: [solid(1, 1, 1)], isMask: true, maskType: 'LUMINANCE',
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 40 0 L 40 40 L 0 40 Z' }]
  }, writes);
  const hiddenGroup = makeNode({
    type: 'GROUP', id: '30:6', name: '隐藏容器',
    x: 0, y: 200, width: 80, height: 80, visible: false
  }, writes, [hiddenAncestorMask]);
  hiddenAncestorMask.parent = hiddenGroup;
  const flatSubtreeMask = makeNode({
    type: 'VECTOR', id: '30:7', name: '整块子树里的亮度蒙版',
    x: 0, y: 0, width: 40, height: 40, visible: true,
    fills: [solid(1, 1, 1)], isMask: true, maskType: 'LUMINANCE',
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 40 0 L 40 40 L 0 40 Z' }]
  }, writes);
  const flatGroup = makeNode({
    type: 'FRAME', id: '30:8', name: '整块容器 #flat',
    x: 100, y: 200, width: 80, height: 80, fills: [solid(0.2, 0.2, 0.2)]
  }, writes, [flatSubtreeMask]);
  flatSubtreeMask.parent = flatGroup;
  stubExport(flatGroup, exports);
  const target = makeNode({ id: '30:4', name: '蒙版后的内容', x: 20, y: 120, width: 100, height: 80, fills: [solid(0, 1, 0)] }, writes);
  const frame = makeNode({
    type: 'FRAME', id: '1:1', name: '主界面', x: 0, y: 0, width: 800, height: 600,
    fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [boolMask, luminanceMask, target, hiddenMask, hiddenGroup, flatGroup]);
  for (const child of frame.children) child.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  assert.ok(snapshot, '兼容缺项不能阻断快照');
  assert.equal(snapshot.compatIssues, undefined, '不再在顶层 snapshot.compatIssues 泄露绕过可见性的缺项');

  const delivered = JSON.parse(JSON.stringify(snapshot));
  const byId = Object.fromEntries(delivered.root.children.map(child => [child.id, child]));
  assert.match(byId['216:11987'].compatIssues[0].reason, /布尔组合蒙版/);
  assert.match(byId['30:2'].compatIssues[0].reason, /LUMINANCE/);
  assert.equal(byId['30:4'].compatIssues, undefined);
  assert.equal(byId['30:8'].isFlat, true);
  assert.equal(byId['30:8'].compatIssues, undefined, '#flat 子树收成位图后不带内部蒙版缺项');

  const { report } = generateExport({ root: delivered.root, meta: delivered.meta });
  assert.equal(report.complete, false);
  assert.deepEqual(report.compatIssues.map(issue => issue.id), ['216:11987', '30:2'], '仅有效可见且未整块的不支持蒙版进入 issues');
  assert.deepEqual(env.writes, []);
});

test('隐藏祖先或 #flat 子树里的不支持蒙版不影响导出完整性', async () => {
  const { generateExport } = require('../dist/generator.cjs');
  const writes = [];
  const exports = [];
  const hiddenMask = makeNode({
    type: 'VECTOR', id: '31:1', name: '隐藏组里的亮度蒙版',
    x: 0, y: 0, width: 40, height: 40, visible: true,
    fills: [solid(1, 1, 1)], isMask: true, maskType: 'LUMINANCE',
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 40 0 L 40 40 L 0 40 Z' }]
  }, writes);
  const hiddenGroup = makeNode({
    type: 'GROUP', id: '31:2', name: '隐藏组',
    x: 0, y: 0, width: 40, height: 40, visible: false
  }, writes, [hiddenMask]);
  hiddenMask.parent = hiddenGroup;
  const flatMask = makeNode({
    type: 'VECTOR', id: '31:3', name: '整块里的亮度蒙版',
    x: 0, y: 0, width: 40, height: 40, visible: true,
    fills: [solid(1, 1, 1)], isMask: true, maskType: 'LUMINANCE',
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 40 0 L 40 40 L 0 40 Z' }]
  }, writes);
  const flatBox = makeNode({
    type: 'FRAME', id: '31:4', name: '整块盒 #flat',
    x: 60, y: 0, width: 40, height: 40, fills: [solid(0.2, 0.2, 0.2)]
  }, writes, [flatMask]);
  flatMask.parent = flatBox;
  stubExport(flatBox, exports);
  const frame = makeNode({
    type: 'FRAME', id: '31:0', name: '主界面', x: 0, y: 0, width: 400, height: 300,
    fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [hiddenGroup, flatBox]);
  hiddenGroup.parent = frame;
  flatBox.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const delivered = JSON.parse(JSON.stringify(snapshot));
  const { report } = generateExport({
    root: delivered.root,
    meta: delivered.meta,
    assets: [{ hash: 'flat:31:4', mime: 'image/png', base64: 'AA==', width: 40, height: 40, sourceWidth: 40, sourceHeight: 40 }]
  });
  assert.equal(report.complete, true);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.compatIssues, []);
});

test('#105 布尔 Alpha 蒙版从子矢量路径提取 maskShape，保留旋转点与 COLOR_DODGE 高光不被整块吞掉', async () => {
  const writes = [];
  const outerPath = 'M 0 0 L 581 0 L 581 465 L 0 465 Z';
  const innerPath = 'M 0 0 L 565.5 0 L 565.5 448 L 0 448 Z';
  const outerVec = makeNode({
    type: 'VECTOR', id: '216:11988', name: 'Rectangle 6 (angle)',
    x: 0, y: 0, width: 581, height: 465,
    vectorPaths: [{ windingRule: 'NONZERO', data: outerPath }],
    relativeTransform: [[1, 0, 0], [0, 1, 0]]
  }, writes);
  const innerVec = makeNode({
    type: 'VECTOR', id: '216:11989', name: 'Vector 1',
    x: 7.5, y: 9.5, width: 565.5, height: 448,
    vectorPaths: [{ windingRule: 'NONZERO', data: innerPath }],
    relativeTransform: [[1, 0, 7.5], [0, 1, 9.5]]
  }, writes);
  const boolMask = makeNode({
    type: 'BOOLEAN_OPERATION', id: '216:11987', name: '范围',
    x: 0, y: 0, width: 581, height: 465,
    fills: [solid(1, 1, 1)],
    booleanOperation: 'SUBTRACT',
    isMask: true, maskType: 'ALPHA'
  }, writes, [outerVec, innerVec]);
  outerVec.parent = boolMask;
  innerVec.parent = boolMask;

  const glow1 = makeNode({
    id: '215:746', name: 'Rectangle 5', x: -250, y: -180, width: 376, height: 376,
    blendMode: 'COLOR_DODGE',
    fills: [{
      type: 'GRADIENT_RADIAL',
      visible: true,
      gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0.9, b: 0.5, a: 1 } },
        { position: 1, color: { r: 1, g: 0.9, b: 0.5, a: 0 } }
      ]
    }]
  }, writes);
  const glow2 = makeNode({
    id: '215:766', name: 'Rectangle 6', x: 280, y: 220, width: 376, height: 376,
    blendMode: 'COLOR_DODGE',
    fills: [{
      type: 'GRADIENT_RADIAL',
      visible: true,
      gradientTransform: [[1, 0, 0], [0, 1, 0]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0.9, b: 0.5, a: 1 } },
        { position: 1, color: { r: 1, g: 0.9, b: 0.5, a: 0 } }
      ]
    }]
  }, writes);
  const pivot = makeNode({
    type: 'FRAME', id: '215:765', name: '旋转点',
    x: 103, y: 45, width: 376, height: 376, fills: []
  }, writes, [glow1, glow2]);
  glow1.parent = pivot;
  glow2.parent = pivot;

  const group = makeNode({
    type: 'GROUP', id: '215:763', name: '自动购买边框特效遮罩',
    x: 0, y: 0, width: 581, height: 465
  }, writes, [boolMask, pivot]);
  boolMask.parent = group;
  pivot.parent = group;

  const frame = makeNode({
    type: 'FRAME', id: '157:7632', name: '召唤秘阵／开池前',
    x: 0, y: 0, width: 1280, height: 720, fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [group]);
  group.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  const delivered = JSON.parse(JSON.stringify(snapshot));
  assert.equal(delivered.compatIssues, undefined);

  const root = delivered.root;
  assert.equal(root.isFlat, undefined);
  const groupSnap = root.children[0];
  assert.equal(groupSnap.id, '215:763');
  assert.equal(groupSnap.isFlat, undefined);

  const maskSnap = groupSnap.children[0];
  assert.equal(maskSnap.id, '216:11987');
  assert.equal(maskSnap.isFlat, undefined, '受支持的布尔蒙版不能被自动贴图');
  assert.equal(maskSnap.compatIssues, undefined, '受支持的布尔 Alpha 蒙版不报兼容缺项');
  assert.equal(maskSnap.isMask, true);
  assert.equal(maskSnap.maskType, 'ALPHA');
  assert.deepEqual(maskSnap.maskShape, {
    kind: 'boolean',
    operation: 'SUBTRACT',
    children: [
      { x: 0, y: 0, w: 581, h: 465, shape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: outerPath }] } },
      { x: 7.5, y: 9.5, w: 565.5, h: 448, shape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: innerPath }] } }
    ]
  });

  const pivotSnap = groupSnap.children[1];
  assert.equal(pivotSnap.id, '215:765');
  assert.equal(pivotSnap.children[0].blendMode, 'COLOR_DODGE');
  assert.equal(pivotSnap.children[1].blendMode, 'COLOR_DODGE');
  assert.equal(pivotSnap.children[0].fill.type, 'GRADIENT_RADIAL');
  assert.equal(pivotSnap.children[0].fill.stops[1].color.a, 0);
  assert.deepEqual(env.writes, []);
});

test('#105 含非矢量子层的布尔蒙版报 compatIssues，且不吞掉同组受保护的 COLOR_DODGE 子树', async () => {
  const writes = [];
  const exports = [];
  const textChild = makeNode({
    type: 'TEXT', id: '40:2', name: '文字子层', x: 0, y: 0, width: 100, height: 40,
    characters: 'HI', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 16
  }, writes);
  const badBoolMask = makeNode({
    type: 'BOOLEAN_OPERATION', id: '40:1', name: '含文本的布尔蒙版',
    x: 0, y: 0, width: 200, height: 100,
    fills: [solid(1, 1, 1)],
    booleanOperation: 'SUBTRACT',
    isMask: true, maskType: 'ALPHA'
  }, writes, [textChild]);
  textChild.parent = badBoolMask;
  stubExport(badBoolMask, exports);

  const glow = makeNode({
    id: '40:3', name: '光效', x: 10, y: 10, width: 80, height: 80,
    blendMode: 'COLOR_DODGE', fills: [solid(1, 0.8, 0.4)]
  }, writes);
  const group = makeNode({
    type: 'GROUP', id: '40:0', name: '边框组', x: 0, y: 0, width: 200, height: 100
  }, writes, [badBoolMask, glow]);
  badBoolMask.parent = group;
  glow.parent = group;

  const frame = makeNode({
    type: 'FRAME', id: '1:1', name: '主界面', x: 0, y: 0, width: 400, height: 300,
    fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [group]);
  group.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.isFlat, undefined, '根帧不能被不支持的布尔蒙版吞掉');
  assert.equal(root.children[0].isFlat, undefined, '含 COLOR_DODGE 光效的组不能被吞掉');
  assert.equal(root.children[0].children[0].isFlat, true, '未标 #dom 时不支持的布尔蒙版自身降级整块贴图');
  assert.equal(root.children[0].children[1].blendMode, 'COLOR_DODGE', '受保护的光效保持 DOM');
  assert.deepEqual(env.writes, []);

  // 标 #dom 强制保留 DOM 时，节点自身带 compatIssues 供生成器上报。
  badBoolMask.name = '含文本的布尔蒙版 #dom';
  const envDom = setup({ frame, selection: [frame] });
  const { snapshot: domSnapshot } = await exportOnce(envDom);
  const domRoot = JSON.parse(JSON.stringify(domSnapshot)).root;
  const domMask = domRoot.children[0].children[0];
  assert.equal(domMask.isFlat, undefined);
  assert.ok(domMask.compatIssues.some(i => /布尔组合蒙版/.test(i.reason)));
});

test('主线程拍入节点级 opacity（<1），并区分容器 NORMAL 与 PASS_THROUGH', async () => {
  const writes = [];
  const childA = makeNode({ id: '50:2', name: '半透明子层', opacity: 0.4, blendMode: 'NORMAL', fills: [solid(1, 0, 0)] }, writes);
  const childB = makeNode({ id: '50:3', name: '全不透明子层', opacity: 1, blendMode: 'PASS_THROUGH', fills: [solid(0, 1, 0)] }, writes);
  const isolatedBox = makeNode({
    type: 'FRAME', id: '50:1', name: '隔离容器', blendMode: 'NORMAL', opacity: 0.8, fills: []
  }, writes, [childA]);
  childA.parent = isolatedBox;
  const passBox = makeNode({
    type: 'GROUP', id: '50:4', name: '穿透组', blendMode: 'PASS_THROUGH'
  }, writes, [childB]);
  childB.parent = passBox;
  const frame = makeNode({
    type: 'FRAME', id: '50:0', name: '主界面', x: 0, y: 0, width: 400, height: 300,
    blendMode: 'PASS_THROUGH', fills: [solid(0.1, 0.1, 0.1)]
  }, writes, [isolatedBox, passBox]);
  isolatedBox.parent = frame;
  passBox.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot } = await exportOnce(env);
  const root = JSON.parse(JSON.stringify(snapshot)).root;

  assert.equal(root.blendMode, undefined, 'PASS_THROUGH 容器不写 blendMode');
  assert.equal(root.opacity, undefined, '未设置或 1 不写 opacity');

  const [snapIso, snapPass] = root.children;
  assert.equal(snapIso.blendMode, 'NORMAL', '带子层的 NORMAL 容器保留 NORMAL 以区分 PASS_THROUGH');
  assert.equal(snapIso.opacity, 0.8);
  assert.equal(snapIso.children[0].opacity, 0.4);
  assert.equal(snapIso.children[0].blendMode, undefined, '叶子节点 NORMAL 不需要写 blendMode');

  assert.equal(snapPass.blendMode, undefined, 'PASS_THROUGH 组不写 blendMode');
  assert.equal(snapPass.children[0].opacity, undefined, 'opacity=1 不写');
  assert.deepEqual(env.writes, []);
});

test('#105 同屏联合回归：宝箱光效 + 开奖门蒙版 + 自动购买边框布尔蒙版同在选区帧内，不被普通布尔图标吞掉', async () => {
  const writes = [];
  const exports = [];

  // 1. 宝箱光效
  const chestGlow = makeNode({
    id: 'I157:7705;200:4162;192:5417', name: '特效1', blendMode: 'COLOR_DODGE', fills: [solid(0.8, 0.7, 0.3)]
  }, writes);
  const chest = makeNode({
    type: 'FRAME', id: '157:7705', name: '可领取宝箱', x: 40, y: 40, width: 180, height: 150, fills: [solid(0.2, 0.2, 0.2)]
  }, writes, [chestGlow]);
  chestGlow.parent = chest;

  // 2. 开奖门矢量 Alpha 蒙版
  const doorMask = makeNode({
    type: 'VECTOR', id: '218:11990', name: 'Vector 2', x: 12.5, y: 9.5, width: 565.5, height: 448,
    isMask: true, maskType: 'ALPHA', vectorPaths: [{ windingRule: 'NONE', data: 'M 0 0 L 565.5 0 L 565.5 448 L 0 448 Z' }]
  }, writes);
  const doorLeft = makeNode({ id: '218:12636', name: '门左', x: 0, y: 0, width: 280, height: 448, fills: [solid(0, 0.5, 1)] }, writes);
  const doorGroup = makeNode({
    type: 'GROUP', id: '218:12010', name: '开奖动画', x: 12.5, y: 9.5, width: 565.5, height: 448
  }, writes, [doorMask, doorLeft]);
  doorMask.parent = doorGroup;
  doorLeft.parent = doorGroup;

  // 3. 自动购买边框布尔 SUBTRACT Alpha 蒙版 + 旋转点 COLOR_DODGE
  const outerVec = makeNode({
    type: 'VECTOR', id: '216:11988', name: 'Rectangle 6 (angle)', x: 0, y: 0, width: 581, height: 465,
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 581 0 L 581 465 L 0 465 Z' }]
  }, writes);
  const innerVec = makeNode({
    type: 'VECTOR', id: '216:11989', name: 'Vector 1', x: 7.5, y: 9.5, width: 565.5, height: 448,
    vectorPaths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 565.5 0 L 565.5 448 L 0 448 Z' }]
  }, writes);
  const borderMask = makeNode({
    type: 'BOOLEAN_OPERATION', id: '216:11987', name: '范围', x: 0, y: 0, width: 581, height: 465,
    booleanOperation: 'SUBTRACT', isMask: true, maskType: 'ALPHA'
  }, writes, [outerVec, innerVec]);
  outerVec.parent = borderMask;
  innerVec.parent = borderMask;
  const borderGlow = makeNode({
    id: '215:746', name: 'Rectangle 5', x: -250, y: -180, width: 376, height: 376, blendMode: 'COLOR_DODGE',
    fills: [solid(1, 0.9, 0.5)]
  }, writes);
  const pivot = makeNode({
    type: 'FRAME', id: '215:765', name: '旋转点', x: 103, y: 45, width: 376, height: 376, fills: []
  }, writes, [borderGlow]);
  borderGlow.parent = pivot;
  const borderGroup = makeNode({
    type: 'GROUP', id: '215:763', name: '自动购买边框特效遮罩', x: 0, y: 0, width: 581, height: 465
  }, writes, [borderMask, pivot]);
  borderMask.parent = borderGroup;
  pivot.parent = borderGroup;

  // 4. 非蒙版普通布尔图标（应单独贴图，不吞掉根帧）+ 不兼容效果混合层
  const plainBoolIcon = makeNode({
    type: 'BOOLEAN_OPERATION', id: '208:340', name: 'Union', x: 600, y: 10, width: 49, height: 28,
    booleanOperation: 'UNION', fills: [solid(1, 1, 1)]
  }, writes);
  stubExport(plainBoolIcon, exports);
  const coin = makeNode({
    id: 'I157:7984;12:244', name: '床币', x: 660, y: 10, width: 36, height: 36, fills: [solid(0.7, 0.6, 0.5)],
    effects: [{ type: 'DROP_SHADOW', visible: true, blendMode: 'LINEAR_DODGE', color: { r: 0.7, g: 0.6, b: 0.5, a: 1 }, offset: { x: 0, y: 0 }, radius: 12, spread: 2 }]
  }, writes);

  const frame = makeNode({
    type: 'FRAME', id: '157:7632', name: '召唤秘阵／开池前', x: 0, y: 0, width: 1280, height: 720,
    fills: [solid(0.1, 0.1, 0.15)]
  }, writes, [chest, doorGroup, borderGroup, plainBoolIcon, coin]);
  for (const child of frame.children) child.parent = frame;

  const env = setup({ frame, selection: [frame] });
  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);

  const delivered = JSON.parse(JSON.stringify(snapshot));
  const root = delivered.root;
  assert.equal(root.isFlat, undefined, '根帧不被普通布尔图标吞掉');
  assert.equal(root.children[0].isFlat, undefined, '宝箱保持 DOM');
  assert.equal(root.children[1].isFlat, undefined, '开奖门组保持 DOM');
  assert.equal(root.children[2].isFlat, undefined, '自动购买边框组保持 DOM');
  assert.equal(root.children[2].children[0].maskShape.kind, 'boolean');
  assert.equal(root.children[3].isFlat, true, '只有非蒙版普通布尔图标被单独整块贴图');
  assert.deepEqual(exports.map(e => e.id), ['208:340']);
  assert.equal(root.children[4].compatIssues.length, 1, '床币的不兼容效果混合按层上报');
  assert.deepEqual(env.writes, []);
});

test('多选多个 Frame 按画布从左到右、从上到下排序，快照发送 roots 与首屏 root', async () => {
  const writes = [];
  const row2Right = makeNode({ type: 'FRAME', id: 'f:4', name: '第二行右', x: 900, y: 700, width: 400, height: 300, fills: [solid(0.4, 0.4, 0.4)] }, writes);
  const row1Right = makeNode({ type: 'FRAME', id: 'f:2', name: '第一行右', x: 900, y: 20, width: 400, height: 300, fills: [solid(0.2, 0.2, 0.2)] }, writes);
  const row2Left = makeNode({ type: 'FRAME', id: 'f:3', name: '第二行左', x: 100, y: 680, width: 400, height: 300, fills: [solid(0.3, 0.3, 0.3)] }, writes);
  const row1Left = makeNode({ type: 'FRAME', id: 'f:1', name: '第一行左', x: 100, y: 0, width: 400, height: 300, fills: [solid(0.1, 0.1, 0.1)] }, writes);

  const env = setup({ frame: row2Right, selection: [row2Right, row1Right, row2Left, row1Left] });
  const selection = await ready(env);
  assert.equal(selection.state, 'ready');
  assert.deepEqual(Array.from(selection.frames, f => f.name), ['第一行左', '第一行右', '第二行左', '第二行右']);
  assert.equal(selection.frame.name, '第一行左');

  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  const delivered = JSON.parse(JSON.stringify(snapshot));
  assert.equal(delivered.roots.length, 4);
  assert.deepEqual(delivered.roots.map(r => r.name), ['第一行左', '第一行右', '第二行左', '第二行右']);
  assert.equal(delivered.root.id, delivered.roots[0].id);
  assert.deepEqual(env.writes, []);
});

test('多屏导出跨屏按 hash 去重图片素材，不重复发送字节', async () => {
  const writes = [];
  const pic1Shared = makeNode({
    id: 's1:1', name: '首屏共享图', x: 0, y: 0, width: 100, height: 100,
    fills: [{ type: 'IMAGE', imageHash: 'hash-shared', scaleMode: 'FILL' }]
  }, writes);
  const pic1Only = makeNode({
    id: 's1:2', name: '首屏独有图', x: 100, y: 0, width: 100, height: 100,
    fills: [{ type: 'IMAGE', imageHash: 'hash-s1', scaleMode: 'FILL' }]
  }, writes);
  const frame1 = makeNode({
    type: 'FRAME', id: 's1:0', name: '首屏', x: 0, y: 0, width: 400, height: 300, fills: []
  }, writes, [pic1Shared, pic1Only]);
  pic1Shared.parent = frame1;
  pic1Only.parent = frame1;

  const pic2Shared = makeNode({
    id: 's2:1', name: '次屏共享图', x: 0, y: 0, width: 100, height: 100,
    fills: [{ type: 'IMAGE', imageHash: 'hash-shared', scaleMode: 'FILL' }]
  }, writes);
  const pic2Only = makeNode({
    id: 's2:2', name: '次屏独有图', x: 100, y: 0, width: 100, height: 100,
    fills: [{ type: 'IMAGE', imageHash: 'hash-s2', scaleMode: 'FILL' }]
  }, writes);
  const frame2 = makeNode({
    type: 'FRAME', id: 's2:0', name: '次屏', x: 500, y: 0, width: 400, height: 300, fills: []
  }, writes, [pic2Shared, pic2Only]);
  pic2Shared.parent = frame2;
  pic2Only.parent = frame2;

  const env = setup({
    frame: frame1,
    selection: [frame1, frame2],
    images: {
      'hash-shared': { bytes: Uint8Array.from([1, 2, 3]), width: 64, height: 64 },
      'hash-s1': { bytes: Uint8Array.from([4, 5]), width: 32, height: 32 },
      'hash-s2': { bytes: Uint8Array.from([6, 7]), width: 32, height: 32 }
    }
  });

  const { snapshot, failed } = await exportOnce(env);
  assert.equal(failed, undefined);
  assert.equal(snapshot.roots.length, 2);
  const items = assetItems(env);
  assert.deepEqual(items.map(i => i.hash), ['hash-shared', 'hash-s1', 'hash-s2'], '跨屏共享图片只发一次');
  assert.deepEqual(Array.from(latest(env, 'assets-done').missing), []);
  assert.deepEqual(env.writes, []);
});

test('宿主不派发 selectionchange（如 Pigma 控制台 API）时，轮询兜底能感知选区与切页变化且不重复推送', async () => {
  const writes = [];
  const f1 = makeNode({ type: 'FRAME', id: '212:1407', name: '屏一', x: 0, y: 0, width: 1280, height: 720, fills: [] }, writes);
  const f2 = makeNode({ type: 'FRAME', id: '216:11293', name: '屏二', x: 1400, y: 0, width: 1280, height: 720, fills: [] }, writes);
  const f3 = makeNode({ type: 'FRAME', id: '218:12050', name: '屏三', x: 2800, y: 0, width: 1280, height: 720, fills: [] }, writes);

  const env = setup({ selection: [], withIntervals: true });
  const initial = await ready(env);
  assert.equal(initial.state, 'invalid');
  assert.ok(env.intervals.size > 0, '应注册轻量的选区变化兜底轮询');

  const countBefore = env.messages.filter(m => m.type === 'selection').length;
  // 选区未变时，轮询不重复发送消息（避免清空导出结果）。
  env.tickIntervals();
  assert.equal(env.messages.filter(m => m.type === 'selection').length, countBefore);

  // 模拟 Pigma：用户改选 3 个 Frame，但宿主从未派发 selectionchange。
  env.page.selection = [f1, f2, f3];
  env.tickIntervals();
  const afterSelect = env.messages.filter(m => m.type === 'selection');
  assert.equal(afterSelect.length, countBefore + 1);
  assert.equal(afterSelect.at(-1).state, 'ready');
  assert.deepEqual(Array.from(afterSelect.at(-1).frames, f => f.id), ['212:1407', '216:11293', '218:12050']);

  // 选区保持不变时，下一次轮询不再重复推送。
  env.tickIntervals();
  assert.equal(env.messages.filter(m => m.type === 'selection').length, countBefore + 1);

  // 若宿主正常派发 selectionchange 或 currentpagechange，应立刻更新且后续轮询不重复推送。
  env.page.selection = [f2];
  env.events.selectionchange();
  const afterEvent = env.messages.filter(m => m.type === 'selection');
  assert.equal(afterEvent.length, countBefore + 2);
  assert.deepEqual(Array.from(afterEvent.at(-1).frames, f => f.id), ['216:11293']);
  env.tickIntervals();
  assert.equal(env.messages.filter(m => m.type === 'selection').length, countBefore + 2);

  // 切页监听同样生效。
  assert.equal(typeof env.events.currentpagechange, 'function');
  env.figma.currentPage = { type: 'PAGE', id: 'page-2', name: '第二页', selection: [f3], children: [f3], async loadAsync() {} };
  env.events.currentpagechange();
  const afterPage = env.messages.filter(m => m.type === 'selection');
  assert.equal(afterPage.length, countBefore + 3);
  assert.deepEqual(Array.from(afterPage.at(-1).frames, f => f.id), ['218:12050']);

  // 关闭插件时清理轮询定时器。
  if (typeof env.events.close === 'function') {
    env.events.close();
    assert.equal(env.intervals.size, 0);
  }
  assert.deepEqual(env.writes, []);
});
