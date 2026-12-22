const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { builtPath, PANEL_SIZE, QUICK_SIZE } = require('./built-plugin.cjs');

const SOURCE_BYTES = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
const RESULT_BYTES = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);

function imageNode(id, name, x, y, hash, overrides = {}) {
  return makeNode({
    id, name,
    absoluteBoundingBox: { x, y, width: 472, height: 606 },
    absoluteTransform: [[1, 0, x], [0, 1, y]],
    fills: [{ type: 'IMAGE', imageHash: hash, scaleMode: 'FILL' }],
    ...overrides
  });
}

/** 每张图片一个可控的字节来源，尺寸与默认单图不同，方便断言逐项结果。 */
function batchImages() {
  return {
    'image-a': { bytes: SOURCE_BYTES, size: { width: 1280, height: 720 } },
    'image-b': { bytes: SOURCE_BYTES, size: { width: 640, height: 480 } }
  };
}

/** 图标拆分：源图与图层 472 × 606 同尺寸（缩放为 1），位置断言保持像素一一对应。 */
function montageImages() {
  return {
    'image-a': { bytes: SOURCE_BYTES, size: { width: 472, height: 606 } },
    'image-b': { bytes: SOURCE_BYTES, size: { width: 472, height: 606 } }
  };
}

function makePage(id, children = [], options = {}) {
  return {
    type: 'PAGE', id, selection: [], children,
    async loadAsync() { if (options.loadError) throw new Error('页面尚未加载完成'); },
    appendChild(node) { node.parent = this; this.children.push(node); }
  };
}

/** 每个节点都像真实 Figma 节点一样能存私有与共享标记（抠图结果靠它被识别）。 */
function withPluginData(node) {
  node.pluginData = node.pluginData ?? {};
  node.sharedPluginData = node.sharedPluginData ?? {};
  node.setPluginData = function (key, value) { this.pluginData[key] = value; };
  node.getPluginData = function (key) { return this.pluginData[key] ?? ''; };
  node.setSharedPluginData = function (ns, key, value) { this.sharedPluginData[`${ns}:${key}`] = value; };
  node.getSharedPluginData = function (ns, key) { return this.sharedPluginData[`${ns}:${key}`] ?? ''; };
  return node;
}

function makeNode(overrides = {}) {
  return withPluginData({
    type: 'RECTANGLE', id: 'source-0', name: '按钮底图', width: 472, height: 606,
    x: 20, y: 30, removed: false,
    fills: [{ type: 'IMAGE', imageHash: 'image-0', scaleMode: 'FILL' }],
    absoluteBoundingBox: { x: 120, y: 80, width: 472, height: 606 },
    absoluteTransform: [[1, 0, 120], [0, 1, 80]],
    remove() { this.removed = true; },
    ...overrides
  });
}

function setup(options = {}) {
  const events = {};
  const messages = [];
  const notices = [];
  const created = [];
  const rectangles = [];
  const images = [];
  const scrolled = [];
  const storage = new Map();
  const uiSizes = [];
  const uiPositions = [];
  let uiOptions;
  const sources = options.nodes ?? [makeNode(options.source)];
  const source = sources[0];
  const frame = { type: 'FRAME', id: 'frame-0', layoutMode: 'NONE', children: [...sources],
    absoluteBoundingBox: { x: 100, y: 50, width: 800, height: 900 },
    absoluteTransform: [[1, 0, 100], [0, 1, 50]], appendChild(node) { node.parent = this; this.children.push(node); } };
  for (const node of sources) node.parent = frame;
  const page = makePage('page-0', [frame, ...(options.pageChildren ?? [])], { loadError: options.loadError });
  for (const node of options.pageChildren ?? []) node.parent = page;
  frame.parent = page;
  page.selection = options.selection ?? sources;
  const figma = {
    command: options.command ?? '',
    root: { type: 'DOCUMENT' },
    currentPage: page,
    showUI(_html, options) {
      uiOptions = options;
      figma.ui.size = { width: options.width, height: options.height };
    },
    on(name, handler) { events[name] = handler; },
    ui: {
      postMessage(message) { messages.push(message); },
      onmessage: null,
      size: { width: PANEL_SIZE.width, height: PANEL_SIZE.height },
      position: { ...(options.uiPosition ?? { x: 120, y: 80 }) },
      resize(width, height) {
        this.size = { width, height };
        uiSizes.push({ width, height });
      },
      reposition(x, y) {
        this.position = { x, y };
        uiPositions.push({ x, y });
      },
      getPosition() {
        if (options.positionError) throw new Error('没有可用的 UI 窗口');
        return { windowSpace: { ...this.position }, canvasSpace: { ...this.position } };
      }
    },
    notify(text) { notices.push(text); },
    clientStorage: {
      // storageError 让偏好读写失败，验证主线程只回报错误、不阻断后续操作。
      async getAsync(key) {
        if (options.storageError) throw new Error(options.storageError);
        return storage.get(key);
      },
      async setAsync(key, value) {
        if (options.storageError) throw new Error(options.storageError);
        storage.set(key, value);
      },
      async deleteAsync(key) {
        if (options.storageError) throw new Error(options.storageError);
        storage.delete(key);
      }
    },
    viewport: { scrollAndZoomIntoView(nodes) { scrolled.push(...nodes); } },
    async getNodeByIdAsync(id) { return id === source.id && !source.removed ? source : null; },
    getImageByHash(hash) {
      const table = options.imageTable;
      if (table) {
        const entry = table[hash];
        if (!entry || entry.missing) return null;
        return {
          async getBytesAsync() {
            if (entry.readError) throw new Error('读取图片字节失败');
            return entry.bytes;
          },
          async getSizeAsync() {
            if (entry.sizeError) throw new Error('读取图片尺寸失败');
            return entry.size;
          }
        };
      }
      if (hash !== 'image-0') return null;
      return {
        async getBytesAsync() { return options.bytes ?? SOURCE_BYTES; },
        async getSizeAsync() { return options.imageSize ?? { width: 1280, height: 720 }; }
      };
    },
    createRectangle() {
      const rect = withPluginData({
        type: 'RECTANGLE', id: `result-${rectangles.length}`, name: '', removed: false,
        width: 100, height: 100, x: 0, y: 0, fills: [],
        resize(width, height) { this.width = width; this.height = height; },
        remove() { this.removed = true; }
      });
      rectangles.push(rect);
      created.push(rect);
      return rect;
    },
    createImage(bytes) {
      images.push(bytes);
      return { hash: `created-image-${images.length}`, async getBytesAsync() { return bytes; } };
    }
  };
  vm.runInNewContext(fs.readFileSync(builtPath('main'), 'utf8'), {
    figma, __html__: '', console, setTimeout, clearTimeout
  });
  return {
    figma, source, frame, page, messages, notices, created, rectangles, images, scrolled, events, storage,
    uiSizes, uiPositions,
    uiOptions: () => uiOptions
  };
}

async function flush() {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setImmediate(resolve));
}

async function ready(env) {
  await env.figma.ui.onmessage({ type: 'ui-ready' });
  await flush();
  return env.messages.filter(message => message.type === 'selection').at(-1);
}

async function start(env, mode = 'black') {
  const preview = await ready(env);
  await env.figma.ui.onmessage({ type: 'start', sourceId: preview.source.id, mode });
  await flush();
  const process = env.messages.filter(message => message.type === 'process').at(-1);
  return { preview, process };
}

test('an empty selection explains how to select an image and creates nothing', async () => {
  const env = setup({ selection: [] });
  const preview = await ready(env);
  assert.equal(preview.state, 'empty');
  assert.match(preview.message, /选中/);
  assert.match(preview.message, /图片填充/);
  assert.equal(env.created.length, 0);

  // 空选区点操作也不启动任务。
  await env.figma.ui.onmessage({ type: 'start', mode: 'black' });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.messages.filter(message => message.type === 'batch').length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.match(done.message, /选中/);
});

test('a selected group is rejected without searching its children', async () => {
  const group = { type: 'GROUP', id: 'group-0', name: '一组图标', children: [makeNode()], removed: false };
  const env = setup({ selection: [group] });
  const preview = await ready(env);
  assert.equal(preview.state, 'unsupported');
  assert.equal(preview.reason, 'container');
  assert.match(preview.message, /组/);
  assert.match(preview.message, /Frame/);
  assert.equal(env.created.length, 0);
});

test('a layer without exactly one image fill is rejected with a reason', async () => {
  const solid = makeNode({ fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }] });
  const env = setup({ selection: [solid] });
  const preview = await ready(env);
  assert.equal(preview.state, 'unsupported');
  assert.equal(preview.reason, 'not-image');

  const multiple = makeNode({ fills: [
    { type: 'IMAGE', imageHash: 'image-0', visible: true },
    { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, visible: true }
  ] });
  const env2 = setup({ selection: [multiple] });
  const preview2 = await ready(env2);
  assert.equal(preview2.state, 'unsupported');
  assert.equal(preview2.reason, 'multiple-fills');
  assert.match(preview2.message, /多个可见填充/);
});

test('selecting several image layers previews them as one batch', async () => {
  const first = imageNode('source-a', '光效A', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮B', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  const preview = await ready(env);
  assert.equal(preview.state, 'ready');
  assert.deepEqual(Array.from(preview.sources.map(source => source.id)), ['source-a', 'source-b']);
  assert.deepEqual(Array.from(preview.sources.map(source => source.imageWidth)), [1280, 640]);
  assert.equal(preview.skipped.length, 0);
  assert.equal(preview.total, 2);
});

test('a ready selection sends the complete source bytes and the image pixel size', async () => {
  const env = setup();
  const preview = await ready(env);
  assert.equal(preview.state, 'ready');
  assert.equal(preview.source.id, 'source-0');
  assert.equal(preview.source.name, '按钮底图');
  assert.equal(preview.source.layerWidth, 472);
  assert.equal(preview.source.layerHeight, 606);
  assert.equal(preview.source.imageWidth, 1280);
  assert.equal(preview.source.imageHeight, 720);
  assert.deepEqual(Array.from(preview.bytes), Array.from(SOURCE_BYTES));
});

test('black mode creates a page-level result right of the source at source pixel size', async () => {
  const env = setup();
  const { preview, process } = await start(env, 'black');
  assert.ok(process, 'the plugin must hand the source bytes to the UI');
  assert.equal(process.token, 1);
  assert.equal(process.mode, 'black');
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));
  assert.equal(process.source.imageWidth, 1280);

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();

  const result = env.created[0];
  assert.ok(result, 'a result layer must be created');
  assert.equal(result.parent, env.page, 'the result must live on the current page, not in the source container');
  assert.equal(result.width, 1280);
  assert.equal(result.height, 720);
  assert.match(result.name, /按钮底图/);
  assert.match(result.name, /特效抠图/);
  assert.match(result.name, /黑底/);
  assert.equal(result.fills.length, 1);
  assert.equal(result.fills[0].type, 'IMAGE');
  assert.equal(result.fills[0].imageHash, 'created-image-1');
  assert.equal(result.fills[0].scaleMode, 'FILL');
  assert.deepEqual(Array.from(env.images[0]), Array.from(RESULT_BYTES));
  // Page coordinates: source absolute x 120 + width 472 + 40 gap, y 80.
  assert.equal(result.x, 632);
  assert.equal(result.y, 80);
  assert.equal(result.getPluginData('myfigma.matting'), 'result',
    'the result must be marked with private plugin data so retries can find it');
  assert.deepEqual(env.page.selection, [env.source], 'creating a result must not change the page selection');
  assert.equal(env.scrolled.length, 1);
  assert.equal(env.scrolled[0], result);

  // The original layer and its container are untouched.
  assert.equal(env.source.removed, false);
  assert.equal(env.source.parent, env.frame);
  assert.equal(env.source.fills[0].imageHash, 'image-0');
  assert.equal(env.source.x, 20);
  assert.equal(env.frame.children.length, 1);

  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, true);
  assert.equal(done.width, 1280);
  assert.equal(done.height, 720);
  assert.match(done.message, /原图未修改/);
});

test('white mode names the result with the white background', async () => {
  const env = setup();
  const { process } = await start(env, 'white');
  assert.equal(process.mode, 'white');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.match(env.created[0].name, /白底/);
  assert.equal(env.created.length, 1);
});

test('changing the page after the run starts prevents any write', async () => {
  const env = setup();
  const { process } = await start(env, 'black');
  const otherPage = makePage('page-1');
  env.figma.currentPage = otherPage;
  env.events.currentpagechange();
  await flush();

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();

  assert.equal(env.created.length, 0);
  assert.equal(env.images.length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.match(done.message, /页面/);
  assert.equal(env.page.children.length, 1, 'the starting page keeps its original content');
});

test('a result from an earlier run is ignored once a new run starts', async () => {
  const env = setup();
  const first = await start(env, 'black');
  const second = await start(env, 'white');
  assert.notEqual(first.process.token, second.process.token);

  await env.figma.ui.onmessage({
    type: 'result', token: first.process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);

  await env.figma.ui.onmessage({
    type: 'result', token: second.process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.match(env.created[0].name, /白底/);
});

test('a result whose size and offset fall outside the source is rejected', async () => {
  const env = setup();
  const { process } = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 640, height: 360, offsetX: 700, offsetY: 0, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.match(done.message, /偏移/);
});

test('a trimmed result keeps its offset inside the source rectangle', async () => {
  const env = setup();
  const { process } = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 640, height: 360, offsetX: 100, offsetY: 50, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].width, 640);
  assert.equal(env.created[0].height, 360);
  assert.equal(env.created[0].x, 120 + 472 + 40 + 100);
  assert.equal(env.created[0].y, 80 + 50);
});

test('starting a run after the selection changed is rejected without writing', async () => {
  const env = setup();
  const preview = await ready(env);
  env.page.selection = [makeNode({ id: 'source-other', name: '别的图层' })];
  await env.figma.ui.onmessage({ type: 'start', sourceId: preview.source.id, mode: 'black' });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.created.length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.match(done.message, /选择已变化/);
});

test('an unreadable image is reported instead of offering the actions', async () => {
  const env = setup({ bytes: new Uint8Array(0) });
  const preview = await ready(env);
  assert.equal(preview.state, 'unsupported');
  assert.equal(preview.reason, 'unreadable');
  assert.match(preview.message, /无法读取/);
});

// ---- 批量（#51）：多选、跳过、失败隔离、切页保护与重试 ----

function latest(env, type) {
  return env.messages.filter(message => message.type === type).at(-1);
}

async function startBatch(env, mode = 'black') {
  const preview = await ready(env);
  await env.figma.ui.onmessage({
    type: 'start', sourceIds: (preview.sources || []).map(source => source.id), mode
  });
  await flush();
  return { preview, batch: latest(env, 'batch') };
}

async function finishProcess(env, width, height) {
  const process = latest(env, 'process');
  assert.ok(process, 'the batch must hand the next item to the UI');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width, height, bytes: RESULT_BYTES
  });
  await flush();
  return process;
}

test('外描边批量读取首图预览，锁定参数，允许扩边并保留原图', async () => {
  const first = imageNode('source-a', '甲', 120, 80, 'image-a');
  const second = imageNode('source-b', '乙', 700, 300, 'image-b');
  const text = makeNode({ id: 'text', name: '说明', type: 'TEXT' });
  const env = setup({ nodes: [text, first, second], imageTable: batchImages() });
  const selection = await ready(env);
  assert.equal(selection.bytes, undefined);
  await env.figma.ui.onmessage({ type: 'outline-preview', requestId: 8, sourceId: first.id });
  const preview = latest(env, 'outline-preview');
  assert.equal(preview.requestId, 8);
  assert.equal(preview.sourceId, first.id);
  assert.deepEqual(Array.from(preview.bytes), Array.from(SOURCE_BYTES));
  assert.equal(env.created.length, 0);

  const outline = { thickness: 4, color: '#aa1144', opacity: 70 };
  await env.figma.ui.onmessage({ type: 'start', mode: 'outline', sourceIds: [first.id, second.id], outline });
  assert.equal(latest(env, 'batch').skipped.length, 1);
  assert.deepEqual({ ...latest(env, 'process').outline }, outline);
  assert.equal(latest(env, 'process').trim, false);
  await finishProcess(env, 1290, 730);
  assert.deepEqual({ ...latest(env, 'process').outline }, outline);
  await finishProcess(env, 640, 480);
  assert.deepEqual(env.created.map(node => [node.name, node.x, node.y, node.width, node.height]),
    [['甲 描边', 1212, 80, 1290, 730], ['乙 描边', 1212, 850, 640, 480]]);
  assert.deepEqual(env.page.selection, [text, first, second]);
  assert.equal(first.fills[0].imageHash, 'image-a');
  assert.equal(second.fills[0].imageHash, 'image-b');
});

test('描边不接受 0% 不透明度或超过最大扩边的输出', async () => {
  const env = setup();
  const outline = { thickness: 2, color: '#000000', opacity: 0 };
  await env.figma.ui.onmessage({ type: 'start', mode: 'outline', outline });
  assert.equal(latest(env, 'process'), undefined);
  await ready(env);
  await env.figma.ui.onmessage({ type: 'start', mode: 'outline', outline: { ...outline, opacity: 100 } });
  await finishProcess(env, 1287, 720);
  assert.equal(env.created.length, 0);
  assert.match(latest(env, 'done').message, /描边结果尺寸无效/);
});

test('反相批量跳过文字，在右侧创建完整源图尺寸的独立结果', async () => {
  const first = imageNode('source-a', '原图 A', 120, 80, 'image-a');
  const second = imageNode('source-b', '原图 B', 700, 300, 'image-b');
  const text = makeNode({ id: 'text', name: '说明', type: 'TEXT' });
  const env = setup({ nodes: [first, text, second], imageTable: batchImages() });
  const { batch } = await startBatch(env, 'invert');
  assert.equal(batch.total, 3);
  assert.equal(batch.skipped.length, 1);
  assert.equal(latest(env, 'process').trim, false);
  assert.equal(latest(env, 'process').mode, 'invert');

  await finishProcess(env, 1280, 720);
  await finishProcess(env, 640, 480);
  assert.deepEqual(env.created.map(({ name, width, height, x, y }) => ({ name, width, height, x, y })), [
    { name: '原图 A 反相', width: 1280, height: 720, x: 1212, y: 80 },
    { name: '原图 B 反相', width: 640, height: 480, x: 1212, y: 840 }
  ]);
  assert.ok(env.created.every(node => node.parent === env.page));
  assert.deepEqual(env.page.selection, [first, text, second]);
  assert.equal(first.fills[0].imageHash, 'image-a');
  assert.equal(second.fills[0].imageHash, 'image-b');
});

test('反相拒绝被裁边的结果', async () => {
  const env = setup();
  await start(env, 'invert');
  await finishProcess(env, 1279, 720);
  assert.equal(env.created.length, 0);
  assert.match(latest(env, 'done').message, /反相结果必须保留源图尺寸/);
});

test('a batch creates one full-size result per image in a right-hand column without overlap', async () => {
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  const { batch } = await startBatch(env, 'black');

  assert.ok(batch, 'a batch with more than one image must announce itself before processing');
  assert.equal(batch.total, 2);
  assert.deepEqual(Array.from(batch.items.map(item => item.name)), ['光效底图', '按钮底图']);
  assert.equal(batch.skipped.length, 0);

  const firstProcess = latest(env, 'process');
  assert.equal(firstProcess.mode, 'black');
  assert.equal(firstProcess.itemIndex, 0);
  assert.equal(firstProcess.total, 2);
  assert.equal(firstProcess.source.id, 'source-a');
  assert.deepEqual(Array.from(firstProcess.bytes), Array.from(SOURCE_BYTES));

  await finishProcess(env, 1280, 720);
  const secondProcess = latest(env, 'process');
  assert.equal(secondProcess.itemIndex, 1);
  assert.equal(secondProcess.source.id, 'source-b');
  assert.notEqual(secondProcess.itemToken, firstProcess.itemToken);

  await finishProcess(env, 640, 480);

  assert.equal(env.created.length, 2);
  const [left, right] = env.created;
  assert.equal(left.parent, env.page);
  assert.equal(right.parent, env.page);
  assert.equal(left.width, 1280);
  assert.equal(left.height, 720);
  assert.equal(right.width, 640);
  assert.equal(right.height, 480);
  assert.match(left.name, /光效底图/);
  assert.match(left.name, /特效抠图/);
  assert.match(left.name, /黑底/);
  assert.match(right.name, /按钮底图/);
  assert.match(right.name, /特效抠图/);
  // Column anchor from the whole batch: x = max right edge + 40, y = topmost.
  assert.equal(left.x, 1212);
  assert.equal(left.y, 80);
  assert.equal(right.x, left.x);
  assert.equal(right.y, left.y + left.height + 40);
  assert.ok(right.y >= left.y + left.height, 'results must not overlap');
  assert.equal(left.getPluginData('myfigma.matting'), 'result');
  assert.equal(right.getPluginData('myfigma.matting'), 'result');
  assert.deepEqual(env.page.selection, [first, second],
    'a finished batch must not change the page selection');
  assert.equal(env.scrolled.length, 1, 'the viewport scrolls once, to the first result');
  assert.equal(env.scrolled[0], left);

  // Originals stay where they were; results never enter their container.
  assert.equal(first.parent, env.frame);
  assert.equal(second.parent, env.frame);
  assert.equal(first.x, 20);
  assert.equal(first.y, 30);
  assert.equal(env.frame.children.length, 2);
  assert.equal(first.fills[0].imageHash, 'image-a');

  const summary = latest(env, 'batch-done');
  assert.equal(summary.total, 2);
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.skippedCount, 0);
  assert.equal(summary.failedCount, 0);
  assert.equal(summary.processed, 2);
  assert.match(summary.message, /成功 2/);
  assert.match(summary.message, /未修改/);
});

test('a text layer and a container are skipped while the valid images still run', async () => {
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const text = { type: 'TEXT', id: 'text-0', name: '标题文字', width: 240, height: 40,
    x: 0, y: 0, removed: false, remove() { this.removed = true; } };
  const group = { type: 'GROUP', id: 'group-0', name: '一组图标', removed: false, children: [first],
    remove() { this.removed = true; } };
  const env = setup({
    nodes: [first, second], imageTable: batchImages(), selection: [first, text, second, group]
  });

  const { preview, batch } = await startBatch(env, 'black');
  assert.equal(preview.state, 'ready');
  assert.deepEqual(Array.from(preview.sources.map(source => source.id)), ['source-a', 'source-b']);
  assert.equal(preview.total, 4);
  assert.deepEqual(Array.from(preview.skipped.map(entry => entry.name)), ['标题文字', '一组图标']);
  assert.match(preview.skipped[0].message, /没有图片填充/);
  assert.match(preview.skipped[1].message, /组|Frame|组件/);

  assert.equal(batch.total, 4);
  assert.equal(batch.items.length, 2);
  assert.deepEqual(Array.from(batch.skipped.map(entry => entry.name)), ['标题文字', '一组图标']);

  await finishProcess(env, 1280, 720);
  await finishProcess(env, 640, 480);
  assert.equal(env.created.length, 2);
  assert.match(env.created[0].name, /光效底图/);
  assert.match(env.created[1].name, /按钮底图/);
  assert.equal(env.frame.children.length, 2, 'the skipped objects must not be changed or processed');

  const summary = latest(env, 'batch-done');
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.skippedCount, 2);
  assert.equal(summary.processed, 4);
  assert.match(summary.message, /跳过 2/);
});

test('one unreadable item fails alone and the rest of the batch keeps going', async () => {
  const broken = imageNode('source-a', '坏图', 120, 80, 'image-a');
  const good = imageNode('source-b', '好图', 700, 300, 'image-b');
  const env = setup({
    nodes: [broken, good],
    imageTable: {
      'image-a': { bytes: new Uint8Array(0), size: { width: 1280, height: 720 } },
      'image-b': { bytes: SOURCE_BYTES, size: { width: 640, height: 480 } }
    }
  });

  await startBatch(env, 'black');
  // 第一项读取失败：不发给 UI 处理，直接记失败并继续第二项。
  const process = latest(env, 'process');
  assert.equal(process.source.id, 'source-b');
  assert.equal(process.itemIndex, 1);
  const failure = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(failure.ok, false);
  assert.equal(failure.outcome, 'failed');
  assert.match(failure.message, /读取/);

  await finishProcess(env, 640, 480);
  assert.equal(env.created.length, 1);
  assert.match(env.created[0].name, /好图/);
  const summary = latest(env, 'batch-done');
  assert.equal(summary.succeeded, 1);
  assert.equal(summary.failedCount, 1);
  assert.match(summary.message, /失败 1/);
});

test('a page switch stops the batch, and returning later never writes late results', async () => {
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  await startBatch(env, 'black');
  const process = latest(env, 'process');
  assert.equal(process.itemIndex, 0);

  const otherPage = makePage('page-1');
  env.figma.currentPage = otherPage;
  env.events.currentpagechange();
  await flush();

  const stopped = latest(env, 'batch-done');
  assert.equal(stopped.stopped, 'page');
  assert.match(stopped.message, /切换页面|页面/);
  assert.equal(env.messages.filter(message => message.type === 'process').length, 1,
    'no further item may be handed to the UI after the page switch');

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.equal(env.images.length, 0);
  const late = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(late.ok, false);
  assert.match(late.message, /页面/);

  // Back on the starting page: the stopped batch must not resume.
  env.figma.currentPage = env.page;
  env.events.currentpagechange();
  await flush();
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.equal(env.page.children.length, 1, 'the starting page keeps its original content');
});

test('changing the selection on the same page does not change the running batch', async () => {
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const other = imageNode('source-z', '别的图层', 1500, 100, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  await startBatch(env, 'black');

  env.page.selection = [other];
  env.events.selectionchange();
  await flush();

  await finishProcess(env, 1280, 720);
  const process = latest(env, 'process');
  assert.equal(process.source.id, 'source-b', 'the batch keeps its original second image');
  await finishProcess(env, 640, 480);

  assert.equal(env.created.length, 2);
  assert.match(env.created[0].name, /光效底图/);
  assert.match(env.created[1].name, /按钮底图/);
  assert.equal(env.messages.filter(message => message.type === 'process').length, 2);
});

test('retrying appends below the marked result even after the old layer was renamed', async () => {
  const env = setup();
  const first = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: first.process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  const original = env.created[0];
  assert.equal(original.y, 80);
  // 名称被设计者改掉也不影响避让：识别只认本插件的私有标记。
  original.name = '我改过的结果名';

  // 用户重新选中同一张抠图原图再操作：新结果追加，旧结果不动。
  env.page.selection = [env.source];
  const second = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: second.process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();

  assert.equal(env.created.length, 2);
  const retried = env.created[1];
  assert.notEqual(retried, original);
  assert.equal(retried.x, original.x);
  assert.ok(retried.y >= original.y + original.height + 40, 'the retry must not overlap the old result');
  assert.equal(original.removed, false);
  assert.equal(original.parent, env.page);
  assert.equal(original.fills[0].imageHash, 'created-image-1');
  assert.equal(original.y, 80);
  assert.equal(env.page.children.filter(node => node.type === 'RECTANGLE').length, 2);
});

test('a user layer with the same result name never pushes the column down', async () => {
  const lookalike = withPluginData({
    type: 'RECTANGLE', id: 'user-lookalike', name: '按钮底图 特效抠图（黑底）',
    width: 1280, height: 720, x: 632, y: 80, removed: false
  });
  const env = setup({ pageChildren: [lookalike] });
  const { process } = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();

  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].x, 632);
  assert.equal(env.created[0].y, 80, 'a same-named user layer must not count as a matting result');
  assert.equal(lookalike.getPluginData('myfigma.matting'), '');
  assert.equal(lookalike.name, '按钮底图 特效抠图（黑底）');
  assert.equal(lookalike.y, 80);
});

test('only marked results whose left edge aligns with the column push the retry down', async () => {
  const aligned = withPluginData({
    type: 'RECTANGLE', id: 'marked-aligned', name: '任意名字', width: 1280, height: 200,
    x: 631.7, y: 100, removed: false
  });
  aligned.setPluginData('myfigma.matting', 'result');
  const stray = withPluginData({
    type: 'RECTANGLE', id: 'marked-stray', name: '按钮底图 特效抠图', width: 1280, height: 720,
    x: 642, y: 80, removed: false
  });
  stray.setPluginData('myfigma.matting', 'result');
  const unmarkedAligned = withPluginData({
    type: 'RECTANGLE', id: 'unmarked-aligned', name: '别的图层', width: 1280, height: 720,
    x: 632, y: 80, removed: false
  });
  const env = setup({ pageChildren: [aligned, stray, unmarkedAligned] });
  const { process } = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();

  // 只有 aligned（x 差 0.3px，在 0.5px 容差内）参与避让：100 + 200 + 40。
  assert.equal(env.created[0].y, 340);
  assert.equal(env.created[0].x, 632);
  assert.equal(aligned.y, 100);
  assert.equal(stray.y, 80);
  assert.equal(unmarkedAligned.y, 80);
});

test('a page that cannot load reports an actionable message and starts no batch', async () => {
  const env = setup({ loadError: true });
  await env.figma.ui.onmessage({ type: 'start', mode: 'black', sourceId: 'source-0' });
  await flush();

  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.messages.filter(message => message.type === 'batch').length, 0);
  assert.equal(env.created.length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.ok(done, 'the plugin must report why it could not start');
  assert.equal(done.ok, false);
  assert.match(done.message, /加载/);
  assert.match(done.message, /重试/);
});

test('one item that cannot judge its background fails alone in a batch', async () => {
  const first = imageNode('source-a', '灰色图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  await startBatch(env, 'auto');

  const process = latest(env, 'process');
  assert.equal(process.mode, 'auto');
  assert.equal(process.itemIndex, 0);
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken, failed: true,
    message: '无法自动判断背景颜色，请改选黑底或白底后重试；原图未修改。'
  });
  await flush();

  const failure = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(failure.ok, false);
  assert.equal(failure.outcome, 'failed');
  assert.match(failure.message, /自动判断背景/);

  // 第二张继续处理。
  const next = latest(env, 'process');
  assert.equal(next.itemIndex, 1);
  await env.figma.ui.onmessage({
    type: 'result', token: next.token, itemToken: next.itemToken, width: 640, height: 480, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.match(env.created[0].name, /按钮底图/);
  assert.equal(latest(env, 'batch-done').failedCount, 1);
});

test('one smart item skipped for existing alpha does not stop the batch', async () => {
  const first = imageNode('source-a', '已有透明图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  await startBatch(env, 'smart');

  const firstProcess = latest(env, 'process');
  assert.equal(firstProcess.mode, 'smart');
  await env.figma.ui.onmessage({
    type: 'result', token: firstProcess.token, itemToken: firstProcess.itemToken, skipped: true,
    reason: 'existing-alpha', message: '源图已有透明区域（alpha<10 的像素占比 ≥5%），按原工具规则跳过，未生成结果。'
  });
  await flush();

  const skipped = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.outcome, 'skipped');
  assert.match(skipped.message, /透明/);

  const next = latest(env, 'process');
  assert.equal(next.itemIndex, 1);
  await env.figma.ui.onmessage({
    type: 'result', token: next.token, itemToken: next.itemToken, width: 640, height: 480, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.match(env.created[0].name, /按钮底图 智能抠图/);
  const summary = latest(env, 'batch-done');
  assert.equal(summary.succeeded, 1);
  assert.equal(summary.skippedCount, 1);
  assert.match(summary.message, /跳过 1/);
});

const PAIRING = { schemaVersion: 1, address: 'http://localhost:38474', token: 'b'.repeat(64) };
async function pairingRpc(env, message) {
  await env.figma.ui.onmessage(message);
  await flush();
  return env.messages.filter(entry => entry.type === 'pairing' && entry.requestId === message.requestId).at(-1);
}

test('smart matting creates a page-level result named with the smart mode', async () => {
  const env = setup();
  const { process } = await start(env, 'smart');
  assert.ok(process, 'the plugin must hand the source bytes to the UI for smart matting');
  assert.equal(process.mode, 'smart');
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();

  const result = env.created[0];
  assert.ok(result);
  assert.equal(result.parent, env.page);
  assert.equal(result.width, 1280);
  assert.equal(result.height, 720);
  assert.match(result.name, /按钮底图/);
  assert.match(result.name, /智能抠图/);
  assert.equal(result.x, 632);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, true);
  assert.match(done.message, /原图未修改/);
});

test('a skipped smart result explains why and creates no layer', async () => {
  const env = setup();
  const { process } = await start(env, 'smart');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, skipped: true, reason: 'existing-alpha',
    message: '源图已有透明区域（alpha<10 的像素占比 ≥5%），按原工具规则跳过，未生成结果。'
  });
  await flush();

  assert.equal(env.created.length, 0, 'a skipped image must not create a layer');
  assert.equal(env.images.length, 0, 'a skipped image must not create an image');
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.equal(done.skipped, true);
  assert.equal(done.reason, 'existing-alpha');
  assert.match(done.message, /跳过/);
  assert.match(done.message, /透明/);
  assert.equal(env.source.removed, false);
  assert.equal(env.page.children.length, 1);
  assert.deepEqual(env.page.selection, [env.source]);
});

test('a skipped smart run does not block a following effect run', async () => {
  const env = setup();
  const smart = await start(env, 'smart');
  await env.figma.ui.onmessage({
    type: 'result', token: smart.process.token, skipped: true, reason: 'existing-alpha', message: '源图已有透明区域。'
  });
  await flush();
  assert.equal(env.created.length, 0);

  const effect = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: effect.process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.match(env.created[0].name, /黑底/);
});

test('effect options default to no defringe and keeping the input alpha', async () => {
  const env = setup();
  const { process } = await start(env, 'black');
  assert.equal(process.mode, 'black');
  assert.equal(process.defringeStrength, 0);
  assert.equal(process.rebuildAlpha, false);
});

test('auto mode and the selected effect options are passed through to the UI', async () => {
  const env = setup();
  const preview = await ready(env);
  await env.figma.ui.onmessage({
    type: 'start', sourceId: preview.source.id, mode: 'auto', defringeStrength: 0.5, rebuildAlpha: true
  });
  await flush();

  const process = env.messages.filter(message => message.type === 'process').at(-1);
  assert.ok(process, 'the plugin must hand the source bytes and options to the UI');
  assert.equal(process.mode, 'auto');
  assert.equal(process.defringeStrength, 0.5);
  assert.equal(process.rebuildAlpha, true);
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 1280, height: 720, bytes: RESULT_BYTES, background: 'black'
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.match(env.created[0].name, /自动判断/);
  assert.match(env.created[0].name, /黑底/);
});

test('an unknown auto background fails without a layer and a manual retry succeeds', async () => {
  const env = setup();
  const { process } = await start(env, 'auto');
  assert.equal(process.mode, 'auto');

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, failed: true,
    message: '无法自动判断背景颜色，请改选黑底或白底后重试；原图未修改。'
  });
  await flush();
  assert.equal(env.created.length, 0, 'an unknown background must not create a layer');
  assert.equal(env.images.length, 0);
  const failed = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(failed.ok, false);
  assert.match(failed.message, /自动判断背景/);
  assert.match(failed.message, /改选黑底或白底/);
  assert.equal(env.source.removed, false);

  // The designer picks a manual background and retries the same source.
  const retry = await start(env, 'black');
  assert.equal(retry.process.mode, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: retry.process.token, width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.match(env.created[0].name, /黑底/);
  assert.equal(env.created[0].width, 1280);
  assert.equal(env.created[0].height, 720);
});

test('pairing is saved to clientStorage and can be loaded and forgotten', async () => {
  const env = setup();
  const saved = await pairingRpc(env, { type: 'pairing-save', requestId: 1, pairing: PAIRING });
  assert.equal(saved.result, true);
  assert.deepEqual(env.storage.get('imageMatting.pairing.v1'), PAIRING);

  const loaded = await pairingRpc(env, { type: 'pairing-load', requestId: 2 });
  assert.deepEqual(loaded.result, PAIRING);

  const cleared = await pairingRpc(env, { type: 'pairing-clear', requestId: 3 });
  assert.equal(cleared.result, true);
  assert.equal(env.storage.has('imageMatting.pairing.v1'), false);
});

test('invalid pairing is rejected and never written to storage', async () => {
  const env = setup();
  const reply = await pairingRpc(env, {
    type: 'pairing-save', requestId: 1,
    pairing: { schemaVersion: 1, address: 'http://evil.example:38474', token: 'b'.repeat(64) }
  });
  assert.equal(reply.result, null);
  assert.match(reply.error, /配对/);
  assert.equal(env.storage.size, 0);
});

test('an invalid stored pairing is reported as not paired', async () => {
  const env = setup();
  env.storage.set('imageMatting.pairing.v1', { schemaVersion: 1, address: 'http://localhost:38474', token: 'short' });
  const loaded = await pairingRpc(env, { type: 'pairing-load', requestId: 1 });
  assert.equal(loaded.result, null);
});

test('pairing requests without a numeric request id are ignored', async () => {
  const env = setup();
  await env.figma.ui.onmessage({ type: 'pairing-save', pairing: PAIRING });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'pairing').length, 0);
  assert.equal(env.storage.size, 0);
});

// ---- 白底抠图（#54）：第三种抠图方式，复用同一套批次与写回 ----

test('白底抠图 mode is handed to the UI with the locked source bytes', async () => {
  const env = setup();
  const { process } = await start(env, 'white-bg');
  assert.ok(process, 'the plugin must hand the source bytes to the UI for white-background matting');
  assert.equal(process.mode, 'white-bg');
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));
  assert.equal(process.source.imageWidth, 1280);
  assert.equal(process.source.imageHeight, 720);
});

test('白底抠图 creates a page-level result named 原图层名 白底抠图 at source pixel size', async () => {
  const env = setup();
  const { process } = await start(env, 'white-bg');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();

  const result = env.created[0];
  assert.ok(result, 'a result layer must be created');
  assert.equal(result.parent, env.page);
  assert.equal(result.width, 1280);
  assert.equal(result.height, 720);
  assert.equal(result.name, '按钮底图 白底抠图', 'the result name carries the 白底抠图 suffix only');
  assert.equal(result.x, 632);
  assert.equal(result.y, 80);
  assert.equal(result.fills[0].type, 'IMAGE');
  assert.equal(result.fills[0].imageHash, 'created-image-1');
  assert.equal(result.getPluginData('myfigma.matting'), 'result');

  // 原图、原容器与选区都不改，只把视口滚到首个结果。
  assert.equal(env.source.removed, false);
  assert.equal(env.source.parent, env.frame);
  assert.equal(env.source.fills[0].imageHash, 'image-0');
  assert.deepEqual(env.page.selection, [env.source]);
  assert.equal(env.scrolled.length, 1);
  assert.equal(env.scrolled[0], result);

  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, true);
  assert.equal(done.width, 1280);
  assert.equal(done.height, 720);
  assert.match(done.message, /原图未修改/);
  // 白底抠图不使用特效抠图的底色标签，命名不掺入「黑底／白底（反解）」。
  assert.doesNotMatch(result.name, /特效抠图/);
  assert.doesNotMatch(result.name, /智能抠图/);
});

test('a 白底抠图 batch names every result and keeps one right-hand column', async () => {
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  const { batch } = await startBatch(env, 'white-bg');

  assert.equal(batch.total, 2);
  assert.equal(batch.items.length, 2);
  assert.equal(latest(env, 'process').mode, 'white-bg');

  await finishProcess(env, 1280, 720);
  assert.equal(latest(env, 'process').source.id, 'source-b');
  await finishProcess(env, 640, 480);

  assert.equal(env.created.length, 2);
  const [left, right] = env.created;
  assert.equal(left.name, '光效底图 白底抠图');
  assert.equal(right.name, '按钮底图 白底抠图');
  assert.equal(left.x, 1212);
  assert.equal(left.y, 80);
  assert.equal(right.x, left.x);
  assert.equal(right.y, left.y + left.height + 40);
  assert.equal(left.getPluginData('myfigma.matting'), 'result');
  assert.equal(right.getPluginData('myfigma.matting'), 'result');
  assert.equal(first.parent, env.frame);
  assert.equal(second.parent, env.frame);
  assert.equal(first.fills[0].imageHash, 'image-a');
  assert.equal(env.frame.children.length, 2);

  const summary = latest(env, 'batch-done');
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.failedCount, 0);
  assert.match(summary.message, /成功 2/);
});

test('a page switch stops a 白底抠图 batch and rejects the late result', async () => {
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  await startBatch(env, 'white-bg');
  const process = latest(env, 'process');

  const otherPage = makePage('page-1');
  env.figma.currentPage = otherPage;
  env.events.currentpagechange();
  await flush();

  const stopped = latest(env, 'batch-done');
  assert.equal(stopped.stopped, 'page');
  assert.equal(env.messages.filter(message => message.type === 'process').length, 1);

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1280, height: 720, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.equal(env.images.length, 0);
  const late = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(late.ok, false);
  assert.match(late.message, /页面/);
});

// ---- 图标拆分（#55）：单张白底合图 → 多个独立图标图层 ----

const ICON_BYTES_A = new Uint8Array([137, 80, 78, 71, 21, 22, 23, 24]);
const ICON_BYTES_B = new Uint8Array([137, 80, 78, 71, 31, 32, 33, 34]);
const TILE_BYTES_A = new Uint8Array([137, 80, 78, 71, 41, 42, 43, 44]);
const TILE_BYTES_B = new Uint8Array([137, 80, 78, 71, 51, 52, 53, 54]);

async function startSplit(env, options = {}) {
  const preview = await ready(env);
  const ids = options.sourceIds ?? [preview.source.id];
  const message = {
    type: 'start', mode: 'split',
    ...(ids.length > 1 ? { sourceIds: ids } : { sourceId: ids[0], sourceIds: ids })
  };
  if (options.splitMode !== undefined) message.splitMode = options.splitMode;
  if (options.tiles !== undefined) message.tiles = options.tiles;
  await env.figma.ui.onmessage(message);
  await flush();
  return { preview, process: latest(env, 'process') };
}

async function finishSplit(env, icons, extra = {}) {
  const process = latest(env, 'process');
  assert.ok(process, 'the batch must hand the next montage to the UI');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken, icons, ...extra
  });
  await flush();
  return process;
}

test('图标拆分 creates one page-level layer per icon at montage-relative positions', async () => {
  const env = setup({ imageSize: { width: 472, height: 606 } });
  const { preview, process } = await startSplit(env);
  assert.ok(process, '图标拆分 must hand the montage bytes to the UI');
  assert.equal(process.mode, 'split');
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));

  // 合图页坐标 x 120、宽 472 → 结果区起点 632；图标各自按合图内坐标偏移。
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [
      { x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A },
      { x: 70, y: 9, width: 20, height: 50, bytes: ICON_BYTES_B }
    ]
  });
  await flush();

  assert.equal(env.created.length, 2, 'one layer per split icon');
  const [first, second] = env.created;
  assert.equal(first.parent, env.page);
  assert.equal(first.x, 637);
  assert.equal(first.y, 87);
  assert.equal(first.width, 40);
  assert.equal(first.height, 30);
  assert.equal(first.name, '按钮底图 001');
  assert.equal(first.fills.length, 1);
  assert.equal(first.fills[0].type, 'IMAGE');
  assert.equal(first.fills[0].scaleMode, 'FILL');
  assert.equal(first.fills[0].imageHash, 'created-image-1');
  assert.equal(first.getPluginData('myfigma.matting'), 'icon');
  assert.deepEqual(Array.from(env.images[0]), Array.from(ICON_BYTES_A));

  assert.equal(second.x, 702);
  assert.equal(second.y, 89);
  assert.equal(second.width, 20);
  assert.equal(second.height, 50);
  assert.equal(second.name, '按钮底图 002');
  assert.equal(second.fills[0].imageHash, 'created-image-2');
  assert.equal(second.getPluginData('myfigma.matting'), 'icon');
  assert.deepEqual(Array.from(env.images[1]), Array.from(ICON_BYTES_B));

  // 行优先编号三位补零；命名只用原合图名，不带图标内坐标。
  assert.deepEqual(Array.from(env.created.map(layer => layer.name)),
    ['按钮底图 001', '按钮底图 002']);

  // 原合图与其容器、选区、已有结果都不动；只把视口滚到首个散图。
  assert.equal(env.source.removed, false);
  assert.equal(env.source.parent, env.frame);
  assert.equal(env.source.fills[0].imageHash, 'image-0');
  assert.deepEqual(env.page.selection, [env.source]);
  assert.equal(env.scrolled.length, 1);
  assert.equal(env.scrolled[0], first);

  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, true);
  assert.equal(done.icons, 2);
  assert.match(done.message, /2 个图标/);
  assert.match(done.message, /原合图未修改/);
});

test('图标拆分按图层缩放换算散图偏移与尺寸，副本块跟随缩放后的散图块', async () => {
  // 图层 472 × 606 显示 944 × 1212 的源图：两个方向都是 0.5。
  // 散图偏移与结果图层尺寸都乘 0.5，但图片字节仍是原始像素。
  const env = setup({ imageSize: { width: 944, height: 1212 } });
  const { process } = await startSplit(env, { tiles: { size: 128, shape: 'square', radiusRatio: 0.14 } });
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [
      { x: 10, y: 14, width: 40, height: 30, bytes: ICON_BYTES_A, tile: TILE_BYTES_A },
      { x: 140, y: 18, width: 20, height: 50, bytes: ICON_BYTES_B, tile: TILE_BYTES_B }
    ]
  });
  await flush();

  assert.equal(env.created.length, 4);
  const [first, second, tileA, tileB] = env.created;
  // 结果块 x = 120 + 472 + 40 = 632；偏移 (10, 14) × 0.5 → (5, 7)；尺寸 40×30 → 20×15。
  assert.equal(first.x, 637);
  assert.equal(first.y, 87);
  assert.equal(first.width, 20);
  assert.equal(first.height, 15);
  // 第二个图标 (140, 18) × 0.5 → (70, 9)；20×50 → 10×25。
  assert.equal(second.x, 702);
  assert.equal(second.y, 89);
  assert.equal(second.width, 10);
  assert.equal(second.height, 25);
  // 散图块宽 160×0.5 = 80、高 59×0.5 = 29.5；副本块从 632 + 80 + 40 = 752 开始，
  // 顶部与首行图标对齐（80 + 14×0.5 = 87）；副本边长仍是用户设定的 128。
  assert.equal(tileA.x, 752);
  assert.equal(tileA.y, 87);
  assert.equal(tileA.width, 128);
  assert.equal(tileA.height, 128);
  assert.equal(tileB.x, 752 + 128 + 8);
  assert.equal(tileB.y, 87);
  // 图片数据不缩放：回传的 PNG 字节原样写入 image。
  assert.deepEqual(Array.from(env.images[0]), Array.from(ICON_BYTES_A));
  assert.deepEqual(Array.from(env.images[1]), Array.from(ICON_BYTES_B));
  assert.deepEqual(Array.from(env.images[2]), Array.from(TILE_BYTES_A));
  assert.deepEqual(Array.from(env.images[3]), Array.from(TILE_BYTES_B));

  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, true);
  assert.equal(done.icons, 2);
});

test('图标拆分 keeps the montage y offset even when the result column already has results', async () => {
  // 同列已有一张抠图结果（x 与批次列对齐）。图标拆分仍按「合图页坐标 + 合图内坐标」
  // 摆放，不因为已有结果把整组图标往下推。
  const existing = withPluginData({
    type: 'RECTANGLE', id: 'old-result', name: '旧抠图结果', width: 100, height: 100,
    x: 632, y: 80, fills: [], removed: false,
    absoluteBoundingBox: { x: 632, y: 80, width: 100, height: 100 },
    remove() { this.removed = true; }
  });
  existing.setPluginData('myfigma.matting', 'result');

  const env = setup({ pageChildren: [existing], imageSize: { width: 472, height: 606 } });
  const { process } = await startSplit(env);
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [{ x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A }]
  });
  await flush();

  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].x, 637);
  assert.equal(env.created[0].y, 87);
  assert.equal(existing.removed, false);
  assert.equal(existing.x, 632);
  assert.equal(existing.y, 80);
});

test('图标拆分 单块大图标：成功建 1 个图层，并在提示里说明只拆出 1 个', async () => {
  const env = setup();
  const { process } = await startSplit(env);
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [{ x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A }],
    singleBlock: true
  });
  await flush();

  assert.equal(env.created.length, 1);
  const done = latest(env, 'done');
  assert.match(done.message, /只拆出 1 个图标/);
  assert.match(done.message, /补白缝/);
  assert.equal(env.source.removed, false);
});

test('图标拆分 白缝不足 fails the item and creates no layers', async () => {
  const env = setup();
  const { process } = await startSplit(env);
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    failed: true,
    message: '疑似白缝不足：图标之间没有足够的白色空隙，未输出任何图标；原合图未修改。'
  });
  await flush();

  assert.equal(env.created.length, 0);
  assert.equal(env.images.length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.equal(done.outcome, 'failed');
  assert.match(done.message, /白缝不足/);
  assert.equal(env.source.removed, false);
});

test('a page switch stops 图标拆分 and rejects the late icons', async () => {
  const env = setup();
  const { process } = await startSplit(env);

  const otherPage = makePage('page-1');
  env.figma.currentPage = otherPage;
  env.events.currentpagechange();
  await flush();
  const stopped = latest(env, 'batch-done');
  assert.equal(stopped.stopped, 'page');

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [{ x: 0, y: 0, width: 10, height: 10, bytes: ICON_BYTES_A }]
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.equal(env.images.length, 0);
  const late = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(late.ok, false);
  assert.match(late.message, /页面/);
});

test('多张合图一次批量拆分，每张各自在自己的右侧成块', async () => {
  const first = imageNode('source-a', '合图A', 120, 80, 'image-a');
  const second = imageNode('source-b', '合图B', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: montageImages() });
  const preview = await ready(env);
  await env.figma.ui.onmessage({
    type: 'start', sourceIds: preview.sources.map(source => source.id), mode: 'split'
  });
  await flush();

  const batch = latest(env, 'batch');
  assert.equal(batch.total, 2, 'every selected montage becomes one batch item');
  assert.deepEqual(Array.from(batch.items.map(item => item.name)), ['合图A', '合图B']);

  const firstProcess = latest(env, 'process');
  assert.equal(firstProcess.itemIndex, 0);
  assert.equal(firstProcess.mode, 'split');
  assert.equal(firstProcess.splitMode, 'auto', 'the matting mode defaults to 自动');
  assert.equal(firstProcess.tiles, undefined, 'copies are off unless the advanced option sends them');

  await env.figma.ui.onmessage({
    type: 'result', token: firstProcess.token, itemToken: firstProcess.itemToken,
    icons: [{ x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A }]
  });
  await flush();

  const secondProcess = latest(env, 'process');
  assert.equal(secondProcess.itemIndex, 1);
  assert.equal(secondProcess.source.id, 'source-b');
  await env.figma.ui.onmessage({
    type: 'result', token: secondProcess.token, itemToken: secondProcess.itemToken,
    icons: [{ x: 10, y: 12, width: 20, height: 20, bytes: ICON_BYTES_B }]
  });
  await flush();

  assert.equal(env.created.length, 2);
  const [firstLayer, secondLayer] = env.created;
  // 合图 A 页坐标 x120、宽 472 → 结果块 632；图标 5,7 → 637,87。
  assert.equal(firstLayer.x, 637);
  assert.equal(firstLayer.y, 87);
  assert.equal(firstLayer.name, '合图A 001');
  // 合图 B 在另一处，结果块紧贴它自己：700 + 472 + 40 = 1212，再偏移 10,12。
  assert.equal(secondLayer.x, 1222);
  assert.equal(secondLayer.y, 312);
  assert.equal(secondLayer.name, '合图B 001');
  assert.equal(firstLayer.getPluginData('myfigma.matting'), 'icon');
  assert.equal(secondLayer.getPluginData('myfigma.matting'), 'icon');
  assert.notEqual(firstLayer.x, secondLayer.x, '每张合图各自成块，不共用一列');

  assert.equal(env.source.removed, false);
  assert.equal(first.parent, env.frame);
  assert.equal(second.parent, env.frame);
  const summary = latest(env, 'batch-done');
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.failedCount, 0);
  assert.equal(summary.processed, 2);
  assert.match(summary.message, /成功 2/);
  assert.match(summary.message, /原合图与已有结果未修改/);
});

test('图标拆分把抠图方式与副本参数透传给 UI', async () => {
  const env = setup();
  const tiles = { size: 64, shape: 'rounded', radiusRatio: 0.2 };
  const { process } = await startSplit(env, { splitMode: 'model', tiles });

  assert.equal(process.mode, 'split');
  assert.equal(process.splitMode, 'model');
  assert.equal(process.tiles.size, 64);
  assert.equal(process.tiles.shape, 'rounded');
  assert.equal(process.tiles.radiusRatio, 0.2);});

test('非法抠图方式或副本参数在开始前被拒绝，不派发任何一项', async () => {
  const env = setup();
  const preview = await ready(env);
  await env.figma.ui.onmessage({
    type: 'start', sourceIds: [preview.source.id], mode: 'split', splitMode: 'unknown'
  });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  const modeFailure = latest(env, 'done');
  assert.equal(modeFailure.ok, false);
  assert.match(modeFailure.message, /抠图方式/);

  await env.figma.ui.onmessage({
    type: 'start', sourceIds: [preview.source.id], mode: 'split', splitMode: 'auto',
    tiles: { size: 0, shape: 'hexagon', radiusRatio: 2 }
  });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  const tilesFailure = latest(env, 'done');
  assert.equal(tilesFailure.ok, false);
  assert.match(tilesFailure.message, /统一尺寸/);

  await env.figma.ui.onmessage({
    type: 'start', sourceIds: [preview.source.id], mode: 'split',
    tiles: { size: 128, mode: 'normalize', shape: 'square' }
  });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.match(latest(env, 'done').message, /只选择一种输出模式/);
  assert.equal(env.created.length, 0);
});

test('视觉对齐和等比满幅的参数原样交给 UI', async () => {
  for (const mode of ['normalize', 'fit']) {
    const tiles = { size: 96, mode };
    const { process } = await startSplit(setup(), { tiles });
    assert.deepEqual({ ...process.tiles }, tiles);
  }
});

test('统一尺寸副本排在散图块右侧，保持行列关系并带尺寸后缀与独立标记', async () => {
  const env = setup({ imageSize: { width: 472, height: 606 } });
  const tiles = { size: 128, shape: 'circle', radiusRatio: 0.14 };
  const { process } = await startSplit(env, { tiles });
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [
      { x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A, tile: TILE_BYTES_A },
      { x: 70, y: 9, width: 20, height: 50, bytes: ICON_BYTES_B, tile: TILE_BYTES_B }
    ]
  });
  await flush();

  // 散图块 (632,80) 宽 90 高 59；副本块从 632 + 90 + 40 = 762 开始，
  // 顶部与首行图标对齐（y = 80 + 7 = 87），两个图标同排两列。
  assert.equal(env.created.length, 4);
  const [scatterA, scatterB, tileA, tileB] = env.created;
  assert.equal(scatterA.x, 637);
  assert.equal(scatterA.y, 87);
  assert.equal(scatterB.x, 702);
  assert.equal(scatterB.y, 89);
  assert.equal(tileA.x, 762);
  assert.equal(tileA.y, 87);
  assert.equal(tileB.x, 762 + 128 + 8);
  assert.equal(tileB.y, 87);

  for (const tile of [tileA, tileB]) {
    assert.equal(tile.width, 128);
    assert.equal(tile.height, 128);
    assert.equal(tile.getPluginData('myfigma.matting'), 'icon-tile');
    assert.equal(tile.fills[0].type, 'IMAGE');
    assert.equal(tile.fills[0].scaleMode, 'FILL');
  }
  assert.equal(tileA.name, '按钮底图 001 · 128');
  assert.equal(tileB.name, '按钮底图 002 · 128');
  assert.equal(scatterA.getPluginData('myfigma.matting'), 'icon');
  assert.equal(scatterB.getPluginData('myfigma.matting'), 'icon');
  assert.deepEqual(Array.from(env.images[2]), Array.from(TILE_BYTES_A));
  assert.deepEqual(Array.from(env.images[3]), Array.from(TILE_BYTES_B));

  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, true);
  assert.equal(done.icons, 2);
  assert.equal(done.tiles, 2);
  assert.match(done.message, /统一尺寸副本/);
});

test('要求副本却缺少副本数据时整项失败，不留下半套图层', async () => {
  const env = setup();
  const { process } = await startSplit(env, {
    tiles: { size: 128, shape: 'square', radiusRatio: 0.14 }
  });
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [{ x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A }]
  });
  await flush();

  assert.equal(env.created.length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.equal(done.outcome, 'failed');
  assert.match(done.message, /副本/);
  assert.equal(env.source.removed, false);
});

test('一项非白底且助手离线只失败该项，白底那一项继续拆分', async () => {
  const first = imageNode('source-a', '非白底合图', 120, 80, 'image-a');
  const second = imageNode('source-b', '白底合图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  const preview = await ready(env);
  await env.figma.ui.onmessage({
    type: 'start', sourceIds: preview.sources.map(source => source.id), mode: 'split'
  });
  await flush();

  const firstProcess = latest(env, 'process');
  await env.figma.ui.onmessage({
    type: 'result', token: firstProcess.token, itemToken: firstProcess.itemToken, failed: true,
    message: '该合图不是均匀白底，需要智能模型；智能抠图助手未连接：请启动本机智能抠图助手后重试；原合图未修改。'
  });
  await flush();

  const failure = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(failure.ok, false);
  assert.equal(failure.outcome, 'failed');
  assert.match(failure.message, /启动本机智能抠图助手/);

  const secondProcess = latest(env, 'process');
  assert.equal(secondProcess.itemIndex, 1);
  await env.figma.ui.onmessage({
    type: 'result', token: secondProcess.token, itemToken: secondProcess.itemToken,
    icons: [{ x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A }]
  });
  await flush();

  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].name, '白底合图 001');
  const summary = latest(env, 'batch-done');
  assert.equal(summary.succeeded, 1);
  assert.equal(summary.failedCount, 1);
  assert.match(summary.message, /失败 1/);
});

test('多张合图批量拆分时切页立即停止，晚到的图标不再回贴', async () => {
  const first = imageNode('source-a', '合图A', 120, 80, 'image-a');
  const second = imageNode('source-b', '合图B', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  const preview = await ready(env);
  await env.figma.ui.onmessage({
    type: 'start', sourceIds: preview.sources.map(source => source.id), mode: 'split'
  });
  await flush();
  const process = latest(env, 'process');

  const otherPage = makePage('page-1');
  env.figma.currentPage = otherPage;
  env.events.currentpagechange();
  await flush();
  assert.equal(latest(env, 'batch-done').stopped, 'page');
  assert.equal(env.messages.filter(message => message.type === 'process').length, 1);

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    icons: [{ x: 0, y: 0, width: 10, height: 10, bytes: ICON_BYTES_A }]
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.match(env.messages.filter(message => message.type === 'done').at(-1).message, /页面/);
});

test('重跑图标拆分只追加新图层，不覆盖已有散图与副本', async () => {
  const env = setup({ imageSize: { width: 472, height: 606 } });
  const tiles = { size: 128, shape: 'square', radiusRatio: 0.14 };
  const first = await startSplit(env, { tiles });
  await env.figma.ui.onmessage({
    type: 'result', token: first.process.token, itemToken: first.process.itemToken,
    icons: [{ x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A, tile: TILE_BYTES_A }]
  });
  await flush();
  assert.equal(env.created.length, 2);
  const [oldScatter, oldTile] = env.created;

  // 重新选中同一张合图再运行：新结果按同一锚点追加，旧图层保留不动。
  const second = await startSplit(env, { tiles });
  await env.figma.ui.onmessage({
    type: 'result', token: second.process.token, itemToken: second.process.itemToken,
    icons: [{ x: 5, y: 7, width: 40, height: 30, bytes: ICON_BYTES_A, tile: TILE_BYTES_A }]
  });
  await flush();

  assert.equal(env.created.length, 4);
  assert.equal(oldScatter.removed, false);
  assert.equal(oldTile.removed, false);
  assert.equal(oldScatter.parent, env.page);
  // 新块整体下移到旧散图与旧副本下方：旧结果保留，重试不覆盖。
  assert.equal(env.created[2].x, oldScatter.x);
  assert.equal(env.created[3].x, oldTile.x);
  assert.ok(env.created[2].y >= oldScatter.y + oldScatter.height + 40);
  assert.ok(env.created[3].y >= oldTile.y + oldTile.height + 40);
  assert.equal(env.page.children.filter(node => node.type === 'RECTANGLE').length, 4);
});

// ---- 点选去镂空（#70）：临时放大同一窗口、固定打开时的抠图原图、生成后回写 ----

/** 大图编辑窗口的临时尺寸；常态面板是 440 × 624（见 PANEL_SIZE）。 */
const EDITOR_SIZE = { width: 720, height: 720 };

async function openEditor(env) {
  const preview = await ready(env);
  // 大图编辑从完整面板进入（快捷条下不直接打大图）；展开只改窗口尺寸。
  await env.figma.ui.onmessage({ type: 'panel-expand' });
  await flush();
  await env.figma.ui.onmessage({ type: 'editor-open', sourceId: preview.source.id });
  await flush();
  return { preview, editor: latest(env, 'editor-ready') };
}

test('打开大图编辑：只放大同一窗口、不调用 reposition，固定打开时的抠图原图', async () => {
  const env = setup({ imageSize: { width: 17, height: 17 } });
  const preview = await ready(env);
  await env.figma.ui.onmessage({ type: 'panel-expand' });
  await flush();
  await env.figma.ui.onmessage({ type: 'editor-open', sourceId: preview.source.id });
  await flush();
  const editor = latest(env, 'editor-ready');

  assert.ok(editor, '成功打开后要把会话令牌与原图字节交回 UI');
  assert.equal(typeof editor.token, 'number');
  assert.equal(editor.source.id, preview.source.id);
  assert.equal(editor.source.name, '按钮底图');
  assert.deepEqual(Array.from(editor.bytes), Array.from(SOURCE_BYTES));

  // 只放大同一个插件窗口；resize 本身保留左上角，绝不调用 reposition。
  assert.deepEqual(env.uiSizes.at(-1), EDITOR_SIZE);
  assert.ok(EDITOR_SIZE.width > PANEL_SIZE.width);
  assert.ok(EDITOR_SIZE.height > PANEL_SIZE.height);
  assert.equal(env.uiPositions.length, 0, '窗口位置由 resize 保持，不能调用 reposition');
});

test('打开时会话必须仍属于当前选区，否则不建会话也不放大窗口', async () => {
  const env = setup({ imageSize: { width: 17, height: 17 } });
  await ready(env);
  await env.figma.ui.onmessage({ type: 'editor-open', sourceId: 'other-node' });
  await flush();

  assert.equal(latest(env, 'editor-ready'), undefined);
  assert.equal(env.uiSizes.length, 0);
  assert.match(latest(env, 'editor-open-failed').message, /选择/);
});

test('生成结果沿用裁边、摆放、命名与私有标记，且不受同页改选影响', async () => {
  const env = setup({ imageSize: { width: 17, height: 17 } });
  const { editor } = await openEditor(env);

  // 同页改选另一张图：编辑会话仍是打开时的那一张，不会静默换图。
  const other = makeNode({ id: 'other', name: '另一张底图', x: 700, y: 300 });
  env.page.appendChild(other);
  env.page.selection = [other];
  env.events.selectionchange();
  await flush();
  assert.equal(latest(env, 'selection').sources[0].id, 'other');

  await env.figma.ui.onmessage({
    type: 'editor-generate', token: editor.token, holes: [{ x: 8, y: 8 }], trim: true
  });
  await flush();
  const process = latest(env, 'process');
  assert.equal(process.mode, 'white-bg-holes');
  assert.deepEqual(process.holes, [{ x: 8, y: 8 }]);
  assert.equal(process.source.id, 'source-0');
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));
  assert.equal(process.trim, true);

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 3, height: 3, offsetX: 7, offsetY: 7, bytes: RESULT_BYTES
  });
  await flush();

  assert.equal(env.created.length, 1);
  const created = env.created[0];
  assert.equal(created.name, '按钮底图 白底抠图');
  assert.equal(created.getPluginData('myfigma.matting'), 'result');
  assert.equal(created.parent, env.page);
  assert.equal(created.width, 3);
  assert.equal(created.height, 3);
  // 抠图原图页坐标 x=120、宽 472 → 结果列 632；裁边偏移照旧加上，y 取原图顶边。
  assert.equal(created.x, 632 + 7);
  assert.equal(created.y, 80 + 7);
  assert.equal(env.source.fills[0].imageHash, 'image-0', '抠图原图不改');
  assert.equal(env.page.selection.length, 1);

  // 成功后恢复小窗尺寸；位置仍由 resize 保持，不调用 reposition。
  assert.deepEqual(env.uiSizes.at(-1), { width: PANEL_SIZE.width, height: PANEL_SIZE.height });
  assert.equal(env.uiPositions.length, 0);
  const closed = latest(env, 'editor-closed');
  assert.equal(closed.ok, true);
  assert.match(closed.message, /白底抠图/);
  assert.equal(latest(env, 'done').ok, true);
});

test('没有点选也走同一条生成路径，基准结果仍命名为白底抠图', async () => {
  const env = setup({ imageSize: { width: 17, height: 17 } });
  const { editor } = await openEditor(env);

  await env.figma.ui.onmessage({ type: 'editor-generate', token: editor.token, holes: [], trim: false });
  await flush();
  const process = latest(env, 'process');
  assert.equal(process.mode, 'white-bg-holes');
  assert.deepEqual(process.holes, []);
  assert.equal(process.trim, false);

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 17, height: 17, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].name, '按钮底图 白底抠图');
});

test('取消大图编辑：不写图层，恢复小窗尺寸且不调用 reposition', async () => {
  const env = setup({ imageSize: { width: 17, height: 17 }, uiPosition: { x: 240, y: 130 } });
  const { editor } = await openEditor(env);

  await env.figma.ui.onmessage({ type: 'editor-close', token: editor.token });
  await flush();

  assert.equal(env.created.length, 0);
  assert.equal(env.images.length, 0);
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.deepEqual(env.uiSizes.at(-1), { width: PANEL_SIZE.width, height: PANEL_SIZE.height });
  assert.equal(env.uiPositions.length, 0);
  const closed = latest(env, 'editor-closed');
  // 取消不是成功：回执带中性取消语义，UI 不显示成功态。
  assert.equal(closed.ok, false);
  assert.equal(closed.cancelled, true);
  assert.match(closed.message, /取消|未生成/);
});

test('编辑中切页：不写入、拒绝晚到的生成，并恢复小窗', async () => {
  const env = setup({ imageSize: { width: 17, height: 17 } });
  const { editor } = await openEditor(env);

  env.figma.currentPage = makePage('page-1');
  env.events.currentpagechange();
  await flush();

  assert.deepEqual(env.uiSizes.at(-1), { width: PANEL_SIZE.width, height: PANEL_SIZE.height });
  assert.match(latest(env, 'editor-closed').message, /页面/);

  await env.figma.ui.onmessage({
    type: 'editor-generate', token: editor.token, holes: [{ x: 8, y: 8 }], trim: true
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
});

test('非法点选坐标整次拒绝，不开始像素处理', async () => {
  const cases = [
    [{ x: 17, y: 0 }], [{ x: 1.5, y: 2 }], [{ x: 0, y: -1 }], 'nope',
    Array.from({ length: 600 }, () => ({ x: 0, y: 0 }))
  ];
  for (const holes of cases) {
    const env = setup({ imageSize: { width: 17, height: 17 } });
    const { editor } = await openEditor(env);
    await env.figma.ui.onmessage({ type: 'editor-generate', token: editor.token, holes, trim: true });
    await flush();

    assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
    assert.equal(env.created.length, 0);
    assert.deepEqual(env.uiSizes.at(-1), { width: PANEL_SIZE.width, height: PANEL_SIZE.height });
    assert.equal(latest(env, 'editor-closed').ok, false);
  }
});

test('the panel starts collapsed at the quick-bar size and follows Figma themes', () => {
  const options = setup().uiOptions();
  assert.equal(options.width, QUICK_SIZE.width);
  assert.equal(options.height, QUICK_SIZE.height);
  assert.equal(options.themeColors, true);
  // #84：收起总高固定为工具条 48px + 常驻状态提示条 24px = 72px，不留区间。
  assert.equal(QUICK_SIZE.height, 72, '收起总高应为工具条 48px + 状态提示条 24px');
});

// ---- 抠图快捷条（#78）：同一个窗口在快捷条与完整面板之间开合 ----

test('展开与收起只改同一个窗口的尺寸，且不调用 reposition', async () => {
  const env = setup();
  await ready(env);

  await env.figma.ui.onmessage({ type: 'panel-expand' });
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), PANEL_SIZE);
  assert.equal(env.uiPositions.length, 0);
  // 开合只是界面动作：不开始处理、不建图层。
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.created.length, 0);

  await env.figma.ui.onmessage({ type: 'panel-collapse' });
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), QUICK_SIZE);
  assert.equal(env.uiPositions.length, 0);
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
});

test('宿主没有可用窗口位置时也从不读取，只换尺寸', async () => {
  const env = setup({ positionError: true });
  await ready(env);

  await env.figma.ui.onmessage({ type: 'panel-expand' });
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), PANEL_SIZE);
  assert.equal(env.uiPositions.length, 0);

  await env.figma.ui.onmessage({ type: 'panel-collapse' });
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), QUICK_SIZE);
  assert.equal(env.uiPositions.length, 0);
});

// ---- 手动裁切（#74）：完整图片 + 四条边距 → 右侧独立结果图层 ----

async function startCrop(env, crop, options = {}) {
  const preview = await ready(env);
  const ids = options.sourceIds ?? (preview.source ? [preview.source.id] : []);
  await env.figma.ui.onmessage({
    type: 'start', sourceIds: ids, ...(ids.length === 1 ? { sourceId: ids[0] } : {}),
    mode: 'crop', crop
  });
  await flush();
  return { preview, process: latest(env, 'process'), failure: latest(env, 'done') };
}

test('裁切 mode hands the locked source bytes, margins and keep-size choice to the UI', async () => {
  const env = setup();
  const { process } = await startCrop(env, { left: 100, right: 20, top: 50, bottom: 30, keepSize: false });
  assert.ok(process, 'crop must hand the source bytes to the UI');
  assert.equal(process.mode, 'crop');
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));
  assert.deepEqual({ ...process.crop }, { left: 100, right: 20, top: 50, bottom: 30, keepSize: false });
  assert.equal(process.source.imageWidth, 1280);
  assert.equal(process.source.imageHeight, 720);
});

test('裁切 creates a page-level result right of the source at kept size and relative position', async () => {
  const env = setup();
  const { process } = await startCrop(env, { left: 100, right: 20, top: 50, bottom: 30 });
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1160, height: 640, offsetX: 100, offsetY: 50, bytes: RESULT_BYTES
  });
  await flush();

  const result = env.created[0];
  assert.ok(result);
  assert.equal(result.parent, env.page);
  assert.equal(result.width, 1160);
  assert.equal(result.height, 640);
  assert.equal(result.name, '按钮底图 裁切');
  assert.equal(result.x, 632 + 100);
  assert.equal(result.y, 80 + 50);
  assert.equal(result.getPluginData('myfigma.matting'), 'result');
  // 输入图层、容器与选区都不改。
  assert.equal(env.source.removed, false);
  assert.equal(env.source.parent, env.frame);
  assert.equal(env.source.fills[0].imageHash, 'image-0');
  assert.deepEqual(env.page.selection, [env.source]);
  const done = latest(env, 'done');
  assert.equal(done.ok, true);
  assert.match(done.message, /裁切/);
});

test('裁切保留原尺寸时按完整图片宽高回贴，偏移为零', async () => {
  const env = setup();
  const { process } = await startCrop(env, { left: 100, right: 20, top: 50, bottom: 30, keepSize: true });
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1280, height: 720, offsetX: 0, offsetY: 0, bytes: RESULT_BYTES
  });
  await flush();
  const result = env.created[0];
  assert.equal(result.width, 1280);
  assert.equal(result.height, 720);
  assert.equal(result.x, 632);
  assert.equal(result.y, 80);
});

test('裁切 rejects invalid margins before dispatching any work', async () => {
  const cases = [
    { left: 0, right: 1280, top: 0, bottom: 0 },
    { left: 0, right: 0, top: 0, bottom: 720 },
    { left: -1, right: 0, top: 0, bottom: 0 },
    { left: 0.5, right: 0, top: 0, bottom: 0 },
    { left: 0, right: 0, top: 0, bottom: 0, keepSize: 'yes' },
    { left: 0, right: 0, top: 0 },
    { left: 0, right: 0, top: 0, bottom: 0 }
  ];
  for (const crop of cases) {
    const env = setup();
    const { process, failure } = await startCrop(env, crop);
    assert.equal(process, undefined, JSON.stringify(crop));
    assert.equal(failure.ok, false);
    assert.match(failure.message, /裁切/);
    assert.equal(env.created.length, 0);
  }
});

test('裁切 handles exactly one directly selected image layer', async () => {
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const env = setup({ nodes: [first, second], imageTable: batchImages() });
  const { process, failure } = await startCrop(env, { left: 10, right: 10, top: 10, bottom: 10 });
  assert.equal(process, undefined);
  assert.equal(failure.ok, false);
  assert.match(failure.message, /一张/);
  assert.equal(env.created.length, 0);
});

test('裁切 rejects a result outside the cropped source rectangle', async () => {
  const env = setup();
  const { process } = await startCrop(env, { left: 100, right: 0, top: 0, bottom: 0 });
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1200, height: 720, offsetX: 100, offsetY: 0, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.equal(latest(env, 'done').ok, false);
});

test('a page switch rejects a late 裁切 result', async () => {
  const env = setup();
  const { process } = await startCrop(env, { left: 10, right: 10, top: 10, bottom: 10 });
  env.figma.currentPage = makePage('page-1');
  env.events.currentpagechange();
  await flush();
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1260, height: 700, offsetX: 10, offsetY: 10, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);
  assert.match(latest(env, 'done').message, /页面/);
});

test('裁切 regenerate appends below the previous shifted result instead of covering it', async () => {
  const env = setup();
  const first = await startCrop(env, { left: 100, right: 20, top: 50, bottom: 30 });
  await env.figma.ui.onmessage({
    type: 'result', token: first.process.token, itemToken: first.process.itemToken,
    width: 1160, height: 640, offsetX: 100, offsetY: 50, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  const old = env.created[0];

  const second = await startCrop(env, { left: 100, right: 20, top: 50, bottom: 30 });
  await env.figma.ui.onmessage({
    type: 'result', token: second.process.token, itemToken: second.process.itemToken,
    width: 1160, height: 640, offsetX: 100, offsetY: 50, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 2);
  const recent = env.created[1];
  assert.equal(recent.x, old.x);
  assert.ok(recent.y >= old.y + old.height + 40, `new crop must sit below the old one, got ${recent.y}`);
});

// ---- 抠图快捷条（#78）：大图编辑期间不因开合请求改变窗口 ----

test('大图编辑期间的开合请求不改变窗口，退出仍回到完整面板', async () => {
  const env = setup({ imageSize: { width: 17, height: 17 } });
  const { editor } = await openEditor(env);
  assert.deepEqual(env.uiSizes.at(-1), { width: 720, height: 720 });
  const sizesBefore = env.uiSizes.length;

  await env.figma.ui.onmessage({ type: 'panel-collapse' });
  await flush();
  assert.equal(env.uiSizes.length, sizesBefore);
  assert.deepEqual(env.uiSizes.at(-1), { width: 720, height: 720 });

  await env.figma.ui.onmessage({ type: 'editor-close', token: editor.token });
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), { width: PANEL_SIZE.width, height: PANEL_SIZE.height });
});

// ---- 抠图工具条（#83）：方式菜单、方式偏好与菜单加高协议全部移除 ----

test('主线程不再处理方式偏好与方式菜单协议，窗口几何仍只 resize（#83）', async () => {
  const env = setup({ uiPosition: { x: 120, y: 300 } });
  const options = env.uiOptions();
  assert.equal(options.width, QUICK_SIZE.width);
  assert.equal(options.height, QUICK_SIZE.height, '收起状态从快捷条尺寸启动');
  assert.equal(options.themeColors, true);

  // 旧协议（#79／#77）：一律忽略，不回包、不读也不写 clientStorage、不改窗口尺寸。
  const sizesBefore = env.uiSizes.length;
  for (const message of [
    { type: 'matting-mode-load', requestId: 1 },
    { type: 'matting-mode-save', requestId: 2, mode: 'effect' },
    { type: 'mode-menu-open', height: 180 },
    { type: 'mode-menu-close' }
  ]) {
    await env.figma.ui.onmessage(message);
    await flush();
  }
  assert.equal(env.messages.filter(entry => entry.type === 'matting-mode').length, 0);
  assert.equal(env.uiSizes.length, sizesBefore, '工具条不再请求窗口加高');
  assert.equal(env.storage.size, 0, '不再写入“当前方式”偏好');
  assert.equal(env.uiPositions.length, 0);

  // 开合仍只 resize：高度在 440 × 72（工具条 48 + 状态条 24）与 440 × 624 之间切换，从不调用 reposition。
  await env.figma.ui.onmessage({ type: 'panel-expand' });
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), PANEL_SIZE);
  assert.equal(env.uiPositions.length, 0);
  await env.figma.ui.onmessage({ type: 'panel-collapse' });
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), QUICK_SIZE);
  assert.equal(env.uiPositions.length, 0);

  // 运行仍能照常开始：移除偏好不影响既有抠图路径。
  const { process } = await start(env, 'white-bg');
  assert.ok(process);
  assert.equal(process.mode, 'white-bg');
});

// ---- 大图裁切（#81）：会话固定输入图层、退出恢复视图、草稿键与晚到回执 ----

async function openCrop(env, options = {}) {
  const preview = await ready(env);
  if (options.fromPanel) {
    await env.figma.ui.onmessage({ type: 'panel-expand' });
    await flush();
  }
  await env.figma.ui.onmessage({
    type: 'crop-open',
    sourceId: options.sourceId === undefined
      ? (preview.source ? preview.source.id : undefined)
      : options.sourceId
  });
  await flush();
  return { preview, session: latest(env, 'crop-ready'), failure: latest(env, 'crop-open-failed') };
}

/** 大图裁切生成：主线程派发一项 crop 批次，UI 处理后回传结果。 */
async function generateCropInView(env, session, crop = { left: 100, right: 20, top: 50, bottom: 30 }) {
  await env.figma.ui.onmessage({
    type: 'crop-generate', token: session.token, crop: { ...crop, keepSize: false }
  });
  await flush();
  return env.messages.filter(message => message.type === 'process').at(-1);
}

test('大图裁切：crop-open 固定当前唯一图片并放大同一窗口（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 } });
  const preview = await ready(env);
  const { session } = await openCrop(env);

  assert.ok(session, '成功打开后要把会话令牌、源图与字节交回 UI');
  assert.equal(typeof session.token, 'number');
  assert.equal(session.source.id, preview.source.id);
  assert.equal(session.source.name, '按钮底图');
  assert.deepEqual(Array.from(session.bytes), Array.from(SOURCE_BYTES));
  // 草稿键 = 页版本 + 页 id + 图层 id + 图片哈希。
  assert.equal(session.draftKey, '0:page-0:source-0:image-0');
  // 从快捷条进入：退出时回到快捷条。
  assert.equal(session.view, 'quick');
  // 只放大同一个窗口，不调用 reposition；不开始处理或建图层。
  assert.deepEqual(env.uiSizes.at(-1), EDITOR_SIZE);
  assert.equal(env.uiPositions.length, 0);
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.created.length, 0);
});

test('大图裁切：不是恰好一张有效图片时不建会话、不放大窗口（#81）', async () => {
  // 多选。
  const first = imageNode('source-a', '光效底图', 120, 80, 'image-a');
  const second = imageNode('source-b', '按钮底图', 700, 300, 'image-b');
  const multi = setup({ nodes: [first, second], imageTable: batchImages() });
  const multiOpen = await openCrop(multi);
  assert.equal(multiOpen.session, undefined);
  assert.match(multiOpen.failure.message, /一张/);
  assert.equal(multi.uiSizes.length, 0);

  // 选区已变化（传入的 id 不在当前选区里）。
  const stale = setup({ imageSize: { width: 1280, height: 720 } });
  const staleOpen = await openCrop(stale, { sourceId: 'other-node' });
  assert.equal(staleOpen.session, undefined);
  assert.match(staleOpen.failure.message, /选择/);
  assert.equal(stale.uiSizes.length, 0);

  // 空选区。
  const empty = setup({ selection: [] });
  const emptyOpen = await openCrop(empty);
  assert.equal(emptyOpen.session, undefined);
  assert.equal(empty.uiSizes.length, 0);
});

test('大图裁切：生成按打开时固定的图层走现有裁切写回，且留在大图（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 } });
  const { session } = await openCrop(env);

  // 同页改选另一张图：会话不换图（结果仍写到打开时那张的右侧）。
  const other = makeNode({ id: 'other', name: '另一张底图', x: 700, y: 300 });
  env.page.appendChild(other);
  env.page.selection = [other];
  env.events.selectionchange();
  await flush();

  const process = await generateCropInView(env, session);
  assert.ok(process, '生成要把会话固定的源图字节与边距交给 UI');
  assert.equal(process.mode, 'crop');
  assert.deepEqual({ ...process.crop }, { left: 100, right: 20, top: 50, bottom: 30, keepSize: false });
  assert.equal(process.source.id, 'source-0');
  assert.deepEqual(Array.from(process.bytes), Array.from(SOURCE_BYTES));

  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 1160, height: 640, offsetX: 100, offsetY: 50, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 1);
  const created = env.created[0];
  assert.equal(created.name, '按钮底图 裁切');
  assert.equal(created.getPluginData('myfigma.matting'), 'result');
  // 输入图层的页坐标 x=120、宽 472 → 结果列 632；y 取原图顶边 80 + 偏移。
  assert.equal(created.x, 632 + 100);
  assert.equal(created.y, 80 + 50);
  assert.equal(env.source.fills[0].imageHash, 'image-0');
  // 生成后不关会话、不恢复小窗：可以继续微调再生成。
  assert.equal(latest(env, 'crop-closed'), undefined);
  assert.deepEqual(env.uiSizes.at(-1), EDITOR_SIZE);
});

test('大图裁切：收起不写图层，恢复进入前的尺寸且不调用 reposition（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 }, uiPosition: { x: 240, y: 130 } });
  const { session } = await openCrop(env);
  await env.figma.ui.onmessage({ type: 'crop-close', token: session.token });
  await flush();

  assert.equal(env.created.length, 0);
  assert.equal(env.images.length, 0);
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.deepEqual(env.uiSizes.at(-1), QUICK_SIZE);
  assert.equal(env.uiPositions.length, 0);
  const closed = latest(env, 'crop-closed');
  assert.equal(closed.cancelled, true);
  assert.equal(closed.view, 'quick');
  assert.match(closed.message, /收起|未生成/);
});

test('大图裁切：从面板进入时退出回到完整面板，toQuick 直接回快捷条（#81）', async () => {
  const panel = setup({ imageSize: { width: 1280, height: 720 } });
  const { session } = await openCrop(panel, { fromPanel: true });
  assert.equal(session.view, 'panel');
  await panel.figma.ui.onmessage({ type: 'crop-close', token: session.token });
  await flush();
  assert.deepEqual(panel.uiSizes.at(-1), PANEL_SIZE);
  assert.equal(latest(panel, 'crop-closed').view, 'panel');

  // 从面板进入但在大图里直接转去快捷执行：先回快捷条。
  const quick = setup({ imageSize: { width: 1280, height: 720 } });
  const opened = await openCrop(quick, { fromPanel: true });
  await quick.figma.ui.onmessage({ type: 'crop-close', token: opened.session.token, toQuick: true });
  await flush();
  assert.deepEqual(quick.uiSizes.at(-1), QUICK_SIZE);
  assert.equal(latest(quick, 'crop-closed').view, 'quick');
});

test('大图裁切：切页作废会话、拒绝晚到生成并恢复小窗（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 } });
  const { session } = await openCrop(env);

  env.figma.currentPage = makePage('page-1');
  env.events.currentpagechange();
  await flush();
  assert.deepEqual(env.uiSizes.at(-1), QUICK_SIZE);
  assert.match(latest(env, 'crop-closed').message, /页面/);

  // 晚到的生成回执被拒绝，且不会开始像素处理或建图层。
  await env.figma.ui.onmessage({
    type: 'crop-generate', token: session.token, crop: { left: 10, right: 10, top: 10, bottom: 10 }
  });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.created.length, 0);
  assert.match(latest(env, 'crop-generate-failed').message, /失效/);
});

test('大图裁切：会话 token 不匹配的生成被拒绝，不派发像素处理（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 } });
  await openCrop(env);
  await env.figma.ui.onmessage({
    type: 'crop-generate', token: 999, crop: { left: 10, right: 10, top: 10, bottom: 10 }
  });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.created.length, 0);
  assert.match(latest(env, 'crop-generate-failed').message, /失效/);
});

test('大图裁切：非法边距留在大图里报错，会话仍在（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 } });
  const { session } = await openCrop(env);
  await env.figma.ui.onmessage({
    type: 'crop-generate', token: session.token, crop: { left: 0, right: 0, top: 0, bottom: 0 }
  });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.match(latest(env, 'crop-generate-failed').message, /裁切/);
  assert.equal(latest(env, 'crop-closed'), undefined);

  // 改正边距后仍可生成。
  const process = await generateCropInView(env, session, { left: 10, right: 10, top: 10, bottom: 10 });
  assert.ok(process);
});

test('大图裁切：源图被替换时作废会话，不写图层（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 } });
  const { session } = await openCrop(env);
  env.source.fills = [{ type: 'IMAGE', imageHash: 'image-1', scaleMode: 'FILL' }];
  await env.figma.ui.onmessage({
    type: 'crop-generate', token: session.token, crop: { left: 10, right: 10, top: 10, bottom: 10 }
  });
  await flush();
  assert.equal(env.messages.filter(message => message.type === 'process').length, 0);
  assert.equal(env.created.length, 0);
  assert.match(latest(env, 'crop-closed').message, /填充/);
  assert.deepEqual(env.uiSizes.at(-1), QUICK_SIZE);
});

test('大图裁切：处理中不开会话；开始新任务时收起会话且不写裁切（#81）', async () => {
  const env = setup({ imageSize: { width: 1280, height: 720 } });
  await start(env, 'black');
  const { session, failure } = await openCrop(env);
  assert.equal(session, undefined);
  assert.match(failure.message, /处理/);
  assert.equal(env.uiSizes.length, 0);

  // 会话开着时开始新处理：先收起裁切会话，再按当前选区跑新任务。
  const second = setup({ imageSize: { width: 1280, height: 720 } });
  const opened = await openCrop(second);
  await second.figma.ui.onmessage({
    type: 'start', sourceId: 'source-0', mode: 'white-bg'
  });
  await flush();
  assert.deepEqual(second.uiSizes.at(-1), QUICK_SIZE);
  assert.equal(latest(second, 'crop-closed').cancelled, true);
  const process = second.messages.filter(message => message.type === 'process').at(-1);
  assert.equal(process.mode, 'white-bg');
  assert.equal(second.messages.filter(message => message.type === 'process' && message.mode === 'crop').length, 0);
  assert.equal(opened.session.token, latest(second, 'crop-closed').token);
});

test('紧凑面板高度只在展开时接收，校验类型并夹取范围，不移动窗口', async () => {
  const env = setup();
  await env.figma.ui.onmessage({ type: 'panel-resize', height: 300 });
  assert.equal(env.uiSizes.length, 0);
  await env.figma.ui.onmessage({ type: 'panel-expand' });
  for (const height of [undefined, null, '300', NaN, Infinity, -Infinity]) {
    await env.figma.ui.onmessage({ type: 'panel-resize', height });
  }
  assert.equal(env.uiSizes.length, 1);
  for (const [height, expected] of [[210.6, 211], [1, 200], [99999, 624], [300, 300]]) {
    await env.figma.ui.onmessage({ type: 'panel-resize', height });
    assert.deepEqual(env.uiSizes.at(-1), { width: 440, height: expected });
  }
  const count = env.uiSizes.length;
  await env.figma.ui.onmessage({ type: 'panel-resize', height: 300 });
  assert.equal(env.uiSizes.length, count);
  await env.figma.ui.onmessage({ type: 'panel-collapse' });
  await env.figma.ui.onmessage({ type: 'panel-resize', height: 500 });
  assert.deepEqual(env.uiSizes.at(-1), QUICK_SIZE);
  await env.figma.ui.onmessage({ type: 'panel-expand' });
  assert.deepEqual(env.uiSizes.at(-1), { width: 440, height: 300 });
  assert.equal(env.uiPositions.length, 0);
});

test('两种大图忽略迟到的面板高度请求，退出恢复进入前的紧凑高度', async () => {
  for (const type of ['editor', 'crop']) {
    const env = setup({ imageSize: { width: 17, height: 17 } });
    const preview = await ready(env);
    await env.figma.ui.onmessage({ type: 'panel-expand' });
    await env.figma.ui.onmessage({ type: 'panel-resize', height: 312 });
    await env.figma.ui.onmessage({ type: type + '-open', sourceId: preview.source.id });
    await flush();
    const opened = latest(env, type + '-ready');
    assert.ok(opened);
    assert.deepEqual(env.uiSizes.at(-1), EDITOR_SIZE);
    const count = env.uiSizes.length;
    await env.figma.ui.onmessage({ type: 'panel-resize', height: 200 });
    assert.equal(env.uiSizes.length, count);
    await env.figma.ui.onmessage({ type: type + '-close', token: opened.token });
    await flush();
    assert.deepEqual(env.uiSizes.at(-1), { width: 440, height: 312 });
    assert.equal(env.uiPositions.length, 0);
  }
});

test('无 pluginId 宿主下回退 sharedPluginData 写入与识别结果列', async () => {
  const existing = withPluginData({
    type: 'RECTANGLE', id: 'old-result', name: '旧结果', width: 200, height: 150, x: 632, y: 80,
    absoluteBoundingBox: { x: 632, y: 80, width: 200, height: 150 },
    absoluteTransform: [[1, 0, 632], [0, 1, 80]]
  });
  existing.getPluginData = () => { throw new Error('Can only be called from a plugin with an id'); };
  existing.setSharedPluginData('myfigma_matting', 'role', 'result');

  const env = setup({ pageChildren: [existing] });
  const createRect = env.figma.createRectangle;
  env.figma.createRectangle = () => {
    const rect = createRect();
    rect.getPluginData = () => { throw new Error('Can only be called from a plugin with an id'); };
    rect.setPluginData = () => { throw new Error('Can only be called from a plugin with an id'); };
    return rect;
  };

  await start(env, 'white-bg');
  const process = latest(env, 'process');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, itemToken: process.itemToken,
    width: 100, height: 80, bytes: RESULT_BYTES
  });
  await flush();

  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].getSharedPluginData('myfigma_matting', 'role'), 'result');
  assert.equal(env.created[0].y, 80 + 150 + 40);
});

test('figma.command === hollow 时 ui-ready 后直达 720×720 镂空编辑器，非法选区报错不放大', async () => {
  const single = setup({ command: 'hollow', imageSize: { width: 17, height: 17 } });
  await single.figma.ui.onmessage({ type: 'ui-ready' });
  await flush();
  const opened = latest(single, 'editor-ready');
  assert.ok(opened, '单张图片应直接进入 editor-ready');
  assert.deepEqual(single.uiSizes.at(-1), EDITOR_SIZE);

  // 重复 ui-ready 不应再次触发自动进入
  const sizeCount = single.uiSizes.length;
  await single.figma.ui.onmessage({ type: 'ui-ready' });
  await flush();
  assert.equal(single.uiSizes.length, sizeCount);

  // 多选或空选：报 editor-open-failed 且不放大窗口
  const multi = setup({
    command: 'hollow',
    nodes: [imageNode('a', 'A', 0, 0, 'image-a'), imageNode('b', 'B', 500, 0, 'image-b')],
    imageTable: batchImages()
  });
  await multi.figma.ui.onmessage({ type: 'ui-ready' });
  await flush();
  assert.equal(latest(multi, 'editor-ready'), undefined);
  assert.match(latest(multi, 'editor-open-failed').message, /恰好选中一张图片/);
  assert.equal(multi.uiSizes.length, 0);
});
