const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { builtPath } = require('./built-plugin.cjs');

const SOURCE_BYTES = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
const RESULT_BYTES = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);

function makePage(id, children = []) {
  return {
    type: 'PAGE', id, async loadAsync() {}, selection: [], children,
    appendChild(node) { node.parent = this; this.children.push(node); }
  };
}

function makeNode(overrides = {}) {
  return {
    type: 'RECTANGLE', id: 'source-0', name: '按钮底图', width: 472, height: 606,
    x: 20, y: 30, removed: false,
    fills: [{ type: 'IMAGE', imageHash: 'image-0', scaleMode: 'FILL' }],
    absoluteBoundingBox: { x: 120, y: 80, width: 472, height: 606 },
    absoluteTransform: [[1, 0, 120], [0, 1, 80]],
    remove() { this.removed = true; },
    ...overrides
  };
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
  const source = makeNode(options.source);
  const frame = { type: 'FRAME', id: 'frame-0', layoutMode: 'NONE', children: [source],
    absoluteBoundingBox: { x: 100, y: 50, width: 800, height: 900 },
    absoluteTransform: [[1, 0, 100], [0, 1, 50]], appendChild(node) { node.parent = this; this.children.push(node); } };
  source.parent = frame;
  const page = makePage('page-0', [frame]);
  frame.parent = page;
  page.selection = options.selection ?? [source];
  const figma = {
    root: { type: 'DOCUMENT' },
    currentPage: page,
    showUI() {},
    on(name, handler) { events[name] = handler; },
    ui: { postMessage(message) { messages.push(message); }, onmessage: null },
    notify(text) { notices.push(text); },
    clientStorage: {
      async getAsync(key) { return storage.get(key); },
      async setAsync(key, value) { storage.set(key, value); },
      async deleteAsync(key) { storage.delete(key); }
    },
    viewport: { scrollAndZoomIntoView(nodes) { scrolled.push(...nodes); } },
    async getNodeByIdAsync(id) { return id === source.id && !source.removed ? source : null; },
    getImageByHash(hash) {
      if (hash !== 'image-0') return null;
      return {
        async getBytesAsync() { return options.bytes ?? SOURCE_BYTES; },
        async getSizeAsync() { return options.imageSize ?? { width: 1280, height: 720 }; }
      };
    },
    createRectangle() {
      const rect = {
        type: 'RECTANGLE', id: `result-${rectangles.length}`, name: '', removed: false,
        width: 100, height: 100, x: 0, y: 0, fills: [],
        resize(width, height) { this.width = width; this.height = height; },
        remove() { this.removed = true; }
      };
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
  return { figma, source, frame, page, messages, notices, created, rectangles, images, scrolled, events, storage };
}

async function flush() {
  for (let index = 0; index < 8; index += 1) await new Promise(resolve => setImmediate(resolve));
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

test('selecting more than one layer is rejected because this version handles one image', async () => {
  const env = setup({ selection: [makeNode(), makeNode({ id: 'source-1' })] });
  const preview = await ready(env);
  assert.equal(preview.state, 'unsupported');
  assert.equal(preview.reason, 'multiple');
  assert.match(preview.message, /一张/);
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
  assert.equal(env.page.selection.length, 1);
  assert.equal(env.page.selection[0], result);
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

test('a result that does not match the source pixel size is rejected', async () => {
  const env = setup();
  const { process } = await start(env, 'black');
  await env.figma.ui.onmessage({
    type: 'result', token: process.token, width: 640, height: 360, bytes: RESULT_BYTES
  });
  await flush();
  assert.equal(env.created.length, 0);
  const done = env.messages.filter(message => message.type === 'done').at(-1);
  assert.equal(done.ok, false);
  assert.match(done.message, /尺寸/);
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
