const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const { builtPath, panelFrameStyle } = require('../built-plugin.cjs');

const TRUSTED = 'https://www.figma.com';
const HELPER = 'http://localhost:38474';
const TOKEN = 'a'.repeat(64);

// 2×2 透明 PNG：助手成功返回的最小图片，尺寸必须与源图一致。
const RESULT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAC0lEQVR4nGNgQAcAABIAAXfx+gAAAAAASUVORK5CYII=',
  'base64'
);

const SOURCE_PIXELS = [[0, 0, 0, 255], [255, 51, 51, 255], [128, 0, 0, 255], [10, 20, 30, 255]];

function hostBody(origin, options = {}) {
  const batchPlan = options.batchPlan ? JSON.stringify(options.batchPlan) : 'null';
  const storedPairing = options.storedPairing ? JSON.stringify(options.storedPairing) : 'null';
  return '<iframe title="bridge" src="' + origin + '/matting-smart-bridge.html" ' +
    'style="' + panelFrameStyle.replace('height:624px', 'height:72px') + '"></iframe>' +
    '<script>' +
    'window.panelHeight = 200; window.panelExpanded = false;' +
    'window.resizeView = function (width, height) {' +
    '  frames[0].frameElement.style.width = width + "px"; frames[0].frameElement.style.height = height + "px";' +
    '  var iframe = frames[0].document.querySelector("iframe"); iframe.style.width = width + "px"; iframe.style.height = height + "px";' +
    '};' +
    'window.startMessages = [];' +
    'window.results = [];' +
    'window.lastStartIds = null;' +
    'window.batchPlan = ' + batchPlan + ';' +
    'window.batchToken = 0;' +
    'window.batchIndex = 0;' +
    'window.resultCount = 0;' +
    'window.batchResults = [];' +
    'window.sourceBytes = null;' +
    'window.pairingStorage = ' + storedPairing + ';' +
    'window.pluginMessages = [];' +
    'window.postToUI = function (msg) { frames[0].frames[0].postMessage({ pluginMessage: msg }, "*"); };' +
    'window.replyToUI = function (msg) { frames[0].frames[0].postMessage({ pluginMessage: msg }, "*"); };' +
    'window.makeSourcePng = async function () {' +
    '  var canvas = document.createElement("canvas");' +
    '  canvas.width = 2; canvas.height = 2;' +
    '  var context = canvas.getContext("2d");' +
    '  var image = context.createImageData(2, 2);' +
    '  image.data.set(' + JSON.stringify(SOURCE_PIXELS.flat()) + ');' +
    '  context.putImageData(image, 0, 0);' +
    '  var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/png"); });' +
    '  return new Uint8Array(await blob.arrayBuffer());' +
    '};' +
    'window.sendNextItem = function () {' +
    '  var plan = window.batchPlan;' +
    '  if (!plan) return;' +
    '  if (window.batchIndex >= plan.items.length) {' +
    '    window.postToUI({ type: "batch-done", token: window.batchToken, total: plan.total,' +
    '      succeeded: plan.items.length, skippedCount: 0, failedCount: 0, processed: plan.total,' +
    '      message: "本批 " + plan.total + " 个对象，已处理 " + plan.total + " 个：成功 " + plan.items.length +' +
    '        " 张。原图与已有结果未修改。" });' +
    '    return;' +
    '  }' +
    '  var index = window.batchIndex;' +
    '  var item = plan.items[index];' +
    '  window.batchIndex += 1;' +
    '  window.postToUI({ type: "process", token: window.batchToken, itemToken: 100 + index, itemIndex: index,' +
    '    total: plan.total, mode: "smart", source: { id: item.id, name: item.name,' +
    '      layerWidth: 100, layerHeight: 100, imageWidth: 2, imageHeight: 2 },' +
    '    bytes: window.sourceBytes });' +
    '};' +
    'addEventListener("message", function (event) {' +
    '  var msg = event.data && event.data.pluginMessage;' +
    '  if (!msg || event.source !== frames[0]) return;' +
    '  window.pluginMessages.push(msg.type);' +
    '  if (msg.type === "panel-expand" || msg.type === "panel-collapse" || msg.type === "panel-resize") {' +
    '    if (msg.type === "panel-expand") window.panelExpanded = true;' +
    '    if (msg.type === "panel-collapse") window.panelExpanded = false;' +
    '    if (msg.type === "panel-resize") window.panelHeight = Math.max(200, Math.min(624, Math.round(msg.height)));' +
    '    window.resizeView(360, window.panelExpanded ? window.panelHeight : 72); return;' +
    '  }' +
    '  if (msg.type === "start") {' +
    '    window.startMessages.push({ sourceId: msg.sourceId, mode: msg.mode });' +
    '    window.lastStartIds = msg.sourceIds || null;' +
    '    if (window.batchPlan) {' +
    '      window.batchToken = window.startMessages.length;' +
    '      window.batchIndex = 0;' +
    '      window.resultCount = 0;' +
    '      window.postToUI({ type: "batch", token: window.batchToken, mode: "smart", total: window.batchPlan.total,' +
    '        items: window.batchPlan.items.map(function (item, index) {' +
    '          return { index: index, name: item.name, imageWidth: 2, imageHeight: 2 }; }), skipped: [] });' +
    '      window.sendNextItem();' +
    '      return;' +
    '    }' +
    '    window.replyToUI({ type: "process", token: window.startMessages.length, mode: msg.mode,' +
    '      source: { id: "panel-art", name: "光效底图", layerWidth: 100, layerHeight: 100, imageWidth: 2, imageHeight: 2 },' +
    '      bytes: window.sourceBytes });' +
    '  }' +
    '  if (msg.type === "result") window.results.push({ token: msg.token, skipped: !!msg.skipped,' +
    '    reason: msg.reason || "", width: msg.width || 0, height: msg.height || 0,' +
    '    byteLength: msg.bytes ? msg.bytes.length : 0, message: msg.message || "" });' +
    '  if (msg.type === "result" && window.batchPlan) {' +
    '    var index = window.resultCount;' +
    '    window.resultCount += 1;' +
    '    var item = window.batchPlan.items[index];' +
    '    window.postToUI({ type: "done", token: msg.token, itemToken: msg.itemToken, itemIndex: index,' +
    '      total: window.batchPlan.total, outcome: msg.skipped ? "skipped" : "success",' +
    '      ok: !msg.skipped, width: msg.width || 0, height: msg.height || 0,' +
    '      message: msg.skipped ? (msg.message || "已跳过") : ("✅ 已生成「" + item.name + " 智能抠图」，尺寸 2 × 2；原图未修改。") });' +
    '    window.sendNextItem();' +
    '  }' +
    '  if (msg.type === "pairing-load" && msg.requestId) window.replyToUI({ type: "pairing", requestId: msg.requestId, result: window.pairingStorage });' +
    '  if (msg.type === "pairing-save" && msg.requestId) {' +
    '    window.pairingStorage = msg.pairing || null;' +
    '    window.replyToUI({ type: "pairing", requestId: msg.requestId, result: true });' +
    '  }' +
    '  if (msg.type === "pairing-clear" && msg.requestId) {' +
    '    window.pairingStorage = null;' +
    '    window.replyToUI({ type: "pairing", requestId: msg.requestId, result: true });' +
    '  }' +
    '});' +
    '</script>';
}

async function openPanel(page, origin, options = {}) {
  const uiUrl = origin + '/matting-smart-ui.html';
  const bridgeUrl = origin + '/matting-smart-bridge.html';
  const hostUrl = origin + '/matting-smart-host';
  await page.route(uiUrl, async route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: await readFile(builtPath('ui'), 'utf8')
  }));
  await page.route(bridgeUrl, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: '<style>body{margin:0;overflow:hidden}iframe{display:block}</style>' +
      '<iframe title="preview" sandbox="allow-scripts" src="' + uiUrl + '" ' +
      'style="' + panelFrameStyle.replace('height:624px', 'height:72px') + '"></iframe>' +
      '<script>addEventListener("message", function (event) {' +
      '  if (event.source === frames[0] && event.data && event.data.pluginMessage) parent.postMessage(event.data, "*");' +
      '});</script>'
  }));
  await page.route(hostUrl, route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: hostBody(origin, options)
  }));
  await page.goto(hostUrl);
  await page.evaluate(() => window.resizeView(360, 72));
  const ui = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  // 从 #78 起默认收起为快捷条；这里的用例都针对完整面板，先展开。
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.locator('#panel-body')).toBeVisible();
  // 裁边默认开启（#58），开关收在「高级选项」里；这里断言助手返回的整图尺寸，显式关掉。
  await ui.locator('#quick-smart').click();
  await ui.locator('#trim-transparent').uncheck();
  return ui;
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || 'null',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Private-Network': 'true'
  };
}

/** 只截获本机助手；返回捕获到的请求（方法、路径、令牌、请求体）。 */
async function routeHelper(page, handlers) {
  const seen = [];
  await page.route(HELPER + '/**', async route => {
    const request = route.request();
    const origin = request.headers()['origin'] || 'null';
    const url = new URL(request.url());
    seen.push({
      method: request.method(),
      path: url.pathname,
      authorization: request.headers()['authorization'] || '',
      contentType: request.headers()['content-type'] || '',
      body: request.postDataBuffer()
    });
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: corsHeaders(origin), body: '' });
    }
    const handler = handlers[url.pathname];
    if (!handler) {
      return route.fulfill({
        status: 404, headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' }, body: '{}'
      });
    }
    const response = await handler(request);
    return route.fulfill({
      status: response.status,
      headers: {
        ...corsHeaders(origin),
        'Content-Type': response.contentType || 'application/json',
        'Cache-Control': 'no-store'
      },
      body: response.body
    });
  });
  return seen;
}

function healthResponse(state, message) {
  return () => ({
    status: 200,
    body: JSON.stringify({
      protocol: 1, version: '1.0.0',
      engine: {
        state, model: 'isnet',
        modelPath: 'C:\\Users\\tester\\.u2net\\isnet-general-use.onnx',
        message: message || ''
      }
    })
  });
}

async function postSelection(page) {
  await page.evaluate(async () => {
    const bytes = await window.makeSourcePng();
    window.sourceBytes = bytes;
    window.postToUI({
      type: 'selection', state: 'ready',
      source: { id: 'panel-art', name: '光效底图', layerWidth: 100, layerHeight: 100, imageWidth: 2, imageHeight: 2 },
      bytes
    });
  });
}

async function postBatchSelection(page, sources) {
  await page.evaluate(async payload => {
    window.sourceBytes = await window.makeSourcePng();
    window.postToUI({
      type: 'selection', state: 'ready', sources: payload, skipped: [], total: payload.length
    });
  }, sources);
}

async function pair(ui, token = TOKEN) {
  if (await ui.locator('#helper-token').isHidden()) {
    await ui.locator('#helper-panel > summary').click();
  }
  await ui.locator('#helper-token').fill(token);
  await ui.getByRole('button', { name: '配对并连接' }).click();
}

test('pairing then smart matting sends the source to the helper and returns a transparent PNG', async ({ page }) => {
  const seen = await routeHelper(page, {
    '/v1/health': healthResponse('ready'),
    '/v1/matting': () => ({ status: 200, contentType: 'image/png', body: RESULT_PNG })
  });
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);

  await expect(ui.locator('#helper-state')).toHaveText(/未连接/);
  await pair(ui);
  await expect(ui.locator('#helper-state')).toHaveText(/已连接/);
  await expect(ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' })).toBeEnabled();

  await ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' }).click();
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-art', mode: 'smart' }]);
  await expect.poll(() => page.evaluate(() => window.results.length)).toBe(1);

  const results = await page.evaluate(() => window.results);
  expect(results[0]).toMatchObject({ token: 1, skipped: false, width: 2, height: 2 });
  expect(results[0].byteLength).toBeGreaterThan(0);
  await expect(ui.locator('#status')).toContainText('回贴');

  const matting = seen.filter(entry => entry.path === '/v1/matting');
  expect(matting).toHaveLength(1);
  expect(matting[0].method).toBe('POST');
  expect(matting[0].authorization).toBe('Bearer ' + TOKEN);
  expect(matting[0].contentType).toBe('image/png');
  expect(matting[0].body.length).toBeGreaterThan(0);

  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: true,
    message: '✅ 已生成「光效底图 智能抠图」，尺寸 2 × 2，位于原图右侧；原图未修改。'
  }));
  await expect(ui.locator('#status')).toContainText('已生成');
  await expect(ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' })).toBeEnabled();
});

test('a missing model is reported separately and never starts a run', async ({ page }) => {
  await routeHelper(page, {
    '/v1/health': healthResponse('missing-model', '模型文件不存在：C:\\Users\\tester\\.u2net\\isnet-general-use.onnx。助手不会自动下载。')
  });
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  await pair(ui);

  await expect(ui.locator('#helper-state')).toHaveText(/模型缺失/);
  await expect(ui.locator('#helper-message')).toContainText('不会自动下载');
  await expect(ui.locator('#helper-message')).toContainText('isnet-general-use.onnx');

  await ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' }).click();
  await expect(ui.locator('#status')).toContainText('模型缺失');
  await expect.poll(() => page.evaluate(() => window.startMessages)).toEqual([]);
  // 智能不可用不影响特效抠图：选区就绪时两个特效按钮仍可用。
  await expect(ui.locator('#run-black')).toBeEnabled();
  await expect(ui.locator('#run-white')).toBeEnabled();
});

test('an offline helper is actionable and still leaves effect matting usable', async ({ page }) => {
  await page.route(HELPER + '/**', route => route.abort('connectionrefused'));
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  await pair(ui);

  await expect(ui.locator('#helper-state')).toHaveText(/未连接/);
  await expect(ui.locator('#helper-message')).toContainText('启动');

  await ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' }).click();
  await expect(ui.locator('#status')).toContainText('未连接');
  await expect.poll(() => page.evaluate(() => window.startMessages)).toEqual([]);
  await expect(ui.locator('#run-black')).toBeEnabled();
});

test('a skipped helper result shows the reason and never posts image bytes', async ({ page }) => {
  await routeHelper(page, {
    '/v1/health': healthResponse('ready'),
    '/v1/matting': () => ({
      status: 200,
      body: JSON.stringify({
        status: 'skipped', reason: 'existing-alpha',
        message: '源图已有透明区域（alpha<10 的像素占比 ≥5%），按原工具规则跳过，未生成结果。'
      })
    })
  });
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  await pair(ui);
  await ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' }).click();

  await expect.poll(() => page.evaluate(() => window.results.length)).toBe(1);
  const results = await page.evaluate(() => window.results);
  expect(results[0]).toMatchObject({ skipped: true, reason: 'existing-alpha', byteLength: 0 });
  await expect(ui.locator('#status')).toContainText('跳过');
  await expect(ui.locator('#status')).toContainText('透明');
});

test('a bad token is reported as a pairing failure with a recovery hint', async ({ page }) => {
  await routeHelper(page, {
    '/v1/health': () => ({
      status: 401,
      body: JSON.stringify({ error: { code: 'unauthorized', message: '请使用本机配对令牌。' } })
    })
  });
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  await pair(ui);

  await expect(ui.locator('#helper-state')).toHaveText(/配对失败/);
  await expect(ui.locator('#helper-message')).toContainText('令牌');
  await expect(ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' })).toBeEnabled();
});

test('forgetting the pairing removes it and disables smart until paired again', async ({ page }) => {
  await routeHelper(page, { '/v1/health': healthResponse('ready') });
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  await pair(ui);
  await expect(ui.locator('#helper-state')).toHaveText(/已连接/);

  await ui.getByRole('button', { name: '忘记配对' }).click();
  await expect(ui.locator('#helper-state')).toHaveText(/未连接/);
  await ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' }).click();
  await expect(ui.locator('#status')).toContainText('配对');
  await expect.poll(() => page.evaluate(() => window.startMessages)).toEqual([]);
});

test('a smart batch sends every selected image to the local helper and reports batch progress', async ({ page }) => {
  const seen = await routeHelper(page, {
    '/v1/health': healthResponse('ready'),
    '/v1/matting': () => ({ status: 200, contentType: 'image/png', body: RESULT_PNG })
  });
  const plan = {
    total: 2,
    items: [{ id: 'panel-art', name: '光效底图' }, { id: 'btn-art', name: '按钮底图' }]
  };
  const ui = await openPanel(page, TRUSTED, { batchPlan: plan });
  await postBatchSelection(page, [
    { id: 'panel-art', name: '光效底图', layerWidth: 100, layerHeight: 100, imageWidth: 2, imageHeight: 2 },
    { id: 'btn-art', name: '按钮底图', layerWidth: 100, layerHeight: 100, imageWidth: 2, imageHeight: 2 }
  ]);
  await pair(ui);
  await expect(ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' })).toBeEnabled();

  await ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' }).click();
  await expect.poll(() => page.evaluate(() => window.results.length)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.lastStartIds)).toEqual(['panel-art', 'btn-art']);

  const matting = seen.filter(entry => entry.path === '/v1/matting');
  expect(matting).toHaveLength(2);
  expect(matting.every(entry => entry.authorization === 'Bearer ' + TOKEN)).toBe(true);
  expect(matting.every(entry => entry.contentType === 'image/png' && entry.body.length > 0)).toBe(true);

  const results = await page.evaluate(() => window.results);
  expect(results).toHaveLength(2);
  expect(results.every(entry => entry.width === 2 && entry.height === 2 && entry.byteLength > 0)).toBe(true);

  await expect(ui.locator('#batch-progress')).toHaveText('已处理 2 / 2');
  await expect(ui.locator('#batch-counts')).toHaveText('成功 2 · 跳过 0 · 失败 0');
  await expect(ui.locator('#batch-summary')).toContainText('成功 2 张');
  await expect(ui.locator('#batch-list .batch-row.success')).toHaveCount(2);
  await expect(ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' })).toBeEnabled();
});

// #57：没有已保存配对时自动认领并写入 clientStorage，不需要手动粘贴令牌。
test('with no saved pairing the panel claims a token automatically, shows 连接中 then 已连接', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  const seen = await routeHelper(page, {
    // 稍晚返回，才能观察到「连接中…」状态。
    '/v1/claim': async () => {
      await new Promise(resolve => setTimeout(resolve, 400));
      return { status: 200, body: JSON.stringify({ token: TOKEN }) };
    },
    '/v1/health': healthResponse('ready')
  });
  const ui = await openPanel(page, TRUSTED);
  await expect(ui.locator('#helper-state')).toHaveText(/连接中/);
  await expect(ui.locator('#helper-state')).toHaveText(/已连接/);

  expect(await page.evaluate(() => window.pairingStorage))
    .toEqual({ schemaVersion: 1, address: HELPER, token: TOKEN });
  await expect(ui.locator('#helper-token')).toBeEnabled();
  await expect(ui.locator('#helper-forget')).toBeEnabled();
  expect(await page.evaluate(() => window.pluginMessages.filter(type => type === 'pairing-save')))
    .toHaveLength(1);

  const claims = seen.filter(entry => entry.path === '/v1/claim');
  expect(claims).toHaveLength(1);
  expect(claims[0].method).toBe('POST');
  expect(claims[0].authorization).toBe('');
  expect(claims[0].contentType).toBe('');

  // 认领后的令牌照常用于健康检查与智能抠图。
  const health = seen.filter(entry => entry.path === '/v1/health');
  expect(health).toHaveLength(1);
  expect(health[0].authorization).toBe('Bearer ' + TOKEN);
  await postSelection(page);
  await expect(ui.locator('#panel-matting').getByRole('button', { name: '智能抠图' })).toBeEnabled();
  expect(pageErrors).toEqual([]);
});

test('a rejected claim falls back to manual pairing without dialogs or uncaught errors', async ({ page }) => {
  const pageErrors = [];
  const dialogs = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await routeHelper(page, {
    '/v1/claim': () => ({
      status: 403,
      body: JSON.stringify({ error: { code: 'forbidden', message: '自动认领被拒绝：只有本机 Figma 桌面客户端可以认领令牌。' } })
    }),
    '/v1/health': healthResponse('ready')
  });
  const ui = await openPanel(page, TRUSTED);

  await expect(ui.locator('#helper-state')).toHaveText(/未连接/);
  await expect(ui.locator('#helper-token')).toBeHidden();
  await ui.locator('#helper-panel > summary').click();
  await expect(ui.locator('#helper-token')).toBeVisible();
  await expect(ui.locator('#helper-message')).toContainText('自动认领未成功');
  await expect(ui.locator('#helper-message')).toContainText('手动配对');
  await expect(ui.locator('#helper-token')).toBeEnabled();
  await expect(ui.locator('#helper-pair')).toBeEnabled();
  expect(await page.evaluate(() => window.pairingStorage)).toBeNull();
  expect(await page.evaluate(() => window.pluginMessages.filter(type => type === 'pairing-save')))
    .toHaveLength(0);

  // 回退后手动配对仍然可用。
  await pair(ui);
  await expect(ui.locator('#helper-state')).toHaveText(/已连接/);
  expect(await page.evaluate(() => window.pairingStorage))
    .toEqual({ schemaVersion: 1, address: HELPER, token: TOKEN });
  expect(dialogs).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('a saved pairing is used directly and never claimed again', async ({ page }) => {
  const stored = { schemaVersion: 1, address: HELPER, token: TOKEN };
  const seen = await routeHelper(page, {
    '/v1/claim': () => ({ status: 200, body: JSON.stringify({ token: TOKEN }) }),
    '/v1/health': healthResponse('ready')
  });
  const ui = await openPanel(page, TRUSTED, { storedPairing: stored });

  await expect(ui.locator('#helper-state')).toHaveText(/已连接/);
  await page.waitForTimeout(300);
  expect(seen.filter(entry => entry.path === '/v1/claim')).toHaveLength(0);
  expect(await page.evaluate(() => window.pairingStorage)).toEqual(stored);
  expect(await page.evaluate(() => window.pluginMessages.filter(type => type === 'pairing-load')))
    .toHaveLength(1);
  expect(await page.evaluate(() => window.pluginMessages.filter(type => type === 'pairing-save')))
    .toHaveLength(0);
});
test('空令牌配对错误在成功配对后清除，不残留失败详情入口', async ({ page }) => {
  await routeHelper(page, {
    '/v1/claim': () => ({ status: 403, body: JSON.stringify({ error: { code: 'forbidden', message: '需手动配对' } }) }),
    '/v1/health': healthResponse('ready')
  });
  const ui = await openPanel(page, TRUSTED);
  await ui.locator('#helper-panel > summary').click();
  await ui.locator('#helper-pair').click();
  await expect(ui.locator('#quick-status')).toContainText('没有填写配对令牌');
  await expect(ui.locator('#quick-details')).toBeVisible();
  await pair(ui);
  await expect(ui.locator('#helper-state')).toHaveText('已连接');
  await expect(ui.locator('#quick-status')).not.toContainText('没有填写配对令牌');
  await expect(ui.locator('#quick-details')).toBeHidden();
});

// #83：工具条的智能工具直接执行，复用现有助手检查、配对与执行路径，只提交一次。
test('工具条智能抠图：复用助手检查并只提交一次（#83）', async ({ page }) => {
  const seen = await routeHelper(page, {
    '/v1/health': healthResponse('ready'),
    '/v1/matting': () => ({ status: 200, contentType: 'image/png', body: RESULT_PNG })
  });
  const ui = await openPanel(page, TRUSTED, { storedPairing: { schemaVersion: 1, address: HELPER, token: TOKEN } });
  await postSelection(page);
  await expect(ui.locator('#helper-state')).toHaveText(/已连接/);

  // 收起后直接点智能工具：不再有方式菜单或「当前方式」偏好。
  await ui.getByRole('button', { name: '收起设置' }).click();
  await expect(ui.locator('#panel-body')).toBeHidden();
  const smart = ui.locator('#quick-smart');
  await expect(smart).toHaveAttribute('aria-label', '智能抠图');
  await smart.click();

  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-art', mode: 'smart' }]);
  await expect(smart).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => window.results.length)).toBe(1);
  // 只发一次助手请求，且仍走同一份 PNG 收尾与回贴约定。
  expect(seen.filter(entry => entry.path === '/v1/matting')).toHaveLength(1);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  await expect(ui.locator('#panel-body')).toBeHidden();
  // 工具条不再读写方式偏好，也不发方式菜单协议。
  expect(await page.evaluate(() => window.pluginMessages.filter(type =>
    type === 'matting-mode-load' || type === 'matting-mode-save' ||
    type === 'mode-menu-open' || type === 'mode-menu-close'))).toEqual([]);
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: true, message: '✅ 已生成「光效底图 智能抠图」'
  }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await expect(smart).toHaveAttribute('aria-pressed', 'true');
});
