const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const {
  builtPath, PANEL_SIZE, QUICK_SIZE, QUICK_BAR_HEIGHT, QUICK_STATUS_HEIGHT, panelFrameStyle
} = require('../built-plugin.cjs');

const TRUSTED = 'https://www.figma.com';
const UNTRUSTED = 'https://untrusted.example';
const HELPER = 'http://localhost:38474';

const SOURCE_PIXELS = [[0, 0, 0, 255], [255, 51, 51, 255], [128, 0, 0, 255], [10, 20, 30, 255]];
const BLACK_RESULT = [[0, 0, 0, 0], [255, 51, 51, 255], [255, 0, 0, 128], [85, 170, 255, 30]];
const WHITE_RESULT = [[0, 0, 0, 255], [255, 0, 0, 204], [128, 0, 0, 255], [0, 10, 21, 245]];
// A 2 × 2 sample whose every pixel is a dark edge pixel, so auto detection
// finds a black background. Expected RGBA comes from ArtistToolkit unmult_rgba.
const DARK_PIXELS = [[0, 0, 0, 255], [16, 16, 16, 255], [8, 8, 8, 255], [4, 4, 4, 255]];
const DARK_OUTPUT = [[0, 0, 0, 0], [255, 255, 255, 16], [255, 255, 255, 8], [255, 255, 255, 4]];
// A mid-tone sample cannot be classified as black or white.
const MID_PIXELS = [[128, 128, 128, 255], [128, 128, 128, 255], [128, 128, 128, 255], [128, 128, 128, 255]];
const MID_BLACK_OUTPUT = [[255, 255, 255, 128], [255, 255, 255, 128], [255, 255, 255, 128], [255, 255, 255, 128]];

// 特效抠图分两步：先在「高级选项」里选背景模式，再点「特效抠图」运行。
async function openAdvanced(ui) {
  await ui.locator('#quick-effect').click();
  if (await ui.locator('#defringe').isHidden()) {
    await ui.locator('#effect-settings > summary').click();
    await expect(ui.locator('#defringe')).toBeVisible();
  }
}

async function runEffect(ui, modeName) {
  await openAdvanced(ui);
  await ui.getByRole('button', { name: modeName }).click();
  await ui.locator('#panel-matting').getByRole('button', { name: '特效抠图', exact: true }).click();
}

function hostBody(origin, options = {}) {
  const batchPlan = options.batchPlan ? JSON.stringify(options.batchPlan) : 'null';
  return '<iframe title="bridge" src="' + origin + '/image-matting-bridge.html" ' +
    'style="' + panelFrameStyle.replace('height:624px', 'height:72px') + '"></iframe>' +
    '<script>' +
    'window.pluginMessages = [];' +
    'window.startMessages = [];' +
    'window.lastStartMessage = null;' +
    'window.lastStartIds = null;' +
    'window.batchPlan = ' + batchPlan + ';' +
    'window.batchToken = 0;' +
    'window.batchIndex = 0;' +
    'window.resultCount = 0;' +
    'window.panelHeight = 200; window.panelExpanded = false; window.panelSizes = [];' +
    'window.batchInfos = [];' +
    'window.resultInfo = null;' +
    'window.resultFailure = null;' +
    'window.resultMessages = [];' +
    'window.resultOffsets = [];' +
    'window.sourceBytes = null;' +
    'window.pairingStorage = null;' +
    'window.splitSource = null;' +
    'window.splitBytes = null;' +
    'window.splitResult = null;' +
    'window.splitSources = null;' +
    'window.splitStarts = [];' +
    'window.splitRuns = [];' +
    'window.splitBatchIndex = 0;' +
    'window.splitBatchToken = 0;' +
    'window.splitMode = null;' +
    'window.splitTiles = null;' +
    'window.editorFixture = null;' +
    'window.editorOpens = [];' +
    'window.editorGenerates = [];' +
    'window.editorCloses = [];' +
    'window.editorBatchToken = null;' +
    'window.editorResult = null;' +
    'window.editorFailure = null;' +
    'window.cropStarts = [];' +
    'window.cropResults = [];' +
    'window.cropFailure = null;' +
    'window.cropBatchToken = null;' +
    // 大图裁切替身（#81）：会话、草稿键与窗口视图都由用例通过 cropFixture 指定。
    'window.cropFixture = null;' +
    'window.cropOpens = [];' +
    'window.cropCloses = [];' +
    'window.cropViewGenerates = [];' +
    'window.cropViewResults = [];' +
    'window.cropViewResult = null;' +
    'window.cropViewFailure = null;' +
    'window.cropViewBatchToken = null;' +
    // 裁切生成回执可以按住（#77）：验证生成期间快捷执行一直不可用。
    'window.holdCropDone = false;' +
    'window.pendingCropDone = null;' +
    // 大图切到 720 × 720，退出时恢复最近请求的面板高度或 440 × 72。
    'window.resizeView = function (width, height) {' +
    '  try {' +
    '    var bridge = frames[0].frameElement;' +
    '    bridge.style.width = width + "px";' +
    '    bridge.style.height = height + "px";' +
    '    var preview = frames[0].document.querySelector("iframe");' +
    '    if (preview) { preview.style.width = width + "px"; preview.style.height = height + "px"; }' +
    '  } catch (error) {}' +
    '};' +
    'window.postToUI = function (msg) { frames[0].frames[0].postMessage({ pluginMessage: msg }, "*"); };' +
    'window.replyToUI = function (msg) { frames[0].frames[0].postMessage({ pluginMessage: msg }, "*"); };' +
    // 面板裁切与大图裁切共用同一份 done + batch-done 回执（#77）：两处只差结果收集方式。
    'window.postCropBatchReply = function (msg) {' +
    '  window.postToUI({ type: "done", token: msg.token, itemToken: msg.itemToken, itemIndex: 0, total: 1,' +
    '    ok: !msg.failed, width: msg.width || 0, height: msg.height || 0,' +
    '    message: msg.failed ? msg.message' +
    '      : "✅ 已生成「稀疏图 裁切」，尺寸 " + msg.width + " × " + msg.height + "，位于原图右侧；原图未修改。" });' +
    '  window.postToUI({ type: "batch-done", token: msg.token, total: 1, succeeded: msg.failed ? 0 : 1,' +
    '    skippedCount: 0, failedCount: msg.failed ? 1 : 0, processed: 1,' +
    '    message: "本批 1 个对象，已处理 1 个。原图与已有结果未修改。" });' +
    '};' +
    'window.makePng = async function (pixels) {' +
    '  var canvas = document.createElement("canvas");' +
    '  canvas.width = 2; canvas.height = 2;' +
    '  var context = canvas.getContext("2d");' +
    '  var image = context.createImageData(2, 2);' +
    '  image.data.set(pixels.flat());' +
    '  context.putImageData(image, 0, 0);' +
    '  var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/png"); });' +
    '  return new Uint8Array(await blob.arrayBuffer());' +
    '};' +
    'window.makePngSized = async function (width, height, pixels) {' +
    '  var canvas = document.createElement("canvas");' +
    '  canvas.width = width; canvas.height = height;' +
    '  var context = canvas.getContext("2d");' +
    '  var image = context.createImageData(width, height);' +
    '  image.data.set(pixels.flat());' +
    '  context.putImageData(image, 0, 0);' +
    '  var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, "image/png"); });' +
    '  return new Uint8Array(await blob.arrayBuffer());' +
    '};' +
    // 白底合图替身：白色背景 + 若干实心矩形（#55 浏览器回归用）。
    'window.makeMontage = async function (width, height, rects) {' +
    '  var pixels = new Array(width * height);' +
    '  for (var i = 0; i < pixels.length; i += 1) pixels[i] = [255, 255, 255, 255];' +
    '  rects.forEach(function (rect) {' +
    '    for (var y = rect.y; y < rect.y + rect.h; y += 1) {' +
    '      for (var x = rect.x; x < rect.x + rect.w; x += 1) pixels[y * width + x] = rect.rgba;' +
    '    }' +
    '  });' +
    '  return window.makePngSized(width, height, pixels);' +
    '};' +
    'window.makeSourcePng = function () { return window.makePng(' + JSON.stringify(SOURCE_PIXELS) + '); };' +
    'window.decodePng = async function (bytes) {' +
    '  var bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), { premultiplyAlpha: "none" });' +
    '  var canvas = document.createElement("canvas");' +
    '  var gl = canvas.getContext("webgl", { antialias: false });' +
    '  var texture = gl.createTexture();' +
    '  var framebuffer = gl.createFramebuffer();' +
    '  gl.bindTexture(gl.TEXTURE_2D, texture);' +
    '  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);' +
    '  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);' +
    '  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);' +
    '  var data = new Uint8Array(bitmap.width * bitmap.height * 4);' +
    '  gl.readPixels(0, 0, bitmap.width, bitmap.height, gl.RGBA, gl.UNSIGNED_BYTE, data);' +
    '  var pixels = [];' +
    '  for (var i = 0; i < data.length; i += 4) pixels.push([data[i], data[i + 1], data[i + 2], data[i + 3]]);' +
    '  return { width: bitmap.width, height: bitmap.height, pixels: pixels };' +
    '};' +
    // 批量替身：按批次清单逐项下发 process，收到 result 后回 done 再派发下一项。
    'window.sendNextItem = async function () {' +
    '  var plan = window.batchPlan;' +
    '  if (!plan) return;' +
    '  if (window.batchIndex >= plan.items.length) {' +
    '    window.postToUI({ type: "batch-done", token: window.batchToken, total: plan.total,' +
    '      succeeded: plan.items.length, skippedCount: plan.skipped.length, failedCount: 0,' +
    '      processed: plan.total,' +
    '      message: "本批 " + plan.total + " 个对象，已处理 " + plan.total + " 个：成功 " + plan.items.length + " 张" +' +
    '        (plan.skipped.length ? "，跳过 " + plan.skipped.length + " 张" : "") + "。原图与已有结果未修改。" });' +
    '    return;' +
    '  }' +
    '  var index = window.batchIndex;' +
    '  var item = plan.items[index];' +
    '  var bytes = await window.makePng(item.pixels);' +
    '  window.batchIndex += 1;' +
    '  window.postToUI({ type: "process", token: window.batchToken, itemToken: 100 + index, itemIndex: index,' +
    '    total: plan.total, mode: plan.mode, defringeStrength: plan.defringeStrength || 0, rebuildAlpha: false, trim: window.startTrim,' +
    '    source: { id: item.id, name: item.name, layerWidth: 472, layerHeight: 606, imageWidth: 2, imageHeight: 2 },' +
    '    bytes: bytes });' +
    '};' +
    // 图标拆分替身：按当前选中的合图清单逐项下发 process；收到 result 后记下散图/副本
    // 再回 done，最后汇总整批。
    'window.sendSplitItem = async function () {' +
    '  var list = window.splitSources || [];' +
    '  if (window.splitBatchIndex >= list.length) {' +
    '    var icons = 0, tiles = 0;' +
    '    window.splitRuns.forEach(function (run) {' +
    '      icons += run.icons.length;' +
    '      tiles += run.tiles.length;' +
    '    });' +
    '    window.postToUI({ type: "batch-done", token: window.splitBatchToken, total: list.length,' +
    '      succeeded: list.length, skippedCount: 0, failedCount: 0, processed: list.length,' +
    '      icons: icons, tiles: tiles,' +
    '      message: "本批 " + list.length + " 个对象，已处理 " + list.length + " 个：成功 " + list.length +' +
    '        " 张，共拆出 " + icons + " 个图标" + (tiles ? "、" + tiles + " 个统一尺寸副本" : "") +' +
    '        "。原合图与已有结果未修改。" });' +
    '    return;' +
    '  }' +
    '  var index = window.splitBatchIndex;' +
    '  var entry = list[index];' +
    '  window.splitBatchIndex += 1;' +
    '  window.postToUI({ type: "process", token: window.splitBatchToken, itemToken: 200 + index,' +
    '    itemIndex: index, total: list.length, mode: "split", splitMode: window.splitMode, trim: window.startTrim,' +
    '    tiles: window.splitTiles || undefined, source: entry.source, bytes: entry.bytes });' +
    '};' +
    'addEventListener("message", async function (event) {' +
    '  var msg = event.data && event.data.pluginMessage;' +
    '  if (!msg || event.source !== frames[0]) return;' +
    '  window.pluginMessages.push({ type: msg.type, mode: msg.mode || null, token: msg.token || 0 });' +
    '  if (msg.type === "panel-expand" || msg.type === "panel-collapse" || msg.type === "panel-resize") {' +
    '    if (msg.type === "panel-expand") window.panelExpanded = true;' +
    '    if (msg.type === "panel-collapse") window.panelExpanded = false;' +
    '    if (msg.type === "panel-resize") window.panelHeight = Math.max(200, Math.min(624, Math.round(msg.height)));' +
    '    var height = window.panelExpanded ? window.panelHeight : 72;' +
    '    window.panelSizes.push({ type: msg.type, height: height, requested: msg.height, keys: Object.keys(msg) });' +
    '    window.resizeView(440, height); return;' +
    '  }' +
    '  if (msg.type === "outline-preview") {' +
    '    window.outlinePreviewRequest = msg; return;' +
    '  }' +
    '  if (msg.type === "editor-open") {' +
    '    window.editorOpens.push({ sourceId: msg.sourceId || null });' +
    '    window.resizeView(720, 720);' +
    '    if (window.editorFixture) window.postToUI({ type: "editor-ready", token: 701,' +
    '      source: window.editorFixture.source, bytes: window.editorFixture.bytes });' +
    '    return;' +
    '  }' +
    '  if (msg.type === "editor-generate") {' +
    '    window.editorGenerates.push({ token: msg.token, holes: msg.holes || [], trim: msg.trim });' +
    '    window.editorBatchToken = msg.token;' +
    '    window.postToUI({ type: "process", token: msg.token, itemToken: 702, itemIndex: 0, total: 1,' +
    '      mode: "white-bg-holes", trim: msg.trim, holes: msg.holes || [],' +
    '      source: window.editorFixture.source, bytes: window.editorFixture.bytes });' +
    '    return;' +
    '  }' +
    '  if (msg.type === "editor-close") {' +
    '    window.editorCloses.push({ token: msg.token });' +
    '    window.resizeView(440, window.panelExpanded ? window.panelHeight : 72);' +
    '    window.postToUI({ type: "editor-closed", token: msg.token, ok: false, cancelled: true,' +
    '      message: "已取消大图编辑，未生成图层。" });' +
    '    return;' +
    '  }' +
    '  if (msg.type === "crop-open") {' +
    '    window.cropOpens.push({ sourceId: msg.sourceId || null });' +
    '    if (!window.cropFixture) {' +
    '      window.postToUI({ type: "crop-open-failed",' +
    '        message: "画布选择已变化，请重新选中要裁切的图片图层后再进入大图；原图未修改。" });' +
    '    } else {' +
    '      window.resizeView(720, 720);' +
    '      window.postToUI({ type: "crop-ready", token: 801, source: window.cropFixture.source,' +
    '        bytes: window.cropFixture.bytes, draftKey: window.cropFixture.draftKey || null,' +
    '        view: window.cropFixture.previousView || "quick" });' +
    '    }' +
    '    return;' +
    '  }' +
    '  if (msg.type === "crop-close") {' +
    '    window.cropCloses.push({ token: msg.token, toQuick: msg.toQuick === true });' +
    '    var closeView = msg.toQuick === true ? "quick"' +
    '      : ((window.cropFixture && window.cropFixture.previousView) || "quick");' +
    '    window.resizeView(440, closeView === "panel" ? window.panelHeight : 72);' +
    '    window.postToUI({ type: "crop-closed", token: msg.token, view: closeView,' +
    '      cancelled: true, message: "已收起裁切大图，未生成图层。" });' +
    '    return;' +
    '  }' +
    '  if (msg.type === "crop-generate") {' +
    '    window.cropViewGenerates.push({ token: msg.token, crop: msg.crop || null });' +
    '    window.cropViewBatchToken = 810 + window.cropViewGenerates.length;' +
    '    window.cropViewFailure = null;' +
    '    window.postToUI({ type: "process", token: window.cropViewBatchToken, itemToken: 811,' +
    '      itemIndex: 0, total: 1, mode: "crop", crop: msg.crop, trim: false,' +
    '      source: window.cropFixture.source, bytes: window.cropFixture.bytes });' +
    '    return;' +
    '  }' +
    '  if (msg.type === "start") {' +
    '    window.startMessages.push({ sourceId: msg.sourceId, mode: msg.mode });' +
    '    window.lastStartIds = msg.sourceIds || null;' +
    '    window.startTrim = msg.trim;' +
    '    window.lastStartMessage = { sourceId: msg.sourceId, mode: msg.mode,' +
    '      defringeStrength: msg.defringeStrength, rebuildAlpha: msg.rebuildAlpha, trim: msg.trim };' +
    '    if (msg.mode === "split") {' +
    '      window.splitStarts.push({ sourceId: msg.sourceId || null, sourceIds: msg.sourceIds || null,' +
    '        splitMode: msg.splitMode || null, tiles: msg.tiles || null });' +
    '    }' +
    '    if (window.batchPlan) {' +
    '      window.batchToken = window.startMessages.length;' +
    '      window.batchIndex = 0;' +
    '      window.resultCount = 0;' +
    '      window.batchInfos = [];' +
    '      window.postToUI({ type: "batch", token: window.batchToken, mode: msg.mode,' +
    '        total: window.batchPlan.total,' +
    '        items: window.batchPlan.items.map(function (item, index) {' +
    '          return { index: index, name: item.name, imageWidth: 2, imageHeight: 2 }; }),' +
    '        skipped: window.batchPlan.skipped });' +
    '      await window.sendNextItem();' +
    '      return;' +
    '    }' +
    '    if (msg.mode === "split") {' +
    '      window.splitMode = msg.splitMode || "auto";' +
    '      window.splitTiles = msg.tiles || null;' +
    '      window.splitRuns = [];' +
    '      window.splitBatchIndex = 0;' +
    '      window.splitBatchToken = window.startMessages.length;' +
    '      var list = window.splitSources || [];' +
    '      window.postToUI({ type: "batch", token: window.splitBatchToken, mode: "split",' +
    '        total: list.length,' +
    '        items: list.map(function (entry, index) {' +
    '          return { index: index, name: entry.source.name, imageWidth: entry.source.imageWidth,' +
    '            imageHeight: entry.source.imageHeight }; }), skipped: [] });' +
    '      await window.sendSplitItem();' +
    '      return;' +
    '    }' +
    '    if (msg.mode === "crop") {' +
    '      window.cropStarts.push({ sourceId: msg.sourceId || null, sourceIds: msg.sourceIds || null,' +
    '        crop: msg.crop || null });' +
    '      window.cropBatchToken = window.startMessages.length;' +
    '      window.cropFailure = null;' +
    '      window.postToUI({ type: "process", token: window.cropBatchToken, itemToken: 301, itemIndex: 0, total: 1,' +
    '        mode: "crop", crop: msg.crop, trim: false,' +
    '        source: Object.assign({ id: "panel-art", name: "光效底图", layerWidth: 472, layerHeight: 606, imageWidth: 2, imageHeight: 2 }, window.sourceMeta || {}),' +
    '        bytes: window.sourceBytes });' +
    '      return;' +
    '    }' +
    '    window.postToUI({ type: "process", token: window.startMessages.length, mode: msg.mode,' +
    '      defringeStrength: msg.defringeStrength, rebuildAlpha: msg.rebuildAlpha, trim: msg.trim, outline: msg.outline,' +
    '      source: Object.assign({ id: "panel-art", name: "光效底图", layerWidth: 472, layerHeight: 606, imageWidth: 2, imageHeight: 2 }, window.sourceMeta || {}),' +
    '      bytes: window.sourceBytes });' +
    '  }' +
    '  if (msg.type === "result" && msg.token) window.resultMessages.push({ token: msg.token, failed: !!msg.failed, background: msg.background || null });' +
    '  if (msg.type === "result" && msg.icons) window.splitSingleBlock = msg.singleBlock === true;' +
    '  if (msg.type === "result") window.resultOffsets.push({ width: msg.width || 0, height: msg.height || 0, offsetX: msg.offsetX || 0, offsetY: msg.offsetY || 0 });' +
    '  if (msg.type === "result" && window.cropViewBatchToken != null' +
    '      && msg.token === window.cropViewBatchToken) {' +
    '    if (msg.failed) { window.cropViewFailure = msg.message || ""; }' +
    '    else {' +
    '      window.cropViewResult = await window.decodePng(msg.bytes);' +
    '      window.cropViewResults.push({ width: msg.width || 0, height: msg.height || 0,' +
    '        offsetX: msg.offsetX || 0, offsetY: msg.offsetY || 0, result: window.cropViewResult });' +
    '    }' +
    '    window.cropViewDone = function () {' +
    '      window.postCropBatchReply(msg);' +
    '      window.cropViewBatchToken = null;' +
    '    };' +
    '    if (window.holdCropDone) {' +
    '      window.pendingCropDone = window.cropViewDone;' +
    '    } else {' +
    '      window.cropViewDone();' +
    '      window.cropViewDone = null;' +
    '    }' +
    '    return;' +
    '  }' +
    '  if (msg.type === "result" && window.cropBatchToken != null && msg.token === window.cropBatchToken) {' +
    '    if (msg.failed) { window.cropFailure = msg.message || ""; }' +
    '    else {' +
    '      window.cropResult = await window.decodePng(msg.bytes);' +
    '      window.cropResults.push({ width: msg.width || 0, height: msg.height || 0,' +
    '        offsetX: msg.offsetX || 0, offsetY: msg.offsetY || 0, result: window.cropResult });' +
    '    }' +
    '    window.postCropBatchReply(msg);' +
    '    window.cropBatchToken = null;' +
    '    return;' +
    '  }' +
    '  if (msg.type === "result" && window.editorBatchToken === msg.token && window.editorBatchToken != null) {' +
    '    if (msg.failed) { window.editorFailure = msg.message || ""; }' +
    '    else { window.editorResult = await window.decodePng(msg.bytes); }' +
    '    window.postToUI({ type: "done", token: msg.token, itemToken: msg.itemToken, itemIndex: 0, total: 1,' +
    '      ok: !msg.failed, width: msg.width || 0, height: msg.height || 0,' +
    '      message: msg.failed ? msg.message : "✅ 已生成「甜甜圈底图 白底抠图」，尺寸 " + msg.width + " × " + msg.height + "，位于原图右侧；原图未修改。" });' +
    '    window.postToUI({ type: "batch-done", token: msg.token, total: 1, succeeded: msg.failed ? 0 : 1,' +
    '      skippedCount: 0, failedCount: msg.failed ? 1 : 0, processed: 1,' +
    '      message: "本批 1 个对象，已处理 1 个：成功 " + (msg.failed ? 0 : 1) + " 张。原图与已有结果未修改。" });' +
    '    window.resizeView(440, window.panelExpanded ? window.panelHeight : 72);' +
    '    window.postToUI({ type: "editor-closed", token: msg.token, ok: !msg.failed,' +
    '      message: msg.failed ? msg.message : "✅ 已生成「甜甜圈底图 白底抠图」，位于原图右侧；已恢复小窗，原图未修改。" });' +
    '    return;' +
    '  }' +
    '  if (msg.type === "result" && window.splitSources) {' +
    '    if (msg.type === "result" && msg.failed) window.resultFailure = msg.message;' +
    '    if (msg.icons) {' +
    '      var icons = [];' +
    '      var tiles = [];' +
    '      for (var iconIndex = 0; iconIndex < msg.icons.length; iconIndex += 1) {' +
    '        var icon = msg.icons[iconIndex];' +
    '        var decodedIcon = await window.decodePng(icon.bytes);' +
    '        icons.push({ x: icon.x, y: icon.y, width: icon.width, height: icon.height,' +
    '          pixels: decodedIcon.pixels });' +
    '        if (icon.tile) {' +
    '          var decodedTile = await window.decodePng(icon.tile);' +
    '          tiles.push({ width: decodedTile.width, height: decodedTile.height,' +
    '            cornerAlpha: decodedTile.pixels[0][3],' +
    '            centerAlpha: decodedTile.pixels[Math.floor(decodedTile.height / 2) * decodedTile.width + Math.floor(decodedTile.width / 2)][3],' +
    '            visibleArea: decodedTile.pixels.filter(pixel => pixel[3] > 10).length });' +
    '        }' +
    '      }' +
    '      window.splitResult = icons;' +
    '      var runIndex = window.splitRuns.length;' +
    '      window.splitRuns.push({ icons: icons, tiles: tiles });' +
    '      window.postToUI({ type: "done", token: msg.token, itemToken: msg.itemToken, itemIndex: runIndex,' +
    '        total: window.splitSources.length, ok: true, icons: icons.length, tiles: tiles.length,' +
    '        message: "✅ 已从「" + window.splitSources[runIndex].source.name + "」拆出 " + icons.length +' +
    '          " 个图标" + (tiles.length ? "、" + tiles.length + " 个统一尺寸副本" : "") + "，位于合图右侧；原合图未修改。" });' +
    '      await window.sendSplitItem();' +
    '    } else if (msg.failed) {' +
    '      window.splitRuns.push({ icons: [], tiles: [] });' +
    '      window.postToUI({ type: "done", token: msg.token, itemToken: msg.itemToken,' +
    '        itemIndex: window.splitRuns.length - 1, total: window.splitSources.length,' +
    '        ok: false, outcome: "failed", message: msg.message });' +
    '      await window.sendSplitItem();' +
    '    }' +
    '    return;' +
    '  }' +
    '  if (msg.type === "result" && msg.bytes) { window.resultInfo = await window.decodePng(msg.bytes);' +
    '    if (window.batchPlan) window.batchInfos.push(window.resultInfo); }' +
    '  if (msg.type === "result" && msg.failed) window.resultFailure = msg.message;' +
    '  if (msg.type === "result" && window.batchPlan) {' +
    '    var index = window.resultCount;' +
    '    window.resultCount += 1;' +
    '    var item = window.batchPlan.items[index];' +
    '    window.postToUI({ type: "done", token: msg.token, itemToken: msg.itemToken, itemIndex: index,' +
    '      total: window.batchPlan.total, outcome: "success", ok: true, width: msg.width || 0, height: msg.height || 0,' +
    '      message: "✅ 已生成「" + item.name + (window.batchPlan.mode === "smart" ? " 智能抠图" : " 特效抠图（黑底）") +' +
    '        "」，尺寸 2 × 2，位于原图右侧；原图未修改。" });' +
    '    await window.sendNextItem();' +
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
  // The desktop host must fit the real 720px editor window as well as the 360px panel.
  await page.setViewportSize({ width: 900, height: 900 });
  const uiUrl = origin + '/image-matting-ui.html';
  const bridgeUrl = origin + '/image-matting-bridge.html';
  const hostUrl = origin + '/image-matting-acceptance';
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
  await page.evaluate(({ width, height }) => window.resizeView(width, height), QUICK_SIZE);
  const ui = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  // 从 #78 起插件默认收起为快捷条；既有用例都针对完整面板，先点最右箭头展开。
  // 只有专门验证收起状态的用例传 `collapsed: true`。
  if (options.collapsed !== true) {
    await ui.getByRole('button', { name: '展开设置' }).click();
    await expect(ui.locator('#panel-body')).toBeVisible();
  }
  // 裁边默认开启（#58）；整图像素用例在默认白底页显式关掉，保持原期望。
  if (options.collapsed !== true && options.keepTrim !== true) {
    await ui.locator('#trim-transparent').uncheck();
  }
  return ui;
}

async function postSelection(page, pixels = SOURCE_PIXELS, options = {}) {
  await page.evaluate(async payload => {
    const bytes = await window.makePng(payload.pixels);
    window.splitSources = null;
    window.sourceBytes = bytes;
    // 宿主替身回 process 时按这份尺寸回执，非 2 × 2 选区才不会被尺寸校验拦下。
    window.sourceMeta = { id: payload.id, name: payload.name, layerWidth: 472, layerHeight: 606, imageWidth: 2, imageHeight: 2 };
    window.postToUI({
      type: 'selection', state: 'ready',
      source: { id: payload.id, name: payload.name, layerWidth: 472, layerHeight: 606, imageWidth: 2, imageHeight: 2 },
      bytes
    });
  }, { pixels, id: options.id || 'panel-art', name: options.name || '光效底图' });
}

async function postSizedSelection(page, width, height, pixels) {
  await page.evaluate(async payload => {
    const bytes = await window.makePngSized(payload.width, payload.height, payload.pixels);
    window.splitSources = null;
    window.sourceBytes = bytes;
    window.sourceMeta = { name: '稀疏图', layerWidth: payload.width, layerHeight: payload.height,
      imageWidth: payload.width, imageHeight: payload.height };
    window.postToUI({
      type: 'selection', state: 'ready',
      source: { id: 'panel-art', name: '稀疏图', layerWidth: payload.width, layerHeight: payload.height,
        imageWidth: payload.width, imageHeight: payload.height },
      bytes
    });
  }, { width, height, pixels });
}

async function postBatchSelection(page, sources, skipped) {
  await page.evaluate(payload => {
    window.splitSources = null;
    window.postToUI({
      type: 'selection', state: 'ready',
      sources: payload.sources, skipped: payload.skipped,
      total: payload.sources.length + payload.skipped.length
    });
  }, { sources, skipped });
}

/** 选中一张或多张白底合图替身；每张合图自带 id / 名称 / 尺寸与矩形。 */
async function postSplitMontages(page, montages) {
  return page.evaluate(async list => {
    const entries = [];
    for (const montage of list) {
      const bytes = await window.makeMontage(montage.width, montage.height, montage.rects);
      entries.push({
        source: {
          id: montage.id, name: montage.name,
          layerWidth: montage.width, layerHeight: montage.height,
          imageWidth: montage.width, imageHeight: montage.height
        },
        bytes
      });
    }
    window.splitSources = entries;
    if (entries.length === 1) {
      window.splitSource = entries[0].source;
      window.splitBytes = entries[0].bytes;
    }
    const message = {
      type: 'selection', state: 'ready',
      sources: entries.map(entry => entry.source),
      skipped: [], total: entries.length
    };
    if (entries.length === 1) {
      message.source = entries[0].source;
      message.bytes = entries[0].bytes;
    }
    window.postToUI(message);
  }, montages);
}

async function postSplitMontage(page, width, height, rects) {
  return postSplitMontages(page, [
    { id: 'montage', name: '图标合图', width, height, rects }
  ]);
}

test('nested Figma panel decodes the source, runs UnMult and returns a transparent PNG for both buttons', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);

  await expect(ui.locator('#preview-wrap')).toBeHidden();
  await expect(ui.locator('#hint')).toContainText('请在画布中直接选中');
  await expect(ui.locator('#run-black')).toBeDisabled();
  await expect(ui.locator('#run-white')).toBeDisabled();

  await postSelection(page);
  await expect(ui.locator('#preview-wrap')).toBeVisible();
  await expect(ui.locator('#source-name')).toHaveText('光效底图');
  await expect(ui.locator('#source-size')).toHaveText('源图 2 × 2 · 图层 472 × 606');
  await expect(ui.locator('#run-black')).toBeEnabled();
  await expect(ui.locator('#run-white')).toBeEnabled();

  await runEffect(ui, '去黑底');
  await expect.poll(() => page.evaluate(() => window.startMessages)).toEqual([{ sourceId: 'panel-art', mode: 'black' }]);
  await expect.poll(() => page.evaluate(() => window.resultInfo && window.resultInfo.pixels)).toEqual(BLACK_RESULT);
  await expect.poll(() => page.evaluate(() => window.resultInfo && [window.resultInfo.width, window.resultInfo.height]))
    .toEqual([2, 2]);
  await expect(ui.locator('#status')).toContainText('正在回贴到画布');

  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: true,
    message: '✅ 已生成「光效底图 特效抠图（黑底）」，尺寸 2 × 2，位于原图右侧；原图未修改。'
  }));
  await expect(ui.locator('#status')).toContainText('已生成');
  await expect(ui.locator('#status')).toContainText('原图未修改');
  await expect(ui.locator('#run-white')).toBeEnabled();

  await runEffect(ui, '去白底');
  await expect.poll(() => page.evaluate(() => window.startMessages)).toEqual([
    { sourceId: 'panel-art', mode: 'black' },
    { sourceId: 'panel-art', mode: 'white' }
  ]);
  await expect.poll(() => page.evaluate(() => window.resultInfo && window.resultInfo.pixels)).toEqual(WHITE_RESULT);

  await page.evaluate(() => window.postToUI({
    type: 'done', token: 2, ok: true,
    message: '✅ 已生成「光效底图 特效抠图（白底）」，尺寸 2 × 2，位于原图右侧；原图未修改。'
  }));
  await expect(ui.locator('#status')).toContainText('白底');
});

// 2×2 里只有一个红像素：抠图后只有它能越过 alpha 阈值，内容包围盒是 1×1。
const SPARSE_PIXELS = [[0, 0, 0, 255], [255, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255]];

test('results are trimmed to their content by default', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await expect(ui.locator('#trim-transparent')).toBeChecked();
  await postSelection(page, SPARSE_PIXELS);
  await expect(ui.locator('#preview-wrap')).toBeVisible();

  await runEffect(ui, '去黑底');
  await expect.poll(() => page.evaluate(() => window.lastStartMessage && window.lastStartMessage.trim)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.resultInfo && [window.resultInfo.width, window.resultInfo.height]))
    .toEqual([1, 1]);
  await expect.poll(() => page.evaluate(() => window.resultOffsets.at(-1))).toMatchObject({
    offsetX: 1, offsetY: 0
  });
});

test('turning the trim option off keeps the source pixel size', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page, SPARSE_PIXELS);
  await expect(ui.locator('#preview-wrap')).toBeVisible();

  await runEffect(ui, '去黑底');
  await expect.poll(() => page.evaluate(() => window.lastStartMessage && window.lastStartMessage.trim)).toBe(false);
  await expect.poll(() => page.evaluate(() => window.resultInfo && [window.resultInfo.width, window.resultInfo.height]))
    .toEqual([2, 2]);
  await expect.poll(() => page.evaluate(() => window.resultOffsets.at(-1))).toMatchObject({
    offsetX: 0, offsetY: 0
  });
});

test('nested panel ignores selection messages from an untrusted ancestor', async ({ page }) => {
  const ui = await openPanel(page, UNTRUSTED);

  await postSelection(page);
  await expect(ui.locator('#preview-wrap')).toBeHidden();
  await expect(ui.locator('#hint')).toContainText('请在画布中直接选中');
  await expect(ui.locator('#run-black')).toBeDisabled();
  await expect(ui.locator('#run-white')).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.startMessages)).toEqual([]);
});

test('an unsupported selection shows the reason and disables every action', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const message = '请直接选中图片图层本身。插件不会在组、Frame、组件或实例里查找图片。';
  await page.evaluate(text => window.postToUI({
    type: 'selection', state: 'unsupported', reason: 'container', message: text
  }), message);
  await expect(ui.locator('#hint')).toHaveText(message);
  await expect(ui.locator('#preview-wrap')).toBeHidden();
  await expect(ui.locator('#run-auto')).toBeDisabled();
  await expect(ui.locator('#run-black')).toBeDisabled();
  await expect(ui.locator('#run-white')).toBeDisabled();
  await expect(ui.locator('#run-effect')).toBeDisabled();
});

test('effect controls default to auto, 0 and off, and send the chosen options with the run', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);

  await expect(ui.locator('#defringe')).toBeHidden();
  await expect(ui.locator('#run-auto')).toBeHidden();
  await expect(ui.locator('#effect-summary')).toHaveText('保留原尺寸');
  await expect(ui.locator('#run-effect')).toBeDisabled();
  await expect(ui.locator('#run-auto')).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#run-black')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#defringe')).toHaveValue('0');
  await expect(ui.locator('#defringe-value')).toHaveText('0（关闭）');
  await expect(ui.locator('#rebuild-alpha')).not.toBeChecked();

  await postSelection(page, DARK_PIXELS);
  await ui.locator('#quick-effect').click();
  await expect(ui.locator('#panel-matting').getByRole('button', { name: '特效抠图', exact: true })).toBeEnabled();
  await expect(ui.locator('#run-white-bg')).toBeHidden();
  await expect(ui.locator('#run-smart')).toBeHidden();
  await expect(ui.locator('#open-editor')).toBeHidden();
  await expect(ui.locator('#run-auto')).toBeVisible();

  const effectSettings = ui.locator('#effect-settings > summary');
  await effectSettings.click();
  await expect(ui.locator('#defringe')).toBeVisible();
  await expect(ui.locator('#run-auto')).toBeEnabled();
  await expect(ui.locator('#run-black')).toBeEnabled();
  await expect(ui.locator('#run-white')).toBeEnabled();
  await ui.locator('#defringe').evaluate(input => {
    input.value = '0.5';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(ui.locator('#defringe-value')).toHaveText('0.50');
  await ui.locator('#rebuild-alpha').check();
  await ui.locator('#run-white').click();
  await expect(ui.locator('#effect-summary')).toHaveText('保留原尺寸');
  await ui.locator('#run-auto').click();
  await expect(ui.locator('#effect-summary')).toHaveText('保留原尺寸');
  await effectSettings.click();
  await expect(ui.locator('#rebuild-alpha')).toBeHidden();

  await runEffect(ui, '自动判断');
  await expect.poll(() => page.evaluate(() => window.lastStartMessage)).toEqual({
    sourceId: 'panel-art', mode: 'auto', defringeStrength: 0.5, rebuildAlpha: true, trim: false
  });
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toEqual({ token: 1, failed: false, background: 'black' });
  await expect.poll(() => page.evaluate(() => window.resultInfo && window.resultInfo.pixels)).toEqual(DARK_OUTPUT);
  await expect(ui.locator('#status')).toContainText('正在回贴到画布');
});

test('an unknown auto background asks for a manual choice and a manual retry still produces a result', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page, MID_PIXELS);
  await page.evaluate(() => {
    window.resultInfo = null;
    window.resultFailure = null;
    window.resultMessages = [];
  });

  await runEffect(ui, '自动判断');
  await expect.poll(() => page.evaluate(() => window.resultFailure)).toContain('改选黑底或白底');
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toEqual({ token: 1, failed: true, background: null });
  await expect.poll(() => page.evaluate(() => window.resultInfo)).toBeNull();
  await expect(ui.locator('#status')).toContainText('改选黑底或白底');

  // The designer picks a manual background and retries the same selection.
  await runEffect(ui, '去黑底');
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toEqual({ token: 2, failed: false, background: 'black' });
  await expect.poll(() => page.evaluate(() => window.resultInfo && window.resultInfo.pixels)).toEqual(MID_BLACK_OUTPUT);
  await expect(ui.locator('#status')).toContainText('正在回贴到画布');
});

const BATCH_SOURCES = [
  { id: 'panel-art', name: '光效底图', layerWidth: 472, layerHeight: 606, imageWidth: 2, imageHeight: 2 },
  { id: 'btn-art', name: '按钮底图', layerWidth: 320, layerHeight: 120, imageWidth: 2, imageHeight: 2 }
];
const BATCH_SKIPPED = [{ name: '标题文字', message: '没有图片填充，已跳过。' }];
const BLACK_BATCH_PLAN = {
  mode: 'black',
  total: 3,
  items: [
    { id: 'panel-art', name: '光效底图', pixels: SOURCE_PIXELS },
    { id: 'btn-art', name: '按钮底图', pixels: DARK_PIXELS }
  ],
  skipped: BATCH_SKIPPED
};

test('a batch shows the checklist and per-item progress, then effect-mats every image', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { batchPlan: BLACK_BATCH_PLAN });
  await postBatchSelection(page, BATCH_SOURCES, BATCH_SKIPPED);

  // 开始前就有清单：两张待处理 + 一个跳过项，进度把跳过项算作已处理。
  await expect(ui.locator('#source-name')).toHaveText('已选中 2 张图片');
  await expect(ui.locator('#hint')).toContainText('1 个对象跳过');
  await expect(ui.locator('#batch-panel')).toBeVisible();
  await expect(ui.locator('#batch-progress')).toHaveText('已处理 1 / 3');
  await expect(ui.locator('#batch-list')).toContainText('光效底图');
  await expect(ui.locator('#batch-list')).toContainText('按钮底图');
  await expect(ui.locator('#batch-list')).toContainText('标题文字');
  await expect(ui.locator('#batch-list .batch-row.skipped')).toContainText('跳过');

  await runEffect(ui, '去黑底');
  await expect.poll(() => page.evaluate(() => window.lastStartIds))
    .toEqual(['panel-art', 'btn-art']);
  await expect.poll(() => page.evaluate(() => window.batchInfos.length)).toBe(2);
  // 每张都真的走了一次解码 → UnMult → 编码。
  await expect.poll(() => page.evaluate(() => window.batchInfos.map(info => info.pixels)))
    .toEqual([BLACK_RESULT, DARK_OUTPUT]);
  await expect.poll(() => page.evaluate(() => window.batchInfos.map(info => [info.width, info.height])))
    .toEqual([[2, 2], [2, 2]]);

  await expect(ui.locator('#batch-progress')).toHaveText('已处理 3 / 3');
  await expect(ui.locator('#batch-counts')).toHaveText('成功 2 · 跳过 1 · 失败 0');
  await expect(ui.locator('#batch-list .batch-row.success')).toHaveCount(2);
  await expect(ui.locator('#batch-summary')).toContainText('本批 3 个对象');
  await expect(ui.locator('#batch-summary')).toContainText('成功 2 张');
  await expect(ui.locator('#status')).toContainText('成功 2 张');
  await expect(ui.locator('#run-black')).toBeEnabled();
});

test('an offline helper still leaves the effect batch fully usable', async ({ page }) => {
  await page.route(HELPER + '/**', route => route.abort('connectionrefused'));
  const ui = await openPanel(page, TRUSTED, { batchPlan: BLACK_BATCH_PLAN });
  await postBatchSelection(page, BATCH_SOURCES, BATCH_SKIPPED);
  await ui.locator('#quick-smart').click();
  await ui.locator('#helper-panel > summary').click();
  await ui.locator('#helper-token').fill('a'.repeat(64));
  await ui.getByRole('button', { name: '配对并连接' }).click();
  await expect(ui.locator('#helper-state')).toHaveText(/未连接/);

  await runEffect(ui, '去黑底');
  await expect.poll(() => page.evaluate(() => window.batchInfos.length)).toBe(2);
  await expect(ui.locator('#batch-counts')).toHaveText('成功 2 · 跳过 1 · 失败 0');
  await expect(ui.locator('#batch-progress')).toHaveText('已处理 3 / 3');
  await expect(ui.locator('#batch-summary')).toContainText('原图与已有结果未修改');
});

test('展开窗口真实响应 panel-resize，页签和更多设置改变高度而悬停不改变', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const size = () => ui.locator('body').evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await expect.poll(size).toEqual({ width: 440, height: 200 });
  await postSelection(page);
  await ui.locator('#quick-effect').click();
  const compact = (await size()).height;
  await ui.locator('#effect-settings > summary').click();
  await expect.poll(async () => (await size()).height).toBeGreaterThan(compact);
  const expanded = (await size()).height;
  expect(expanded).toBeLessThanOrEqual(624);
  await ui.locator('#quick-white-bg').hover();
  await page.waitForTimeout(100);
  expect((await size()).height).toBe(expanded);
  await ui.locator('#effect-settings > summary').click();
  await expect.poll(async () => (await size()).height).toBe(compact);
  await ui.locator('#quick-toggle').click();
  await expect.poll(size).toEqual({ width: 440, height: 72 });
});

test('live Figma theme tokens override the system theme without resetting controls', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  await runEffect(ui, '去黑底');
  await page.mouse.move(0, 0);
  const applyTheme = (name, palette) => ui.locator('html').evaluate((root, theme) => {
    root.classList.remove('figma-light', 'figma-dark');
    root.classList.add('figma-' + theme.name);
    let style = root.querySelector('#figma-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'figma-style';
      document.head.appendChild(style);
    }
    style.textContent = ':root{' + Object.entries(theme.palette).map(([key, value]) =>
      `--figma-color-${key}:${value}`
    ).join(';') + '}';
  }, { name, palette });

  await applyTheme('light', { bg: '#ffffff', 'bg-secondary': '#f5f5f5', 'bg-tertiary': '#e6e6e6', 'bg-selected': '#e5f4ff' });
  await expect(ui.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(ui.locator('#quick-bar')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(ui.locator('#quick-white-bg')).toHaveCSS('color', 'rgb(34, 34, 34)');
  await expect(ui.locator('html')).toHaveCSS('color-scheme', 'light');
  await expect(ui.locator('#run-black')).toHaveCSS('background-color', 'rgb(229, 244, 255)');
  await expect(ui.locator('#preview-wrap')).toHaveCSS('background-image', /rgb\(230, 230, 230\)/);

  await applyTheme('dark', { bg: '#2c2c2c', 'bg-secondary': '#383838', 'bg-tertiary': '#444444', 'bg-selected': '#203d53' });
  await expect(ui.locator('body')).toHaveCSS('background-color', 'rgb(44, 44, 44)');
  await expect(ui.locator('#quick-bar')).toHaveCSS('background-color', 'rgb(44, 44, 44)');
  await expect(ui.locator('#quick-white-bg')).toHaveCSS('color', 'rgb(245, 245, 245)');
  await expect(ui.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(ui.locator('#run-black')).toHaveCSS('background-color', 'rgb(32, 61, 83)');
  await expect(ui.locator('#run-black')).toHaveAttribute('aria-pressed', 'true');
});

// #54：白底抠图作为第三种抠图方式，与特效、智能并列，复用同一批次与写回。
const PURE_WHITE_PIXELS = [
  [255, 255, 255, 255], [255, 255, 255, 255],
  [255, 255, 255, 255], [255, 255, 255, 255]
];

test('白底抠图 is disabled without a selection, then posts mode white-bg and returns a transparent PNG', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const whiteBg = ui.locator('#panel-matting').getByRole('button', { name: '白底抠图', exact: true });

  // 没有选区：入口可见但禁用，与特效、智能按钮一致。
  await expect(whiteBg).toBeVisible();
  await expect(whiteBg).toBeDisabled();
  await expect(ui.locator('#run-effect')).toBeDisabled();

  // 选中图片后启用；白底抠图不依赖本机助手。
  await postSelection(page, PURE_WHITE_PIXELS);
  await expect(whiteBg).toBeEnabled();
  await expect(ui.locator('#run-black')).toBeEnabled();

  // 点击后发出的请求模式必须是 white-bg，而不是特效的黑底/白底或智能。
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-art', mode: 'white-bg' }]);

  // 真实跑通：2 × 2 纯白源图整张都判为背景，回传 PNG 的 alpha 全为 0、尺寸不变。
  await expect.poll(() => page.evaluate(() => window.resultInfo && window.resultInfo.pixels.map(pixel => pixel[3])))
    .toEqual([0, 0, 0, 0]);
  await expect.poll(() => page.evaluate(() => window.resultInfo && [window.resultInfo.width, window.resultInfo.height]))
    .toEqual([2, 2]);
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toEqual({ token: 1, failed: false, background: null });

  // 回贴期间按钮保持禁用，主线程回传完成后恢复可用。
  await expect(whiteBg).toBeDisabled();
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: true,
    message: '✅ 已生成「光效底图 白底抠图」，尺寸 2 × 2，位于原图右侧；原图未修改。'
  }));
  await expect(whiteBg).toBeEnabled();
  await expect(ui.locator('#status')).toContainText('白底抠图');
  await expect(ui.locator('#status')).toContainText('原图未修改');
});

// 白底抠图的兜底：四边看不出白底时不能静默产出一张和原图差不多的结果。
// 200 × 200 黑白棋盘本身就能让泛洪一个像素都播不开。
const GRADIENT_SIDE = 200;

async function postGradientSelection(page) {
  await page.evaluate(async side => {
    const pixels = new Array(side * side);
    for (let y = 0; y < side; y += 1) {
      // 黑白棋盘：相邻像素差 255（远超容差 24），泛洪在内部一个像素都播不开，
      // 只有被强制当背景的最外 1px 会透明。
      for (let x = 0; x < side; x += 1) {
        const v = (x + y) % 2 === 0 ? 0 : 255;
        pixels[y * side + x] = [v, v, v, 255];
      }
    }
    const bytes = await window.makePngSized(side, side, pixels);
    window.splitSources = null;
    window.sourceBytes = bytes;
    window.sourceMeta = { name: '渐变底图', layerWidth: side, layerHeight: side, imageWidth: side, imageHeight: side };
    window.postToUI({
      type: 'selection', state: 'ready',
      source: { id: 'panel-art', name: '渐变底图', layerWidth: side, layerHeight: side,
        imageWidth: side, imageHeight: side },
      bytes
    });
  }, GRADIENT_SIDE);
}

test('白底抠图：四边不是白底时不生成图层，并说明原因', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postGradientSelection(page);

  await ui.locator('#panel-matting').getByRole('button', { name: '白底抠图', exact: true }).click();

  // 只去掉了不到 1% 的像素：按兜底规则失败，不编码、不回传字节。
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toMatchObject({ failed: true });
  await expect(ui.locator('#status')).toContainText('白底');
});

// #55：图标拆分 Tab 从占位变成可用能力：单张白底合图 → 抠底 → 拆图 → 逐个编码回传。
test('图标拆分 turns one white montage into icon PNGs and reports the result', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });

  await ui.getByRole('tab', { name: '图标拆分' }).click();
  await expect(splitButton).toBeVisible();
  await expect(splitButton).toBeDisabled();
  await expect(ui.locator('#panel-split')).toBeVisible();
  await expect(ui.locator('#panel-matting')).toBeHidden();
  await expect(ui.locator('#split-hint')).toContainText('图标合图');

  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await expect(ui.locator('#split-source-name')).toHaveText('图标合图');
  await expect(ui.locator('#split-source-size')).toHaveText('源图 240 × 140 · 图层 240 × 140');
  await expect(ui.locator('#split-preview-wrap')).toBeVisible();
  await expect(splitButton).toBeEnabled();

  await splitButton.click();
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'montage', mode: 'split' }]);

  // 两个图标按内容紧贴裁边：白底抠图会收掉 1px 边缘，所以 80 × 80 的方块裁成 78 × 78。
  await expect.poll(() => page.evaluate(() => window.splitResult && window.splitResult.length)).toBe(2);
  const icons = await page.evaluate(() => window.splitResult.map(icon => ({
    x: icon.x, y: icon.y, width: icon.width, height: icon.height,
    firstAlpha: icon.pixels[0][3], pixelCount: icon.pixels.length
  })));
  expect(icons.map(icon => [icon.x, icon.y, icon.width, icon.height]))
    .toEqual([[21, 21, 78, 78], [141, 31, 78, 78]]);
  expect(icons.map(icon => icon.pixelCount)).toEqual([78 * 78, 78 * 78]);
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toEqual({ token: 1, failed: false, background: null });

  // 主线程回 done 后，面板状态与结果卡片反映拆出的图标数量。
  const token = await page.evaluate(() => window.resultMessages.at(-1).token);
  await page.evaluate(doneToken => window.postToUI({
    type: 'done', token: doneToken, itemIndex: 0, total: 1, ok: true, icons: 2,
    message: '✅ 已从「图标合图」拆出 2 个图标，位于合图右侧；原合图未修改。'
  }), token);
  await expect(ui.locator('#status')).toContainText('拆出 2 个图标');
  await expect(ui.locator('#status')).toContainText('原合图未修改');
  await expect(ui.locator('#split-result')).toBeHidden();
  await expect(ui.locator('#split-count')).toHaveText('2 个图标');
  await expect(splitButton).toBeEnabled();
  await ui.getByRole('button', { name: '查看拆分结果' }).click();
  await expect(ui.locator('#status')).toBeVisible();
  await expect(ui.locator('#status')).toContainText('2 个图标');
  await expect(ui.locator('#status')).toBeFocused();
});

// #56：图标拆分支持多选批量，每张合图各自处理并在批次清单里逐项报告。
test('图标拆分 支持多选批量，清单逐项处理且每张各自成块', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  await postSplitMontages(page, [
    {
      id: 'montage-a', name: '合图A', width: 240, height: 140,
      rects: [{ x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] }]
    },
    {
      id: 'montage-b', name: '合图B', width: 240, height: 140,
      rects: [{ x: 30, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }]
    }
  ]);
  await expect(ui.locator('#split-source-name')).toHaveText('已选中 2 张合图');
  await expect(ui.locator('#split-hint')).toBeHidden();
  await expect(splitButton).toBeEnabled();

  // 批次清单在两个 Tab 都可见，便于核对逐项结果。
  await expect(ui.locator('#batch-panel')).toBeVisible();
  await expect(ui.locator('#batch-list')).toContainText('合图A');
  await expect(ui.locator('#batch-list')).toContainText('合图B');

  await splitButton.click();
  await expect.poll(() => page.evaluate(() => window.splitStarts)).toEqual([{
    sourceId: null, sourceIds: ['montage-a', 'montage-b'], splitMode: 'auto', tiles: { size: 128, mode: 'normalize' }
  }]);

  await expect.poll(() => page.evaluate(() => window.splitRuns.length)).toBe(2);
  expect(await page.evaluate(() => window.splitRuns.map(run =>
    run.icons.map(icon => [icon.width, icon.height])))).toEqual([[[78, 78]], [[78, 78]]]);
  await expect(ui.locator('#batch-progress')).toHaveText('已处理 2 / 2');
  await expect(ui.locator('#batch-counts')).toHaveText('成功 2 · 跳过 0 · 失败 0');
  await expect(ui.locator('#batch-list .batch-row.success')).toHaveCount(2);
  await expect(ui.locator('#batch-summary')).toContainText('成功 2 张');
  await expect(ui.locator('#batch-summary')).toContainText('共拆出 2 个图标');
  await expect(ui.locator('#batch-summary')).toContainText('原合图与已有结果未修改');
  await expect(ui.locator('#split-count')).toHaveText('2 个图标 · 2 个副本');
  await expect(splitButton).toBeEnabled();

  const metrics = await ui.locator('body').evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);

  // 切回抠图 Tab：同一选区仍可做特效抠图；切换本身不发 start。
  await ui.getByRole('tab', { name: '白底抠图', exact: true }).click();
  await expect(ui.locator('#panel-matting')).toBeVisible();
  await expect(ui.locator('#panel-split')).toBeHidden();
  await expect(ui.locator('#run-black')).toBeEnabled();
  expect(await page.evaluate(() => window.startMessages.length)).toBe(1);
});

test('图标拆分 rejects a non-uniform white background in 白底抠图 mode without outputting icons', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  // 左半 255、右半 160 的底：有明显亮度差，不是均匀白底；显式选白底抠图后不进入抠图与拆分。
  await page.evaluate(async () => {
    const width = 240;
    const height = 140;
    const pixels = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        pixels.push(x < 120 ? [255, 255, 255, 255] : [160, 160, 160, 255]);
      }
    }
    const bytes = await window.makePngSized(width, height, pixels);
    const source = {
      id: 'montage', name: '不均白底合图', layerWidth: width, layerHeight: height,
      imageWidth: width, imageHeight: height
    };
    window.splitSources = [{ source, bytes }];
    window.postToUI({ type: 'selection', state: 'ready', sources: [source], source, bytes, total: 1 });
  });
  await expect(splitButton).toBeEnabled();
  await ui.locator('#split-mode-white').click();
  await expect(ui.locator('#split-mode-white')).toHaveAttribute('aria-pressed', 'true');
  await splitButton.click();
  await expect.poll(() => page.evaluate(() => window.splitStarts.at(-1)))
    .toMatchObject({ splitMode: 'white' });

  await expect.poll(() => page.evaluate(() => window.resultFailure)).toContain('不是均匀白底');
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toEqual({ token: 1, failed: true, background: null });
  expect(await page.evaluate(() => window.splitResult)).toBeNull();
  await expect(ui.locator('#status')).toContainText('均匀白底');
  await expect(splitButton).toBeEnabled();
});

// #55：图标拆分对拆不出的合图给出「疑似白缝不足」，不输出任何图标。
test('图标拆分：单个大图标也输出一个图标，并提示只拆出 1 个', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  // 一个 420 × 160 的深色面板：单块、任一边 > 300px。它本身就是一个图标，
  // 不该按「疑似白缝不足」整张失败。
  await postSplitMontage(page, 500, 300, [
    { x: 40, y: 70, w: 420, h: 160, rgba: [20, 20, 20, 255] }
  ]);
  await expect(splitButton).toBeEnabled();
  await splitButton.click();

  await expect.poll(() => page.evaluate(() => window.splitResult && window.splitResult.length)).toBe(1);
  expect(await page.evaluate(() => window.resultFailure)).toBeNull();
  // 回执带上 singleBlock，主线程据此在成功提示里补「只拆出 1 个图标」。
  await expect.poll(() => page.evaluate(() => window.splitSingleBlock)).toBe(true);
  await expect(splitButton).toBeEnabled();
  await expect(ui.locator('#quick-status')).toHaveText('拆分结果需检查白缝');
  await ui.getByRole('button', { name: '查看拆分提示' }).click();
  await expect(ui.locator('#status')).toBeVisible();
  const output = await page.evaluate(() => window.splitResult[0]);
  expect(output.width).toBeGreaterThan(300);
  await expect(ui.locator('#status')).toContainText(output.width + ' × ' + output.height);
  await expect(ui.locator('#status')).toContainText('300px');
  await expect(ui.locator('#status')).toContainText('补白缝');
});

test('图标拆分 fails with 疑似白缝不足 and returns no icons when nothing is segmentable', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  // 一张已经是全透明的合图：没有可拆的前景块，按「疑似白缝不足」失败，不输出任何图标。
  await postSplitMontage(page, 400, 200, []);
  await page.evaluate(async () => {
    const pixels = new Array(400 * 200).fill([0, 0, 0, 0]);
    window.sourceBytes = await window.makePngSized(400, 200, pixels);
  });
  await expect(splitButton).toBeEnabled();
  await splitButton.click();

  await expect.poll(() => page.evaluate(() => window.resultFailure)).toContain('疑似白缝不足');
  await expect.poll(() => page.evaluate(() => window.resultMessages.at(-1)))
    .toEqual({ token: 1, failed: true, background: null });
  expect(await page.evaluate(() => window.splitResult)).toBeNull();
  await expect(ui.locator('#status')).toContainText('疑似白缝不足');
  await expect(splitButton).toBeEnabled();
});

test('图标拆分 四种输出模式互斥，默认视觉对齐，技能裁切藏在更多设置', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  // 默认：自动抠图、视觉对齐、更多设置收起。
  await expect(ui.locator('#split-mode-auto')).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#split-mode-white')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#split-mode-model')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#split-advanced-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(ui.locator('#split-advanced-body')).toBeHidden();
  await expect(ui.locator('#split-output-normalize')).toHaveAttribute('aria-pressed', 'true');

  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await expect(splitButton).toBeEnabled();

  async function run(mode) {
    if (mode) await ui.locator('#split-output-' + mode).click();
    await splitButton.click();
    await expect(splitButton).toBeEnabled();
    return page.evaluate(() => ({
      params: window.splitStarts.at(-1).tiles,
      tiles: window.splitRuns.at(-1).tiles
    }));
  }
  const aligned = await run();
  expect(aligned.params).toEqual({ size: 128, mode: 'normalize' });
  expect(aligned.tiles).toHaveLength(2);
  expect(aligned.tiles[0].visibleArea).toBeGreaterThan(8000);
  expect(aligned.tiles[0].visibleArea).toBeLessThan(8500);
  const fitted = await run('fit');
  expect(fitted.params).toEqual({ size: 128, mode: 'fit' });
  expect(fitted.tiles[0].visibleArea).toBe(128 * 128);
  expect(await run('raw')).toEqual({ params: null, tiles: [] });
  await expect(ui.locator('#split-size-row')).toBeHidden();
  await expect(ui.locator('#split-count')).toHaveText('2 个图标');
  // 展开更多设置，切换到技能裁切，选圆角并修改比例。
  await ui.locator('#split-advanced-toggle').click();
  await expect(ui.locator('#split-advanced-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(ui.locator('#split-advanced-body')).toBeVisible();
  await ui.locator('#split-output-skill').click();
  await expect(ui.locator('#split-output-raw')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#split-output-normalize')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#split-tile-options')).toBeVisible();
  await expect(ui.locator('#split-tile-size')).toHaveValue('128');
  await expect(ui.locator('#split-shape-square')).toHaveAttribute('aria-pressed', 'true');
  // 圆形 / 圆角都不显示圆角比例，只有圆角显示。
  await ui.locator('#split-shape-circle').click();
  await expect(ui.locator('#split-shape-circle')).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#split-radius-row')).toBeHidden();
  await ui.locator('#split-shape-rounded').click();
  await expect(ui.locator('#split-radius-row')).toBeVisible();
  await ui.locator('#split-radius').fill('0.2');
  await ui.locator('#split-advanced-toggle').click();
  await expect(ui.locator('#split-advanced-body')).toBeHidden();
  await expect(ui.locator('#split-settings-summary')).toHaveText('技能裁切 · 圆角');

  await splitButton.click();
  await expect.poll(() => page.evaluate(() => window.splitStarts.length)).toBe(4);
  await expect.poll(() => page.evaluate(() => window.splitStarts.at(-1))).toEqual({
    sourceId: 'montage', sourceIds: ['montage'], splitMode: 'auto',
    tiles: { size: 128, shape: 'rounded', radiusRatio: 0.2 }
  });
  await expect.poll(() => page.evaluate(() => window.splitRuns.length)).toBe(1);

  const tiles = await page.evaluate(() => window.splitRuns.at(-1).tiles);
  expect(tiles.map(tile => [tile.width, tile.height])).toEqual([[128, 128], [128, 128]]);
  for (const tile of tiles) {
    expect(tile.cornerAlpha).toBe(0);
    expect(tile.centerAlpha).toBeGreaterThan(0);
  }
  await expect(ui.locator('#split-count')).toHaveText('2 个图标 · 2 个副本');
  await expect(ui.locator('#batch-summary')).toContainText('2 个统一尺寸副本');
  await expect(splitButton).toBeEnabled();
});

// #56：自动模式对白底合图不调用助手；非白底需要模型而助手离线时该项失败并提示启动助手。
test('助手离线时自动模式的白底合图仍可拆分，非白底合图失败并提示启动助手', async ({ page }) => {
  const helperPaths = [];
  await page.route(HELPER + '/**', route => {
    helperPaths.push(new URL(route.request().url()).pathname);
    return route.abort('connectionrefused');
  });
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await expect(splitButton).toBeEnabled();
  await splitButton.click();
  await expect.poll(() => page.evaluate(() => window.splitRuns.length)).toBe(1);
  expect(await page.evaluate(() => window.splitRuns[0].icons.length)).toBe(2);
  expect(helperPaths.filter(path => path === '/v1/matting')).toHaveLength(0);
  // 不需要助手的白底拆分成功时不出现助手恢复入口（#80）。
  await expect(ui.locator('#helper-recovery')).toBeHidden();

  // 彩色底：自动模式判为非白底，需要智能模型；助手离线时该项失败并提示启动助手。
  await page.evaluate(async () => {
    const width = 240;
    const height = 140;
    const pixels = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        pixels.push([40 + (x % 180), 90, 160, 255]);
      }
    }
    const bytes = await window.makePngSized(width, height, pixels);
    const source = {
      id: 'color-montage', name: '彩色底合图', layerWidth: width, layerHeight: height,
      imageWidth: width, imageHeight: height
    };
    window.splitSources = [{ source, bytes }];
    window.postToUI({ type: 'selection', state: 'ready', sources: [source], source, bytes, total: 1 });
  });
  await expect(splitButton).toBeEnabled();
  await splitButton.click();

  await expect.poll(() => page.evaluate(() => window.resultFailure)).toContain('智能模型');
  await expect.poll(() => page.evaluate(() => window.resultFailure)).toContain('启动本机智能抠图助手');
  await expect.poll(() => page.evaluate(() => window.splitStarts.length)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.splitRuns.length)).toBe(1);
  expect(await page.evaluate(() => window.splitRuns.at(-1).icons)).toEqual([]);
  await expect(ui.locator('#status')).toContainText('启动本机智能抠图助手');
  // 需要助手的这项失败时，在可见位置给出「打开本机助手」（#80）。
  await expect(ui.locator('#helper-recovery')).toBeVisible();
  await expect(ui.locator('#helper-recovery').getByRole('button', { name: '打开本机助手' })).toBeVisible();
  await expect(splitButton).toBeEnabled();
});

// #56：抠图方式可选；显式选智能模型时即使白底也走助手，离线时提示启动助手。
test('图标拆分 可选智能模型，显式选择后按模型路径请求并在离线时提示启动助手', async ({ page }) => {
  await page.route(HELPER + '/**', route => route.abort('connectionrefused'));
  const ui = await openPanel(page, TRUSTED);
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  await expect(ui.locator('#split-mode-auto')).toHaveAttribute('aria-pressed', 'true');
  await ui.locator('#split-mode-model').click();
  await expect(ui.locator('#split-mode-model')).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#split-mode-auto')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#split-mode-white')).toHaveAttribute('aria-pressed', 'false');

  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await expect(splitButton).toBeEnabled();
  await splitButton.click();

  await expect.poll(() => page.evaluate(() => window.splitStarts.at(-1)))
    .toMatchObject({ splitMode: 'model' });
  await expect.poll(() => page.evaluate(() => window.resultFailure)).toContain('智能模型抠图失败');
  await expect.poll(() => page.evaluate(() => window.resultFailure)).toContain('启动本机智能抠图助手');
  expect(await page.evaluate(() => window.splitResult)).toBeNull();
  await expect(ui.locator('#status')).toContainText('启动本机智能抠图助手');
  await expect(splitButton).toBeEnabled();
});











// ---- 点选去镂空（#70）：缩略图入口 → 大图编辑 → 生成／取消 ----
// 17 × 17 白底甜甜圈：5–11 是 2px 厚黑环，环内 7–9 是 3 × 3 封闭白洞。
const DONUT_SIZE = 17;
function donutPixels() {
  const pixels = [];
  for (let y = 0; y < DONUT_SIZE; y += 1) {
    for (let x = 0; x < DONUT_SIZE; x += 1) {
      const inRing = x >= 5 && x <= 11 && y >= 5 && y <= 11;
      const inner = x >= 7 && x <= 9 && y >= 7 && y <= 9;
      pixels.push(inRing && !inner ? [0, 0, 0, 255] : [255, 255, 255, 255]);
    }
  }
  return pixels;
}

async function postDonutSelection(page) {
  await page.evaluate(async pixels => {
    const bytes = await window.makePngSized(17, 17, pixels);
    const source = {
      id: 'donut', name: '甜甜圈底图',
      layerWidth: 17, layerHeight: 17, imageWidth: 17, imageHeight: 17
    };
    window.editorFixture = { source, bytes };
    window.editorOpens = [];
    window.editorGenerates = [];
    window.editorCloses = [];
    window.editorBatchToken = null;
    window.editorResult = null;
    window.editorFailure = null;
    window.sourceBytes = bytes;
    window.splitSources = null;
    window.postToUI({ type: 'selection', state: 'ready', source, bytes });
  }, donutPixels());
}

/** 读大图预览画布上相对位置 (fx, fy) 的 alpha；棋盘格是 CSS 背景，不参与读回。 */
// #71：640 × 480 白底样图，三个黑块各含一个封闭白洞；只点前两个，第三个应保留。
const ZOOM_WIDTH = 640;
const ZOOM_HEIGHT = 480;
const ZOOM_HOLES = [{ x: 55, y: 55 }, { x: 215, y: 55 }];
const ZOOM_KEEP = { x: 135, y: 175 };
async function postZoomSelection(page) {
  await page.evaluate(async () => {
    // 白底 + 三个 31 × 31 黑块；每块中间的 11 × 11 白洞与边框不连通。
    const bytes = await window.makeMontage(640, 480, [
      { x: 40, y: 40, w: 31, h: 31, rgba: [0, 0, 0, 255] },
      { x: 50, y: 50, w: 11, h: 11, rgba: [255, 255, 255, 255] },
      { x: 200, y: 40, w: 31, h: 31, rgba: [0, 0, 0, 255] },
      { x: 210, y: 50, w: 11, h: 11, rgba: [255, 255, 255, 255] },
      { x: 120, y: 160, w: 31, h: 31, rgba: [0, 0, 0, 255] },
      { x: 130, y: 170, w: 11, h: 11, rgba: [255, 255, 255, 255] }
    ]);
    const source = {
      id: 'two-holes', name: '双孔底图',
      layerWidth: 640, layerHeight: 480, imageWidth: 640, imageHeight: 480
    };
    window.editorFixture = { source, bytes };
    window.editorOpens = [];
    window.editorGenerates = [];
    window.editorCloses = [];
    window.editorBatchToken = null;
    window.editorResult = null;
    window.editorFailure = null;
    window.sourceBytes = bytes;
    window.splitSources = null;
    window.postToUI({ type: 'selection', state: 'ready', source, bytes });
  });
}

/** 读取预览 iframe 内的精确 DOMRect；Playwright 的 boundingBox 会取整到 1/8px。 */
async function editorBoxes(ui, page) {
  const frame = await page.locator('iframe[title="bridge"]').boundingBox();
  const read = locator => locator.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  const stage = await read(ui.locator('#editor-stage'));
  const canvas = await read(ui.locator('#editor-canvas'));
  return {
    frame, stage, canvas,
    pageCanvas: { x: frame.x + canvas.x, y: frame.y + canvas.y, width: canvas.width, height: canvas.height }
  };
}

/** 指针在画布上的位置对应的原图坐标（不取整），用来量缩放锚点是否漂移。 */
function editorSourceAt(canvas, client) {
  return {
    x: (client.x - canvas.x) / canvas.width * ZOOM_WIDTH,
    y: (client.y - canvas.y) / canvas.height * ZOOM_HEIGHT
  };
}

/** 原图某个像素中心在页面上的位置，供真实鼠标点选。 */
function editorClientAt(canvas, x, y) {
  return {
    x: canvas.x + (x + 0.5) / ZOOM_WIDTH * canvas.width,
    y: canvas.y + (y + 0.5) / ZOOM_HEIGHT * canvas.height
  };
}

/** 从大图预览画布读回原图某个像素的 alpha（棋盘格是 CSS 背景，不参与读回）。 */
async function canvasAlphaAtSource(ui, x, y) {
  return ui.locator('#editor-canvas').evaluate((canvas, point) => {
    const context = canvas.getContext('2d');
    const px = Math.min(canvas.width - 1, Math.max(0,
      Math.floor((point.x + 0.5) / point.width * canvas.width)));
    const py = Math.min(canvas.height - 1, Math.max(0,
      Math.floor((point.y + 0.5) / point.height * canvas.height)));
    return context.getImageData(px, py, 1, 1).data[3];
  }, { x, y, width: ZOOM_WIDTH, height: ZOOM_HEIGHT });
}

async function canvasAlpha(ui, fx, fy) {
  return ui.locator('#editor-canvas').evaluate((canvas, point) => {
    const context = canvas.getContext('2d');
    const x = Math.round(point.fx * (canvas.width - 1));
    const y = Math.round(point.fy * (canvas.height - 1));
    return context.getImageData(x, y, 1, 1).data[3];
  }, { fx, fy });
}

test('点选去镂空：打开大图、点掉内洞，只有生成结果才回传透明 PNG', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await postDonutSelection(page);
  await expect(ui.locator('#preview-wrap')).toBeVisible();
  await ui.locator('#quick-hole').click();
  const entry = ui.locator('#open-editor');
  await expect(entry).toBeVisible();

  await entry.click();
  await expect.poll(() => page.evaluate(() => window.editorOpens)).toEqual([{ sourceId: 'donut' }]);
  await expect(ui.locator('#editor')).toBeVisible();
  await expect(ui.locator('#quick-status-bar')).toBeHidden();
  await expect(ui.locator('#editor-name')).toHaveText('甜甜圈底图');
  await expect(ui.locator('#editor-meta')).toHaveText('抠图原图 17 × 17');

  // 打开即显示现有白底抠图结果：外部白底透明，内部白洞保留。
  expect(await canvasAlpha(ui, 0.02, 0.02)).toBe(0);
  expect(await canvasAlpha(ui, 0.5, 0.5)).toBe(255);
  await expect(ui.locator('#editor-generate')).toBeEnabled();
  await expect(ui.locator('#editor-undo')).toBeDisabled();

  // 点内洞中心 (8, 8)：预览立即变透明，但还没有任何回写。
  await ui.locator('#editor-canvas').click();
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 1 处镂空');
  expect(await canvasAlpha(ui, 0.5, 0.5)).toBe(0);
  await expect(ui.locator('#editor-undo')).toBeEnabled();
  expect(await page.evaluate(() => window.editorGenerates)).toEqual([]);
  expect(await page.evaluate(() => window.resultOffsets)).toEqual([]);

  // 生成结果：点选坐标按原图像素回传，结果按内容包围盒裁到 7 × 7、偏移 (5, 5)。
  await ui.locator('#editor-generate').click();
  await expect.poll(() => page.evaluate(() => window.editorGenerates))
    .toEqual([{ token: 701, holes: [{ x: 8, y: 8 }], trim: true }]);
  await expect.poll(() => page.evaluate(() => window.editorResult && window.editorResult.width)).toBe(5);
  const result = await page.evaluate(() => ({
    width: window.editorResult.width,
    height: window.editorResult.height,
    corner: window.editorResult.pixels[0],
    center: window.editorResult.pixels[2 * 5 + 2],
    offset: window.resultOffsets.at(-1)
  }));
  // 点掉内洞后只有四个内缘斜角像素还有内容：内容包围盒是原图 6–10。
  expect([result.width, result.height]).toEqual([5, 5]);
  expect(result.offset).toMatchObject({ offsetX: 6, offsetY: 6 });
  expect(result.center[3]).toBe(0);
  // 内缘按同一套软边衰减：环内斜角到新背景的 chamfer 距离 √2 → α=88。
  expect(result.corner).toEqual([0, 0, 0, 88]);
  // 生成不走普通抠图按钮那条 start 消息。
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);

  await expect(ui.locator('#editor')).toBeHidden();
  await expect(ui.locator('#quick-status-bar')).toBeVisible();
  await expect(ui.locator('#status')).toContainText('已生成');
  await expect(ui.locator('#status')).toContainText('原图未修改');

  // 再点明确的镂空执行入口，新会话从白底抠图结果开始；缩略图不执行。
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();
  await expect(ui.locator('#editor-undo')).toBeDisabled();
  expect(await page.evaluate(() => window.editorOpens.length)).toBe(2);
  await ui.locator('#editor-cancel').click();
  await expect(ui.locator('#editor')).toBeHidden();
});

test('点选去镂空：非白底与已透明有提示，撤销回退，取消不写入且不同页改选不换图', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await postDonutSelection(page);
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();

  // 黑环上的点不通过现有白底判定：提示且不改图。
  const box = await ui.locator('#editor-canvas').boundingBox();
  await page.mouse.click(box.x + box.width * (6.5 / DONUT_SIZE), box.y + box.height * (8.5 / DONUT_SIZE));
  await expect(ui.locator('#editor-status')).toContainText('不是白底');
  await expect(ui.locator('#editor-undo')).toBeDisabled();
  expect(await canvasAlpha(ui, 0.5, 0.5)).toBe(255);

  // 点掉内洞后再次点同一处：已透明，不进入撤销历史。
  await ui.locator('#editor-canvas').click();
  await expect(ui.locator('#editor-undo')).toBeEnabled();

  // 内缘被收边归零的黑环像素不是透明背景：提示必须按核心结论说颜色不符，
  // 不能因为预览 alpha=0 就误报「已经是透明区域」。
  const innerEdge = await imagePixelPoint(ui, 6, 8, DONUT_SIZE);
  await page.mouse.click(innerEdge.x, innerEdge.y);
  await expect(ui.locator('#editor-status')).toContainText('不是白底');
  await expect(ui.locator('#editor-status')).not.toContainText('已经是透明区域');
  expect(await canvasAlpha(ui, 6.5 / DONUT_SIZE, 8.5 / DONUT_SIZE)).toBe(0);
  await expect(ui.locator('#editor-undo')).toBeEnabled();

  // 再点同一洞中心：这次确实是已透明背景，交给核心 outcome 判定。
  await ui.locator('#editor-canvas').click();
  await expect(ui.locator('#editor-status')).toContainText('已经是透明区域');

  // 撤销回到上一有效点选（这里回到基准白底抠图结果）。
  await ui.locator('#editor-undo').click();
  await expect(ui.locator('#editor-status')).toContainText('回到白底抠图结果');
  expect(await canvasAlpha(ui, 0.5, 0.5)).toBe(255);
  await expect(ui.locator('#editor-undo')).toBeDisabled();

  // 同页改选另一张图：大图仍是打开时那张。
  await page.evaluate(async pixels => {
    const bytes = await window.makePng(pixels);
    window.postToUI({
      type: 'selection', state: 'ready',
      source: {
        id: 'other-art', name: '另一张底图',
        layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2
      },
      bytes
    });
  }, SOURCE_PIXELS);
  await expect(ui.locator('#editor-name')).toHaveText('甜甜圈底图');

  await ui.locator('#editor-cancel').click();
  await expect(ui.locator('#editor')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.editorCloses.length)).toBe(1);
  expect(await page.evaluate(() => window.editorGenerates)).toEqual([]);
  expect(await page.evaluate(() => window.editorResult)).toBeNull();
  await expect(ui.locator('#source-name')).toHaveText('另一张底图');
  await expect(ui.locator('#status')).toContainText('已取消');
});

test('点选去镂空：取消回执带中性取消语义，不显示成功态（#69）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await postDonutSelection(page);
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();

  // 主线程回执带 cancelled 语义：UI 用普通样式显示取消，不当作成功也不当失败。
  await page.evaluate(() => window.postToUI({
    type: 'editor-closed', token: 701, ok: false, cancelled: true,
    message: '已取消大图编辑，未生成图层；原图未修改。'
  }));
  await expect(ui.locator('#editor')).toBeHidden();
  await expect(ui.locator('#status')).toContainText('已取消大图编辑，未生成图层');
  await expect(ui.locator('#status')).not.toHaveClass(/ok/);
  await expect(ui.locator('#status')).not.toHaveClass(/error/);
});

test('点选去镂空：大图适应窗口，滚轮以指针为锚点缩放，拖动只平移不误点（#71）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await postZoomSelection(page);
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();

  // 打开时适应可用窗口：画布完整落在舞台内，并大致居中。
  const opened = await editorBoxes(ui, page);
  expect(opened.canvas.width).toBeGreaterThan(0);
  expect(opened.canvas.height).toBeGreaterThan(0);
  expect(opened.canvas.x).toBeGreaterThanOrEqual(opened.stage.x - 0.5);
  expect(opened.canvas.y).toBeGreaterThanOrEqual(opened.stage.y - 0.5);
  expect(opened.canvas.x + opened.canvas.width).toBeLessThanOrEqual(opened.stage.x + opened.stage.width + 0.5);
  expect(opened.canvas.y + opened.canvas.height).toBeLessThanOrEqual(opened.stage.y + opened.stage.height + 0.5);
  expect(Math.abs((opened.canvas.x + opened.canvas.width / 2) - (opened.stage.x + opened.stage.width / 2)))
    .toBeLessThan(2);
  expect(Math.abs((opened.canvas.y + opened.canvas.height / 2) - (opened.stage.y + opened.stage.height / 2)))
    .toBeLessThan(2);

  // 滚轮缩放以指针为锚点：同一个屏幕位置下的原图坐标不能漂移。
  // 鼠标坐标在 CDP 里是整数 CSS 像素：取一个整点，量缩放前后该点下的原图坐标。
  const anchor = { x: 125, y: 228 };
  const anchorSource = editorSourceAt(opened.canvas, anchor);
  await page.mouse.move(opened.frame.x + anchor.x, opened.frame.y + anchor.y);
  await page.mouse.wheel(0, -120);
  const zoomed = await editorBoxes(ui, page);
  expect(zoomed.canvas.width).toBeGreaterThan(opened.canvas.width);
  const zoomedSource = editorSourceAt(zoomed.canvas, anchor);
  expect(Math.abs(zoomedSource.x - anchorSource.x)).toBeLessThan(0.05);
  expect(Math.abs(zoomedSource.y - anchorSource.y)).toBeLessThan(0.05);

  // 从第二个洞的中心开始拖动：只平移视图，不触发去镂空。
  const dragFrom = editorClientAt(zoomed.canvas, ZOOM_HOLES[1].x, ZOOM_HOLES[1].y);
  await page.mouse.move(zoomed.frame.x + dragFrom.x, zoomed.frame.y + dragFrom.y);
  await page.mouse.down();
  await page.mouse.move(zoomed.frame.x + dragFrom.x + 28, zoomed.frame.y + dragFrom.y - 18, { steps: 6 });
  await page.mouse.up();
  await expect(ui.locator('#editor-undo')).toBeDisabled();
  await expect(ui.locator('#editor-status')).not.toContainText('已点掉');
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[1].x, ZOOM_HOLES[1].y)).toBe(255);

  // 平移后按原图坐标点选：只去掉第二个洞，第一个洞与保留白区不变。
  const panned = await editorBoxes(ui, page);
  expect(Math.abs((panned.canvas.x - zoomed.canvas.x) - 28)).toBeLessThan(2);
  expect(Math.abs((panned.canvas.y - zoomed.canvas.y) + 18)).toBeLessThan(2);
  const picked = editorClientAt(panned.canvas, ZOOM_HOLES[1].x, ZOOM_HOLES[1].y);
  await page.mouse.click(panned.frame.x + picked.x, panned.frame.y + picked.y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 1 处镂空');
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[1].x, ZOOM_HOLES[1].y)).toBe(0);
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[0].x, ZOOM_HOLES[0].y)).toBe(255);
  expect(await canvasAlphaAtSource(ui, ZOOM_KEEP.x, ZOOM_KEEP.y)).toBe(255);
});

test('点选去镂空：连续点掉多个洞，撤销只回退最近一次，生成 PNG 与最终预览一致（#71）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await postZoomSelection(page);
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();

  // 先放大并平移，再在真实缩放/平移后的画布上连续点选。
  let boxes = await editorBoxes(ui, page);
  const zoomAt = editorClientAt(boxes.canvas, ZOOM_HOLES[0].x, ZOOM_HOLES[0].y);
  await page.mouse.move(boxes.frame.x + Math.round(zoomAt.x), boxes.frame.y + Math.round(zoomAt.y));
  await page.mouse.wheel(0, -160);
  boxes = await editorBoxes(ui, page);
  const dragFrom = editorClientAt(boxes.canvas, 100, 100);
  await page.mouse.move(boxes.frame.x + Math.round(dragFrom.x), boxes.frame.y + Math.round(dragFrom.y));
  await page.mouse.down();
  await page.mouse.move(boxes.frame.x + Math.round(dragFrom.x) + 24,
    boxes.frame.y + Math.round(dragFrom.y) + 12, { steps: 5 });
  await page.mouse.up();
  boxes = await editorBoxes(ui, page);

  const clickSource = async (x, y) => {
    const point = editorClientAt(boxes.canvas, x, y);
    await page.mouse.click(boxes.frame.x + Math.round(point.x), boxes.frame.y + Math.round(point.y));
  };

  // 依次点掉前两个洞；第三个白区不点，保持不透明。
  await clickSource(ZOOM_HOLES[0].x, ZOOM_HOLES[0].y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 1 处镂空');
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[0].x, ZOOM_HOLES[0].y)).toBe(0);
  await clickSource(ZOOM_HOLES[1].x, ZOOM_HOLES[1].y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 2 处镂空');
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[1].x, ZOOM_HOLES[1].y)).toBe(0);
  expect(await canvasAlphaAtSource(ui, ZOOM_KEEP.x, ZOOM_KEEP.y)).toBe(255);

  // 非底色与已透明点击都不改图，也不进入撤销历史。
  await clickSource(45, 55);
  await expect(ui.locator('#editor-status')).toContainText('不是白底');
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[0].x, ZOOM_HOLES[0].y)).toBe(0);
  await clickSource(ZOOM_HOLES[0].x, ZOOM_HOLES[0].y);
  await expect(ui.locator('#editor-status')).toContainText('已经是透明区域');

  // 撤销最近一次有效点选：只恢复第二个洞，第一个洞与保留白区不变。
  await ui.locator('#editor-undo').click();
  await expect(ui.locator('#editor-status')).toContainText('还剩 1 处');
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[0].x, ZOOM_HOLES[0].y)).toBe(0);
  expect(await canvasAlphaAtSource(ui, ZOOM_HOLES[1].x, ZOOM_HOLES[1].y)).toBe(255);
  expect(await canvasAlphaAtSource(ui, ZOOM_KEEP.x, ZOOM_KEEP.y)).toBe(255);

  // 生成前记下最终预览在这些点的 alpha，生成后逐点与真实 PNG 对照。
  const samplePoints = [
    ZOOM_HOLES[0], ZOOM_HOLES[1], ZOOM_KEEP,
    { x: 45, y: 55 }, { x: 100, y: 100 }
  ];
  const previewAlpha = [];
  for (const point of samplePoints) previewAlpha.push(await canvasAlphaAtSource(ui, point.x, point.y));

  await ui.locator('#editor-generate').click();
  await expect.poll(() => page.evaluate(() => window.editorResult && window.editorResult.width)).toBe(189);
  const result = await page.evaluate(() => ({
    width: window.editorResult.width,
    height: window.editorResult.height,
    pixels: window.editorResult.pixels,
    offset: window.resultOffsets.at(-1),
    generates: window.editorGenerates
  }));
  // 外部白底被去掉后，最外一圈黑边因收边 α=0，内容包围盒从 41 到 229／189。
  expect([result.width, result.height]).toEqual([189, 149]);
  expect(result.offset).toMatchObject({ offsetX: 41, offsetY: 41 });
  expect(result.generates).toHaveLength(1);
  expect(result.generates[0]).toMatchObject({ token: 701, trim: true });
  // 鼠标坐标取整后仍落在第一个洞内；只把这一处写进生成请求。
  expect(result.generates[0].holes).toHaveLength(1);
  expect(result.generates[0].holes[0].x).toBeGreaterThanOrEqual(50);
  expect(result.generates[0].holes[0].x).toBeLessThanOrEqual(60);
  expect(result.generates[0].holes[0].y).toBeGreaterThanOrEqual(50);
  expect(result.generates[0].holes[0].y).toBeLessThanOrEqual(60);
  const resultAlpha = samplePoints.map(point => {
    const x = point.x - result.offset.offsetX;
    const y = point.y - result.offset.offsetY;
    return result.pixels[y * result.width + x][3];
  });
  // 独立期望：第一个洞透明、第二个洞撤销后不透明、保留白区与主体不透明、外部背景透明。
  expect(resultAlpha).toEqual([0, 255, 255, 255, 0]);
  expect(resultAlpha).toEqual(previewAlpha);

  // 取消不写入：重新打开、点一个洞后取消，结果数量与回传的 PNG 都不变。
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();
  boxes = await editorBoxes(ui, page);
  await clickSource(ZOOM_HOLES[0].x, ZOOM_HOLES[0].y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 1 处镂空');
  await ui.locator('#editor-cancel').click();
  await expect(ui.locator('#editor')).toBeHidden();
  expect(await page.evaluate(() => window.resultOffsets.length)).toBe(1);
  expect(await page.evaluate(() => window.editorGenerates.length)).toBe(1);
  expect(await page.evaluate(() => [window.editorResult.width, window.editorResult.height])).toEqual([189, 149]);
});

// ---- 点选去镂空：适应窗口、缩放平移与连续点选（#71／#72） ----
// 33 × 33 白底图：4–28 是 3px 厚黑框，框内 7–25 被两道 3px 黑梁分成三个封闭白腔，
// A 7–10、B 14–18、C 22–25（y 7–25）。点掉 A 与 C 后，B 与远离内缘的黑框像素必须不变。
const PLATE_SIZE = 33;
function platePixels() {
  const pixels = [];
  for (let y = 0; y < PLATE_SIZE; y += 1) {
    for (let x = 0; x < PLATE_SIZE; x += 1) {
      const inFrame = x >= 4 && x <= 28 && y >= 4 && y <= 28;
      const frameBand = inFrame && (x <= 6 || x >= 26 || y <= 6 || y >= 26);
      const bar = y >= 7 && y <= 25 && ((x >= 11 && x <= 13) || (x >= 19 && x <= 21));
      pixels.push(frameBand || bar ? [0, 0, 0, 255] : [255, 255, 255, 255]);
    }
  }
  return pixels;
}

async function postPlateSelection(page) {
  await page.evaluate(async pixels => {
    const bytes = await window.makePngSized(33, 33, pixels);
    const source = {
      id: 'plate', name: '三腔底图',
      layerWidth: 33, layerHeight: 33, imageWidth: 33, imageHeight: 33
    };
    window.editorFixture = { source, bytes };
    window.editorOpens = [];
    window.editorGenerates = [];
    window.editorCloses = [];
    window.editorBatchToken = null;
    window.editorResult = null;
    window.editorFailure = null;
    window.sourceBytes = bytes;
    window.splitSources = null;
    window.postToUI({ type: 'selection', state: 'ready', source, bytes });
  }, platePixels());
}

/** 画布上某个原图像素中心的页面坐标：只读显示矩形，不依赖内部缩放状态。 */
async function imagePixelPoint(ui, x, y, size = PLATE_SIZE) {
  const box = await ui.locator('#editor-canvas').boundingBox();
  return { x: box.x + (x + 0.5) / size * box.width, y: box.y + (y + 0.5) / size * box.height };
}

/** 预览画布上某个原图像素中心的 alpha。 */
async function plateAlpha(ui, x, y, size = PLATE_SIZE) {
  return canvasAlpha(ui, (x + 0.5) / size, (y + 0.5) / size);
}

test('点选去镂空：打开即适应窗口，连续点掉两处、撤销保留先前修改，生成沿用原图与裁边规则', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await postPlateSelection(page);
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();

  // 适应窗口：33 × 33 按 min(可用宽, 可用高, 8) 放大并居中，不留空白偏移。
  const fit = await ui.locator('#editor-stage').evaluate(stage => {
    const canvas = document.getElementById('editor-canvas');
    return {
      stageWidth: stage.clientWidth, stageHeight: stage.clientHeight,
      canvasWidth: canvas.offsetWidth, canvasHeight: canvas.offsetHeight,
      // 画布用 transform 平移，offsetLeft 恒为 0；按实际矩形换算成内容框内偏移。
      left: canvas.getBoundingClientRect().left - stage.getBoundingClientRect().left - stage.clientLeft,
      top: canvas.getBoundingClientRect().top - stage.getBoundingClientRect().top - stage.clientTop
    };
  });
  const scale = Math.min(fit.stageWidth / PLATE_SIZE, fit.stageHeight / PLATE_SIZE, 8);
  expect(fit.canvasWidth).toBe(Math.round(PLATE_SIZE * scale));
  expect(fit.canvasHeight).toBe(Math.round(PLATE_SIZE * scale));
  expect(fit.left).toBe(Math.round((fit.stageWidth - PLATE_SIZE * scale) / 2));
  expect(fit.top).toBe(Math.round((fit.stageHeight - PLATE_SIZE * scale) / 2));
  await expect(ui.locator('#editor-meta')).toHaveText('抠图原图 33 × 33');

  // 打开即白底抠图结果：外部白底透明，三个内腔与黑框仍不透明；
  // 13 / 19 是两道黑梁靠内腔的一侧，16,6 是远离内腔的顶边黑框，后面要用作“未被改动”的对照。
  expect(await plateAlpha(ui, 0, 0)).toBe(0);
  expect(await plateAlpha(ui, 8, 16)).toBe(255);
  expect(await plateAlpha(ui, 16, 16)).toBe(255);
  expect(await plateAlpha(ui, 23, 16)).toBe(255);
  expect(await plateAlpha(ui, 13, 16)).toBe(255);
  expect(await plateAlpha(ui, 19, 16)).toBe(255);
  expect(await plateAlpha(ui, 16, 6)).toBe(255);

  // 依次点掉 A 与 C：每次立即更新棋盘格预览，未点的 B 与远处黑框保持不变。
  const aPoint = await imagePixelPoint(ui, 8, 16);
  await page.mouse.click(aPoint.x, aPoint.y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 1 处镂空');
  expect(await plateAlpha(ui, 8, 16)).toBe(0);
  expect(await plateAlpha(ui, 16, 16)).toBe(255);
  expect(await plateAlpha(ui, 23, 16)).toBe(255);

  const cPoint = await imagePixelPoint(ui, 23, 16);
  await page.mouse.click(cPoint.x, cPoint.y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 2 处镂空');
  expect(await plateAlpha(ui, 23, 16)).toBe(0);
  expect(await plateAlpha(ui, 16, 16)).toBe(255);
  expect(await plateAlpha(ui, 13, 16)).toBe(255);
  expect(await plateAlpha(ui, 19, 16)).toBe(255);
  expect(await plateAlpha(ui, 16, 6)).toBe(255);
  expect(await plateAlpha(ui, 16, 26)).toBe(255);
  expect(await page.evaluate(() => window.editorGenerates)).toEqual([]);

  // 撤销只回退最近一次：C 恢复白色，A 仍透明。
  await ui.locator('#editor-undo').click();
  await expect(ui.locator('#editor-status')).toContainText('还剩 1 处');
  expect(await plateAlpha(ui, 23, 16)).toBe(255);
  expect(await plateAlpha(ui, 8, 16)).toBe(0);

  // 再点回 C 后生成：两处点选按顺序回传原图像素坐标（屏幕缩放在 UI 内已换算掉）。
  const cAgain = await imagePixelPoint(ui, 23, 16);
  await page.mouse.click(cAgain.x, cAgain.y);
  await ui.locator('#editor-generate').click();
  await expect.poll(() => page.evaluate(() => window.editorGenerates)).toEqual([
    { token: 701, holes: [{ x: 8, y: 16 }, { x: 23, y: 16 }], trim: true }
  ]);

  // 裁边默认开启：内容包围盒仍是黑框的 5–27，所以结果 23 × 23、偏移 (5, 5)。
  await expect.poll(() => page.evaluate(() => window.editorResult && window.editorResult.width)).toBe(23);
  const trimmed = await page.evaluate(() => {
    const result = window.editorResult;
    const at = (x, y) => result.pixels[y * result.width + x];
    return {
      width: result.width, height: result.height,
      aCenter: at(8 - 5, 16 - 5), bCenter: at(16 - 5, 16 - 5), cCenter: at(23 - 5, 16 - 5),
      offset: window.resultOffsets.at(-1)
    };
  });
  expect([trimmed.width, trimmed.height]).toEqual([23, 23]);
  expect(trimmed.offset).toMatchObject({ offsetX: 5, offsetY: 5 });
  expect(trimmed.aCenter[3]).toBe(0);
  expect(trimmed.cCenter[3]).toBe(0);
  expect(trimmed.bCenter).toEqual([255, 255, 255, 255]);
  await expect(ui.locator('#status')).toContainText('已生成');
  await expect(ui.locator('#editor')).toBeHidden();

  // 关掉裁边再生成一次：结果保持抠图原图的 33 × 33 像素。
  await ui.locator('#effect-settings > summary').click();
  await ui.locator('#trim-transparent').uncheck();
  await ui.locator('#effect-settings > summary').click();
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();
  const fullA = await imagePixelPoint(ui, 8, 16);
  await page.mouse.click(fullA.x, fullA.y);
  await ui.locator('#editor-generate').click();
  await expect.poll(() => page.evaluate(() => window.editorGenerates.length)).toBe(2);
  expect((await page.evaluate(() => window.editorGenerates))[1])
    .toEqual({ token: 701, holes: [{ x: 8, y: 16 }], trim: false });
  await expect.poll(() => page.evaluate(() => window.editorResult && window.editorResult.width)).toBe(33);
  const full = await page.evaluate(() => {
    const result = window.editorResult;
    const at = (x, y) => result.pixels[y * result.width + x];
    return { width: result.width, height: result.height,
      aCenter: at(8, 16), bCenter: at(16, 16), offset: window.resultOffsets.at(-1) };
  });
  expect([full.width, full.height]).toEqual([33, 33]);
  expect(full.offset).toMatchObject({ offsetX: 0, offsetY: 0 });
  expect(full.aCenter[3]).toBe(0);
  expect(full.bCenter[3]).toBe(255);
});

test('点选去镂空：缩放平移后仍按原图像素命中，拖动只平移不误触', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await postPlateSelection(page);
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();
  const fitBox = await ui.locator('#editor-canvas').boundingBox();

  // 以 C 腔中心为锚点滚轮放大：锚点下的原图像素不动。
  const anchor = { x: fitBox.x + (23 + 0.5) / PLATE_SIZE * fitBox.width,
    y: fitBox.y + (16 + 0.5) / PLATE_SIZE * fitBox.height };
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await ui.locator('#editor-canvas').boundingBox()).width)
    .toBeGreaterThan(fitBox.width * 1.5);
  const zoomBox = await ui.locator('#editor-canvas').boundingBox();
  expect(zoomBox.width).toBeGreaterThan(fitBox.width);

  // 放大后按显示矩形点 C 腔：命中的仍是原图 (23, 16)。
  const cPoint = await imagePixelPoint(ui, 23, 16);
  await page.mouse.click(cPoint.x, cPoint.y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 1 处镂空');
  expect(await plateAlpha(ui, 23, 16)).toBe(0);
  expect(await plateAlpha(ui, 8, 16)).toBe(255);
  expect(await plateAlpha(ui, 16, 16)).toBe(255);
  expect(await page.evaluate(() => window.editorGenerates)).toEqual([]);

  // 拖动平移 60 × 30：只移动视图，不改图、不进入撤销历史。
  const stageBox = await ui.locator('#editor-stage').boundingBox();
  const start = { x: stageBox.x + stageBox.width * 0.5, y: stageBox.y + stageBox.height * 0.5 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 20, start.y + 10, { steps: 4 });
  await page.mouse.move(start.x + 60, start.y + 30, { steps: 4 });
  await page.mouse.up();
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 1 处镂空');
  const pannedBox = await ui.locator('#editor-canvas').boundingBox();
  expect(pannedBox.x - zoomBox.x).toBeCloseTo(60, 0);
  expect(pannedBox.y - zoomBox.y).toBeCloseTo(30, 0);
  expect(await plateAlpha(ui, 23, 16)).toBe(0);
  expect(await plateAlpha(ui, 8, 16)).toBe(255);

  // 平移后按新的显示矩形点 A 腔：命中 (8, 16)，回传的也是原图像素坐标。
  const aPoint = await imagePixelPoint(ui, 8, 16);
  await page.mouse.click(aPoint.x, aPoint.y);
  await expect(ui.locator('#editor-status')).toContainText('已点掉第 2 处镂空');
  expect(await plateAlpha(ui, 8, 16)).toBe(0);
  expect(await plateAlpha(ui, 16, 16)).toBe(255);
  expect(await page.evaluate(() => window.editorGenerates)).toEqual([]);

  await ui.locator('#editor-generate').click();
  await expect.poll(() => page.evaluate(() => window.editorGenerates)).toEqual([
    { token: 701, holes: [{ x: 23, y: 16 }, { x: 8, y: 16 }], trim: true }
  ]);
  await expect(ui.locator('#editor')).toBeHidden();
});

test('点选去镂空：比可用窗口大的图按比例缩小并居中', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { keepTrim: true });
  await page.evaluate(async () => {
    const pixels = [];
    for (let index = 0; index < 1200 * 600; index += 1) pixels.push([255, 255, 255, 255]);
    const bytes = await window.makePngSized(1200, 600, pixels);
    const source = {
      id: 'wide', name: '宽底图', layerWidth: 1200, layerHeight: 600,
      imageWidth: 1200, imageHeight: 600
    };
    window.editorFixture = { source, bytes };
    window.editorOpens = [];
    window.editorGenerates = [];
    window.editorResult = null;
    window.postToUI({ type: 'selection', state: 'ready', source, bytes });
  });
  await ui.locator('#quick-hole').click();
  await ui.locator('#open-editor').click();
  await expect(ui.locator('#editor')).toBeVisible();
  await expect(ui.locator('#editor-meta')).toHaveText('抠图原图 1200 × 600');

  const box = await ui.locator('#editor-stage').evaluate(stage => {
    const canvas = document.getElementById('editor-canvas');
    return {
      stageWidth: stage.clientWidth, stageHeight: stage.clientHeight,
      canvasWidth: canvas.offsetWidth, canvasHeight: canvas.offsetHeight,
      // 画布用 transform 平移，offsetLeft 恒为 0；按实际矩形换算成内容框内偏移。
      left: canvas.getBoundingClientRect().left - stage.getBoundingClientRect().left - stage.clientLeft,
      top: canvas.getBoundingClientRect().top - stage.getBoundingClientRect().top - stage.clientTop
    };
  });
  const scale = Math.min(box.stageWidth / 1200, box.stageHeight / 600, 8);
  expect(scale).toBeLessThan(1);
  expect(box.canvasWidth).toBe(Math.round(1200 * scale));
  expect(box.canvasHeight).toBe(Math.round(600 * scale));
  expect(box.canvasWidth).toBeLessThanOrEqual(box.stageWidth);
  expect(box.canvasHeight).toBeLessThanOrEqual(box.stageHeight);
  expect(Math.abs(box.left - (box.stageWidth - 1200 * scale) / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.top - (box.stageHeight - 600 * scale) / 2)).toBeLessThanOrEqual(1);

  await ui.locator('#editor-cancel').click();
  await expect(ui.locator('#editor')).toBeHidden();
  expect(await page.evaluate(() => window.editorGenerates)).toEqual([]);
});

// ---- 手动裁切（#74／#75／#76）：完整图片、像素边界与两种输出方式 ----

function cropPixels(width, height) {
  const pixels = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) pixels.push([x * 40, y * 40, 120, 255]);
  }
  return pixels;
}

async function openCropTab(ui) {
  await ui.getByRole('tab', { name: '裁切', exact: true }).click();
  await expect(ui.locator('#crop-stage')).toBeVisible();
  await expect(ui.locator('#crop-transform')).toBeVisible();
}

test('裁切：输入四边像素、预览不写入，生成后得到保留区 PNG，换图重置边距', async ({ page }) => {
  await openPanel(page, TRUSTED);
  await postSizedSelection(page, 4, 3, cropPixels(4, 3));
  const ui = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  await openCropTab(ui);
  await expect(ui.locator('#crop-output')).toHaveText('输出 4 × 3');
  await expect(ui.locator('#crop-generate')).toBeDisabled();

  await ui.locator('#crop-left').fill('1');
  await ui.locator('#crop-right').fill('1');
  await ui.locator('#crop-top').fill('1');
  await ui.locator('#crop-bottom').fill('0');
  await expect(ui.locator('#crop-output')).toHaveText('输出 2 × 2');
  await expect(ui.locator('#crop-generate')).toBeEnabled();
  // 遮罩与四条线共用同一保留区：左／右遮罩宽度和上遮罩高度都随边距变化。
  const canvasBox = await ui.locator('#crop-canvas').boundingBox();
  const maskLeft = await ui.locator('#crop-mask-left').boundingBox();
  const maskRight = await ui.locator('#crop-mask-right').boundingBox();
  const maskTop = await ui.locator('#crop-mask-top').boundingBox();
  const maskBottom = await ui.locator('#crop-mask-bottom').boundingBox();
  expect(Math.abs(maskLeft.width - canvasBox.width / 4)).toBeLessThan(1);
  expect(Math.abs(maskRight.width - canvasBox.width / 4)).toBeLessThan(1);
  expect(Math.abs(maskTop.height - canvasBox.height / 3)).toBeLessThan(1);
  // 四角只叠一层遮罩：上／下遮罩只覆盖两条竖线之间的横向范围，
  // 否则角落会被左右与上下两块同时盖住，看起来比四边更黑。
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  expect(overlap(maskTop, maskLeft)).toBeLessThan(0.5);
  expect(overlap(maskTop, maskRight)).toBeLessThan(0.5);
  expect(overlap(maskBottom, maskLeft)).toBeLessThan(0.5);
  expect(overlap(maskBottom, maskRight)).toBeLessThan(0.5);
  // 拖动或输入只改预览，不写画布。
  expect(await page.evaluate(() => window.cropStarts.length)).toBe(0);

  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropResults.length)).toBe(1);
  const sent = await page.evaluate(() => window.cropStarts[0]);
  expect(sent.crop).toEqual({ left: 1, right: 1, top: 1, bottom: 0, keepSize: false });
  const result = await page.evaluate(() => {
    const entry = window.cropResults[0];
    return {
      width: entry.width, height: entry.height, offsetX: entry.offsetX, offsetY: entry.offsetY,
      pixels: entry.result.pixels
    };
  });
  expect(result.width).toBe(2);
  expect(result.height).toBe(2);
  expect(result.offsetX).toBe(1);
  expect(result.offsetY).toBe(1);
  expect(result.pixels).toEqual([
    [40, 40, 120, 255], [80, 40, 120, 255],
    [40, 80, 120, 255], [80, 80, 120, 255]
  ]);

  await ui.locator('#crop-reset').click();
  await expect(ui.locator('#crop-output')).toHaveText('输出 4 × 3');
  await expect(ui.locator('#crop-left')).toHaveValue('0');
  await expect(ui.locator('#crop-generate')).toBeDisabled();

  await ui.locator('#crop-left').fill('2');
  await expect(ui.locator('#crop-output')).toHaveText('输出 2 × 3');
  await postSelection(page);
  await expect(ui.locator('#crop-output')).toHaveText('输出 2 × 2');
  await expect(ui.locator('#crop-left')).toHaveValue('0');
});

test('裁切：拖动标记线吸附整数像素，标记线宽固定 1px 并与像素边界对齐', async ({ page }) => {
  await openPanel(page, TRUSTED);
  await postSizedSelection(page, 40, 20, cropPixels(40, 20));
  const ui = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  await openCropTab(ui);
  await expect(ui.locator('#crop-output')).toHaveText('输出 40 × 20');

  const canvas = await ui.locator('#crop-canvas').boundingBox();
  const stage = await ui.locator('#crop-stage').boundingBox();
  const scale = canvas.width / 40;
  // 从图片左边线（0 列）拖到第 2 条边界：左边距 2，线心落在两列像素之间。
  await page.mouse.move(canvas.x + 2, canvas.y + canvas.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvas.x + scale * 2, canvas.y + canvas.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(ui.locator('#crop-left')).toHaveValue('2');
  let line = await ui.locator('#crop-line-left').boundingBox();
  expect(Math.abs(line.x + line.width / 2 - (canvas.x + canvas.width * 2 / 40))).toBeLessThan(1);
  expect(line.width).toBeLessThanOrEqual(1.5);
  expect(await page.evaluate(() => window.cropStarts.length)).toBe(0);

  // 放大到最大倍率后，线仍压在相同的像素边界上，宽度不变。
  const anchorX = canvas.x + canvas.width * 2 / 40;
  const anchorY = canvas.y + canvas.height / 2;
  await page.mouse.move(anchorX, anchorY);
  await page.mouse.wheel(0, -1400);
  await expect(ui.locator('#crop-zoom')).not.toHaveText('8×');
  const zoomed = await ui.locator('#crop-canvas').boundingBox();
  line = await ui.locator('#crop-line-left').boundingBox();
  expect(Math.abs(line.x + line.width / 2 - (zoomed.x + zoomed.width * 2 / 40))).toBeLessThan(1.5);
  expect(line.width).toBeLessThanOrEqual(1.5);

  // 放大后拖动一格：左边距 2 → 3，生成结果从第 3 列开始。线始终留在视野里。
  await page.mouse.move(anchorX + 2, anchorY);
  await page.mouse.down();
  await page.mouse.move(anchorX + zoomed.width / 40, anchorY, { steps: 4 });
  await page.mouse.up();
  await expect(ui.locator('#crop-left')).toHaveValue('3');

  // 空格拖动只平移视图：线相对画布的位置和边距都不变。
  const beforePan = await ui.locator('#crop-line-left').boundingBox();
  const beforeCanvas = await ui.locator('#crop-canvas').boundingBox();
  await page.keyboard.down('Space');
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width / 2 - 24, stage.y + stage.height / 2 + 12, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  const afterPan = await ui.locator('#crop-line-left').boundingBox();
  const afterCanvas = await ui.locator('#crop-canvas').boundingBox();
  expect(Math.abs((afterPan.x - afterCanvas.x) - (beforePan.x - beforeCanvas.x))).toBeLessThan(1);
  await expect(ui.locator('#crop-left')).toHaveValue('3');

  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropResults.length)).toBe(1);
  const result = await page.evaluate(() => {
    const entry = window.cropResults[0];
    return { width: entry.width, height: entry.height, offsetX: entry.offsetX };
  });
  expect(result).toEqual({ width: 37, height: 20, offsetX: 3 });
});

test('裁切：保留原尺寸时框外 Alpha 为零，关闭后回到保留区尺寸', async ({ page }) => {
  await openPanel(page, TRUSTED);
  const semiTransparent = cropPixels(4, 3);
  semiTransparent[1] = [40, 0, 120, 128];
  await postSizedSelection(page, 4, 3, semiTransparent);
  const ui = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  await openCropTab(ui);

  await ui.locator('#crop-left').fill('1');
  await ui.locator('#crop-right').fill('1');
  await ui.locator('#crop-top').fill('0');
  await ui.locator('#crop-bottom').fill('1');
  await expect(ui.locator('#crop-output')).toHaveText('输出 2 × 2');
  await ui.locator('#crop-keep-size').check();
  await expect(ui.locator('#crop-output')).toHaveText('输出 4 × 3（原尺寸）');

  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropResults.length)).toBe(1);
  const kept = await page.evaluate(() => {
    const entry = window.cropResults[0];
    return {
      width: entry.width, height: entry.height, offsetX: entry.offsetX, offsetY: entry.offsetY,
      pixels: entry.result.pixels
    };
  });
  expect(kept.width).toBe(4);
  expect(kept.height).toBe(3);
  expect(kept.offsetX).toBe(0);
  expect(kept.offsetY).toBe(0);
  // 保留区 (1,0)-(2,1) 原样保留（含半透明像素）；框外完全透明。
  expect(kept.pixels[1]).toEqual([40, 0, 120, 128]);
  expect(kept.pixels[2]).toEqual([80, 0, 120, 255]);
  expect(kept.pixels[5]).toEqual([40, 40, 120, 255]);
  expect(kept.pixels[0]).toEqual([0, 0, 120, 0]);
  expect(kept.pixels[3]).toEqual([120, 0, 120, 0]);
  expect(kept.pixels[8]).toEqual([0, 80, 120, 0]);

  await ui.locator('#crop-keep-size').uncheck();
  await expect(ui.locator('#crop-output')).toHaveText('输出 2 × 2');
  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropResults.length)).toBe(2);
  const cropped = await page.evaluate(() => {
    const entry = window.cropResults[1];
    return {
      width: entry.width, height: entry.height, offsetX: entry.offsetX, offsetY: entry.offsetY,
      pixels: entry.result.pixels
    };
  });
  expect(cropped.width).toBe(2);
  expect(cropped.height).toBe(2);
  expect(cropped.offsetX).toBe(1);
  expect(cropped.offsetY).toBe(0);
  expect(cropped.pixels[0]).toEqual([40, 0, 120, 128]);
});

test('裁切：没有选区时说明原因，舞台与生成按钮都不可用', async ({ page }) => {
  await openPanel(page, TRUSTED);
  const ui = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  await ui.getByRole('tab', { name: '裁切', exact: true }).click();
  await expect(ui.locator('#crop-hint')).toContainText('选中一张图片');
  await expect(ui.locator('#crop-transform')).toBeHidden();
  await expect(ui.locator('#crop-generate')).toBeDisabled();
  await expect(ui.locator('#crop-output')).toHaveText('输出 0 × 0');

  // 多选不启用裁切：只提示一次处理一张，舞台保持空白。
  await postBatchSelection(page, [
    { id: 'a', name: '图 A', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 },
    { id: 'b', name: '图 B', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 }
  ], []);
  await expect(ui.locator('#crop-hint')).toContainText('只选一张');
  await expect(ui.locator('#crop-transform')).toBeHidden();
  await expect(ui.locator('#crop-generate')).toBeDisabled();
});

// ---- 抠图工具条（#83）：八个工具平铺直接执行、最近高亮与无方式菜单 ----

const QUICK_PANEL_MESSAGES = ['panel-expand', 'panel-collapse'];
const QUICK_TOOL_IDS = [
  'quick-white-bg', 'quick-effect', 'quick-smart', 'quick-hole', 'quick-split', 'quick-crop', 'quick-invert', 'quick-outline'
];
const QUICK_TOOL_NAMES = {
  'quick-white-bg': '白底抠图',
  'quick-effect': '特效抠图',
  'quick-smart': '智能抠图',
  'quick-hole': '镂空',
  'quick-split': '图标拆分',
  'quick-crop': '裁切',
  'quick-invert': '反相',
  'quick-outline': '描边'
};
// 底部状态条只显示简短功能名。
const QUICK_TOOL_HINTS = QUICK_TOOL_NAMES;
// 抠图工具直接执行，用 aria-disabled 表示当前不可执行；镂空与裁切是大图入口，
// 始终可点，由点击后的守卫在原反馈位置说明原因。
const QUICK_EXECUTING_IDS = ['quick-white-bg', 'quick-effect', 'quick-smart', 'quick-split', 'quick-invert'];
// 方式菜单与「当前方式」偏好（#79）已移除：这些消息一条都不该再出现。
const FORBIDDEN_QUICK_MESSAGES = [
  'matting-mode-load', 'matting-mode-save', 'mode-menu-open', 'mode-menu-close'
];
const QUICK_RUN_MESSAGES = ['start', 'editor-open', 'crop-open'];

async function panelMessages(page) {
  return page.evaluate(() => window.pluginMessages
    .map(message => message.type)
    .filter(type => type === 'panel-expand' || type === 'panel-collapse'));
}

async function quickMessageTypes(page) {
  return page.evaluate(() => window.pluginMessages.map(message => message.type));
}

/** 工具条不该再发出方式菜单／方式偏好协议，也不该在点击图标时提交任务。 */
async function expectNoForbiddenQuickMessages(page) {
  const types = await quickMessageTypes(page);
  expect(types.filter(type => FORBIDDEN_QUICK_MESSAGES.includes(type))).toEqual([]);
}

async function expectNoQuickRunMessages(page) {
  const types = await quickMessageTypes(page);
  expect(types.filter(type => QUICK_RUN_MESSAGES.includes(type))).toEqual([]);
}

/**
 * 快捷条执行入口（#77）用 aria-disabled 表示不可用：仍可聚焦读名称、悬停看提示，
 * 但点击被守卫拦下。原生命令 disabled 会让悬停与键盘都拿不到名称。
 */
async function expectQuickUnavailable(button) {
  await expect(button).toHaveAttribute('aria-disabled', 'true');
}
async function expectQuickAvailable(button) {
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
}

/** 比较实际内嵌 PNG，避免六工具意外引用同一张图。 */
async function quickIconMarkup(button) {
  return button.locator('img').getAttribute('src');
}

/** 仅提取当前可见的功能名；没有名称时状态条应继续呈现真实状态。 */
async function quickHintText(button) {
  const text = await button.evaluate(node =>
    node.ownerDocument.getElementById('quick-status').textContent);
  return [...Object.values(QUICK_TOOL_NAMES), '展开设置', '收起设置'].includes(text) ? text : '';
}

test('启动默认收起为抠图工具条：八个工具一行平铺、最右箭头只开合（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });

  // 收起：只有工具条，八个工具按固定顺序平铺，最右是独立开合箭头。
  await expect(ui.getByRole('toolbar', { name: '抠图工具条' })).toBeVisible();
  await expect(ui.getByRole('toolbar', { name: '抠图工具条' }))
    .toHaveAttribute('aria-orientation', 'horizontal');
  await expect(ui.locator('#panel-body')).toBeHidden();
  const order = await ui.locator('#quick-bar .quick-actions button')
    .evaluateAll(nodes => nodes.map(node => node.id));
  expect(order).toEqual(QUICK_TOOL_IDS);
  // 不做视觉分组：工具之间没有分隔标签或分组容器。
  await expect(ui.locator('#quick-bar [role="group"]')).toHaveCount(0);
  await expect(ui.locator('#quick-bar .quick-actions [role="separator"]')).toHaveCount(0);

  // 悬停与键盘聚焦都显示完整名称；镂空显示点选去镂空的完整说明。
  for (const id of QUICK_TOOL_IDS) {
    const button = ui.locator('#' + id);
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute('aria-label', QUICK_TOOL_NAMES[id]);
    await expect(button).toHaveAttribute('data-hint', QUICK_TOOL_HINTS[id]);
    await button.hover();
    await expect.poll(() => quickHintText(button)).toContain(QUICK_TOOL_HINTS[id]);
    await page.mouse.move(0, 0);
    await expect.poll(() => quickHintText(button)).toBe('');
    await button.focus();
    await expect(button).toBeFocused();
    await expect.poll(() => quickHintText(button)).toContain(QUICK_TOOL_HINTS[id]);
  }
  // 旧的名称提示元素已删除：不再有盖住整条工具条的 #quick-label。
  await expect(ui.locator('#quick-label')).toHaveCount(0);

  // 方式菜单、分体按钮与主按钮的 DOM 完全移除。
  await expect(ui.locator('#quick-mode-menu')).toHaveCount(0);
  await expect(ui.locator('#quick-mode-arrow')).toHaveCount(0);
  await expect(ui.locator('#quick-mode-run')).toHaveCount(0);
  await expect(ui.locator('#quick-bar [role="menu"]')).toHaveCount(0);
  await expect(ui.locator('#quick-bar [aria-haspopup="menu"]')).toHaveCount(0);
  await expect(ui.locator('#quick-bar [menuitemradio]')).toHaveCount(0);

  // 没有可执行选区时抠图工具不可执行，镂空与裁切仍可点开并原地说明。
  for (const id of QUICK_EXECUTING_IDS) await expectQuickUnavailable(ui.locator('#' + id));
  await expectQuickAvailable(ui.locator('#quick-hole'));
  await expectQuickAvailable(ui.locator('#quick-crop'));

  // 点图标只提示、不展开面板、不提交任务，也不发方式菜单／偏好协议。
  for (const id of QUICK_TOOL_IDS.filter(id => id !== 'quick-outline')) {
    await ui.locator('#' + id).click({ force: true });
    await expect(ui.locator('#panel-body')).toBeHidden();
  }
  await expectNoQuickRunMessages(page);
  await expectNoForbiddenQuickMessages(page);

  // 最右箭头只开合：展开恢复完整面板，收起再展开保留 Tab 与参数，全程不发任务。
  const toggle = ui.getByRole('button', { name: '展开设置' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(ui.locator('#panel-body')).toBeVisible();
  await expect(ui.getByRole('button', { name: '收起设置' })).toHaveAttribute('aria-expanded', 'true');
  // 刚才直接执行的工具都被无选区守卫拦下，没有记成最近工具：展开落在默认的抠图设置（#85）。
  await expect(ui.getByRole('tab', { name: '白底抠图', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-matting')).toBeVisible();
  await expect(ui.locator('#quick-bar button[aria-pressed="true"]')).toHaveCount(0);
  await expect.poll(() => panelMessages(page)).toEqual(['panel-expand']);

  await ui.getByRole('button', { name: '收起设置' }).click();
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(ui.getByRole('button', { name: '展开设置' })).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => panelMessages(page)).toEqual(QUICK_PANEL_MESSAGES);

  // 面板里改参数只改设置；收起后用快捷条点一次拆分，最近工具随之变成拆分。
  await ui.getByRole('button', { name: '展开设置' }).click();
  await ui.getByRole('tab', { name: '图标拆分' }).click();
  await ui.locator('#split-mode-white').click();
  await ui.getByRole('button', { name: '收起设置' }).click();
  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] }
  ]);
  await ui.locator('#quick-split').click();
  await expect.poll(() => page.evaluate(() => window.splitStarts.length)).toBe(1);
  const startsBeforeExpand = await page.evaluate(() => window.startMessages.length);
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '图标拆分' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-split')).toBeVisible();
  await expect(ui.locator('#split-mode-white')).toHaveAttribute('aria-pressed', 'true');
  // 展开本身不补发任务；本次会话只有快捷条那一次拆分。
  expect(await page.evaluate(() => window.startMessages.length)).toBe(startsBeforeExpand);
  expect(startsBeforeExpand).toBe(1);
  await expectNoForbiddenQuickMessages(page);
});

test('抠图工具条一键白底抠图：只提交一次，完成不展开，再次点击仍执行（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const whiteBg = ui.locator('#quick-white-bg');
  await expectQuickUnavailable(whiteBg);
  await expect(whiteBg).toHaveAttribute('aria-pressed', 'false');

  await postSelection(page, PURE_WHITE_PIXELS);
  await expectQuickAvailable(whiteBg);
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-art', mode: 'white-bg' }]);
  await expect(whiteBg).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  await expect(ui.locator('#panel-body')).toBeHidden();

  // 运行中展开／收起只改窗口与可见性，不打断任务、不丢运行状态。
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.locator('#panel-body')).toBeVisible();
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  await ui.getByRole('button', { name: '收起设置' }).click();
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');

  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: true,
    message: '✅ 已生成「光效底图 白底抠图」，尺寸 2 × 2，位于原图右侧；原图未修改。'
  }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expectQuickAvailable(whiteBg);

  // 已高亮的工具再次点击仍执行，不是只切换选中态。
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.startMessages[1]))
    .toEqual({ sourceId: 'panel-art', mode: 'white-bg' });
});

test('特效工具直接执行并沿用面板当前底色，不经过方式菜单（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const effect = ui.locator('#quick-effect');
  await postSelection(page);

  // 先在展开面板里把特效底色改成黑底再收起：工具直接用这份设置。
  await ui.getByRole('button', { name: '展开设置' }).click();
  await ui.locator('#quick-effect').click();
  await ui.locator('#effect-settings > summary').click();
  await ui.getByRole('button', { name: '去黑底' }).click();
  await ui.getByRole('button', { name: '收起设置' }).click();

  await effect.click();
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-art', mode: 'black' }]);
  await expect(effect).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#quick-white-bg')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expectNoForbiddenQuickMessages(page);
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);

  // 底色仍是面板设置：切到白底后同一工具直接按白底反解。
  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, ok: true, message: '✅ 已生成' }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await ui.getByRole('button', { name: '展开设置' }).click();
  await ui.getByRole('button', { name: '去白底' }).click();
  await ui.getByRole('button', { name: '收起设置' }).click();
  await effect.click();
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(2);
  await expect.poll(() => page.evaluate(() => window.startMessages[1]))
    .toEqual({ sourceId: 'panel-art', mode: 'white' });
});

test('智能工具复用既有助手检查：未配对只在反馈位置说明且不提交任务（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const smart = ui.locator('#quick-smart');
  await postSelection(page);

  await smart.click();
  // 助手检查与错误入口复用现有智能抠图路径：说明落在工具条，可点详情看面板里的原因。
  await expect(ui.locator('#quick-status')).toContainText('智能抠图助手');
  await expect(ui.getByRole('button', { name: '详情' })).toBeVisible();
  await expect(ui.locator('#panel-body')).toBeHidden();
  // 没有提交任务就不算最近工具：淡高亮与展开默认分组都不改。
  await expect(smart).toHaveAttribute('aria-pressed', 'false');
  await expectNoQuickRunMessages(page);
  await expectNoForbiddenQuickMessages(page);
  // 没提交任务，入口立即恢复可用，可以再点别的工具。
  await expectQuickAvailable(smart);
  await expectQuickAvailable(ui.locator('#quick-white-bg'));
});

test('镂空工具：恰好一张有效图片时直接打开大图，否则在原反馈位置说明（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const hole = ui.locator('#quick-hole');
  const notice = ui.locator('#quick-status');

  // 空选区：只说明原因，不发 editor-open、不请求放大窗口、不展开面板。
  await hole.click();
  await expect(notice).toHaveText('请选择一张图片图层。');
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(ui.locator('#editor')).toBeHidden();
  await expectNoQuickRunMessages(page);

  // 多选：一次只处理一张，沿用现有原因文案。
  await postBatchSelection(page, [
    { id: 'a', name: '图 A', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 },
    { id: 'b', name: '图 B', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 }
  ], []);
  await hole.click();
  await expect(notice).toContainText('已选中 2 张图片：点选去镂空一次只处理一张');
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expectNoQuickRunMessages(page);

  // 容器等不支持的对象沿用既有原因。
  await page.evaluate(message => window.postToUI({
    type: 'selection', state: 'unsupported', reason: 'container', message
  }), '请直接选中图片图层本身。插件不会在组、Frame、组件或实例里查找图片。');
  await hole.click();
  await expect(notice).toHaveText('请直接选中图片图层本身。插件不会在组、Frame、组件或实例里查找图片。');
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(ui.locator('#editor')).toBeHidden();
  await expectNoQuickRunMessages(page);

  // 恰好一张有效图片：直接打开同一窗口的大图，不再需要先展开面板。
  await postDonutSelection(page);
  await hole.click();
  await expect.poll(() => page.evaluate(() => window.editorOpens)).toEqual([{ sourceId: 'donut' }]);
  await expect(ui.locator('#editor')).toBeVisible();
  await expect(ui.locator('#editor-name')).toHaveText('甜甜圈底图');
  await expect(hole).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);

  // 收起大图后回到工具条，镂空工具仍可再次执行。
  await ui.locator('#editor-cancel').click();
  await expect(ui.locator('#editor')).toBeHidden();
  await hole.click();
  await expect.poll(() => page.evaluate(() => window.editorOpens.length)).toBe(2);
  await expect(ui.locator('#editor')).toBeVisible();
});

test('图标拆分与裁切在工具条上仍是各自既有路径（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const split = ui.locator('#quick-split');
  await expectQuickUnavailable(split);

  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await expectQuickAvailable(split);
  await split.click();
  await expect.poll(() => page.evaluate(() => window.splitStarts)).toEqual([{
    sourceId: 'montage', sourceIds: ['montage'], splitMode: 'auto', tiles: null
  }]);
  await expect.poll(() => page.evaluate(() => window.splitResult && window.splitResult.length)).toBe(2);
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(split).toHaveAttribute('aria-pressed', 'true');
  await expectNoForbiddenQuickMessages(page);

  // 裁切工具只进大图，不提交抠图任务；没有有效单图时只在原地说明。
  await postBatchSelection(page, [
    { id: 'a', name: '图 A', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 },
    { id: 'b', name: '图 B', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 }
  ], []);
  await ui.locator('#quick-crop').click();
  await expect(ui.locator('#quick-status')).toContainText('裁切一次只处理一张');
  await expect(ui.locator('#panel-body')).toBeHidden();
  expect(await page.evaluate(() => window.cropOpens)).toEqual([]);

  await postSelection(page);
  await postCropFixture(page, { width: 2, height: 2 });
  await ui.locator('#quick-crop').click();
  await expect.poll(() => page.evaluate(() => window.cropOpens)).toEqual([{ sourceId: 'panel-art' }]);
  await expect(ui.locator('#quick-crop')).toHaveAttribute('aria-pressed', 'true');
  await expectNoForbiddenQuickMessages(page);
});

test('最近点过的工具只留淡高亮：不表示成功、不阻止再次执行、改选与重开都不恢复（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const whiteBg = ui.locator('#quick-white-bg');
  const effect = ui.locator('#quick-effect');
  await postSelection(page, PURE_WHITE_PIXELS);

  await whiteBg.click();
  await expect(whiteBg).toHaveAttribute('aria-pressed', 'true');
  // 淡高亮：比悬停底色轻，且不表示成功。
  const pressed = await whiteBg.evaluate(node => getComputedStyle(node).backgroundColor);
  expect(pressed).not.toBe('rgba(0, 0, 0, 0)');
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: false, message: '四边不是白底：本次没有生成图层；原图未修改。'
  }));
  await expect(ui.locator('#quick-status')).toHaveText('失败 1 张');
  await expect(whiteBg).toHaveAttribute('aria-pressed', 'true');

  // 换一个工具：只留最近点过的那一个高亮，改选不自动执行也不清除高亮。
  await effect.click();
  await expect(effect).toHaveAttribute('aria-pressed', 'true');
  await expect(whiteBg).toHaveAttribute('aria-pressed', 'false');
  const starts = await page.evaluate(() => window.startMessages.length);
  await page.evaluate(() => window.postToUI({ type: 'done', token: 2, ok: true, message: '✅ 已生成' }));
  await postSelection(page, PURE_WHITE_PIXELS, { id: 'panel-b', name: '按钮底图 B' });
  await expect(effect).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.startMessages.length)).toBe(starts);

  // 重开插件：本会话的记录不恢复，仍是未高亮、无摘要。
  await page.mouse.move(0, 0);
  await page.reload();
  const reopened = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  await expect(reopened.locator('#quick-bar')).toBeVisible();
  expect(await reopened.locator('#quick-bar button[aria-pressed="true"]').count()).toBe(0);
  await expect(reopened.locator('#quick-status')).toHaveText('未选择图片');
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
});

test('八个彩色 PNG 离线内嵌、统一 28px 且彼此可区分', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const sources = [];
  for (const id of QUICK_TOOL_IDS) {
    const button = ui.locator('#' + id);
    const image = button.locator('img');
    await expect(image).toHaveCount(1);
    await expect(button.locator('svg')).toHaveCount(0);
    await expect(image).toHaveCSS('width', '28px');
    await expect(image).toHaveCSS('height', '28px');
    await expect(image).toHaveAttribute('alt', '');
    const source = await quickIconMarkup(button);
    expect(source).toMatch(/^data:image\/png;base64,/);
    expect(await image.evaluate(node => ({
      loaded: node.complete, width: node.naturalWidth, height: node.naturalHeight
    }))).toEqual({ loaded: true, width: 128, height: 128 });
    sources.push(source);
  }
  expect(new Set(sources).size).toBe(QUICK_TOOL_IDS.length);
  expect((await ui.locator('#quick-bar .quick-actions').innerText()).trim()).toBe('');
});

test('键盘顺序与展开箭头语义不变：八个工具依次可达，回车主提示不执行（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const toggle = ui.getByRole('button', { name: '展开设置' });
  await expect(ui.getByRole('toolbar', { name: '抠图工具条' }))
    .toHaveAttribute('aria-orientation', 'horizontal');

  // 无选区时抠图工具是 aria-disabled：Tab 仍能走到、名称可读。
  await ui.locator('body').click({ position: { x: 4, y: 4 } });
  for (const id of QUICK_TOOL_IDS) {
    await page.keyboard.press('Tab');
    await expect(ui.locator('#' + id)).toBeFocused();
    await expect.poll(() => quickHintText(ui.locator('#' + id))).toContain(QUICK_TOOL_HINTS[id]);
  }
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await expect.poll(() => quickHintText(toggle)).toContain('展开设置');

  // 回到白底抠图：回车只给原地提示，不提交任务、不展开面板，也不出现失败详情。
  for (let step = 0; step < QUICK_TOOL_IDS.length; step += 1) await page.keyboard.press('Shift+Tab');
  await expect(ui.locator('#quick-white-bg')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ui.locator('#quick-status')).toHaveText('请选择图片图层后再执行。');
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(ui.locator('#quick-details')).toBeHidden();
  await expectNoQuickRunMessages(page);

  // 开合箭头本身仍是纯开合：从白底继续 Tab 八个工具到开合箭头，回车展开面板。
  for (let step = 0; step < QUICK_TOOL_IDS.length; step += 1) await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ui.locator('#panel-body')).toBeVisible();
  await expect(ui.getByRole('button', { name: '收起设置' })).toHaveAttribute('aria-expanded', 'true');
  await expectNoQuickRunMessages(page);
});

test('八个工具始终挤在一行里：有长说明也不横向滚动（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postBatchSelection(page, [
    { id: 'a', name: '图 A', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 },
    { id: 'b', name: '图 B', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 }
  ], []);
  await ui.locator('#quick-hole').click();
  await expect(ui.locator('#quick-status')).toContainText('点选去镂空一次只处理一张');

  const metrics = await ui.locator('body').evaluate(() => {
    const bar = document.getElementById('quick-bar');
    const toggle = document.getElementById('quick-toggle').getBoundingClientRect();
    const lastTool = document.getElementById('quick-outline').getBoundingClientRect();
    return {
      innerWidth,
      barScrollWidth: bar.scrollWidth,
      barClientWidth: bar.clientWidth,
      rootScrollWidth: document.documentElement.scrollWidth,
      rootClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
      lastToolRight: lastTool.right,
      toggleLeft: toggle.left,
      barHeight: bar.getBoundingClientRect().height
    };
  });
  expect(metrics.innerWidth).toBe(QUICK_SIZE.width);
  expect(metrics.barScrollWidth).toBeLessThanOrEqual(metrics.barClientWidth);
  expect(metrics.rootScrollWidth).toBeLessThanOrEqual(metrics.rootClientWidth);
  expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.bodyClientWidth);
  // 八个工具都完整落在开合箭头左侧，工具条高度不变；状态条另占一行。
  expect(metrics.lastToolRight).toBeLessThanOrEqual(metrics.toggleLeft);
  expect(metrics.barHeight).toBe(QUICK_BAR_HEIGHT);
});

test('底部功能名称与放大热区：不增加窗口高度、无多余名称区、浅深主题可读', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await page.evaluate(({ width, height }) => window.resizeView(width, height), QUICK_SIZE);
  await expect(ui.locator('#quick-name')).toHaveCount(0);
  for (const id of [...QUICK_TOOL_IDS, 'quick-toggle']) {
    const button = ui.locator('#' + id);
    const hint = id === 'quick-toggle' ? '展开设置' : QUICK_TOOL_HINTS[id];
    await button.hover();
    await expect(ui.locator('#quick-status')).toHaveText(hint);
    const layout = await ui.locator('#quick-status').evaluate(node => {
      const rect = node.getBoundingClientRect();
      const bar = document.getElementById('quick-bar').getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, scroll: node.scrollWidth,
        client: node.clientWidth, barBottom: bar.bottom, height: innerHeight };
    });
    expect(layout.top).toBeGreaterThanOrEqual(layout.barBottom);
    expect(layout.bottom).toBeLessThanOrEqual(QUICK_SIZE.height);
    expect(layout.scroll).toBeLessThanOrEqual(layout.client);
    expect(layout.height).toBe(QUICK_SIZE.height);
    const box = await button.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(id === 'quick-toggle' ? 36 : 44);
    expect(box.height).toBeGreaterThanOrEqual(id === 'quick-toggle' ? 36 : 40);
    await page.mouse.move(0, 0);
    await expect(ui.locator('#quick-status')).toHaveText('未选择图片');
  }
  const size = await ui.locator('#quick-bar').evaluate(bar => ({
    height: bar.getBoundingClientRect().height,
    scroll: bar.scrollWidth, client: bar.clientWidth,
    rootScroll: document.documentElement.scrollWidth, rootClient: document.documentElement.clientWidth
  }));
  expect(size.height).toBe(QUICK_BAR_HEIGHT);
  expect(size.scroll).toBeLessThanOrEqual(size.client);
  expect(size.rootScroll).toBeLessThanOrEqual(size.rootClient);

  await ui.locator('#quick-white-bg').focus();
  await expect(ui.locator('#quick-status')).toHaveText('白底抠图');
  await page.keyboard.press('Tab');
  await expect(ui.locator('#quick-effect')).toBeFocused();
  await expect(ui.locator('#quick-status')).toHaveText('特效抠图');
  await page.evaluate(() => document.activeElement.blur());
  await expect(ui.locator('#quick-status')).toHaveText('未选择图片');

  await setFigmaTheme(ui, 'light', {
    bg: '#ffffff', 'bg-secondary': '#f5f5f5', border: '#dedede',
    text: '#222222', 'text-secondary': '#595959'
  });
  await ui.locator('#quick-hole').hover();
  await expect(ui.locator('#quick-status')).toHaveText('镂空');
  await expect(ui.locator('#quick-status')).toHaveCSS('color', 'rgb(89, 89, 89)');
  await setFigmaTheme(ui, 'dark', {
    bg: '#2c2c2c', 'bg-secondary': '#383838', border: '#505050',
    text: '#f5f5f5', 'text-secondary': '#c2c2c2'
  });
  await expect(ui.locator('#quick-status')).toHaveCSS('color', 'rgb(194, 194, 194)');
  await page.mouse.move(0, 0);
  await expect(ui.locator('#quick-status')).toHaveText('未选择图片');
});

test('悬浮名称恢复最新状态，键盘同等可用，进度与失败不被名称覆盖', async ({ page }, testInfo) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await page.evaluate(({ width, height }) => window.resizeView(width, height), QUICK_SIZE);
  const status = ui.locator('#quick-status');
  const hole = ui.locator('#quick-hole');
  await hole.hover();
  await expect(status).toHaveText('镂空');
  await postSelection(page, PURE_WHITE_PIXELS);
  // 悬浮期间选区更新不顶掉名称，移出后恢复的是最新选区而非旧文案。
  await expect(status).toHaveText('镂空');
  await page.mouse.move(0, 0);
  await expect(status).toHaveText('已选中 1 张图片');
  await ui.locator('body').screenshot({ path: testInfo.outputPath('toolbar-light.png') });

  const white = ui.locator('#quick-white-bg');
  await white.click();
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);
  await hole.hover();
  await expect(status).toHaveText('处理中 0/1');
  await ui.locator('#quick-crop').focus();
  await expect(status).toHaveText('处理中 0/1');
  await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, ok: true, message: '✅ 已生成' }));
  await expect(status).toHaveText('镂空');
  await page.mouse.move(0, 0);
  await expect(status).toHaveText('完成 1 张');
  await ui.locator('#quick-smart').focus();
  await page.keyboard.press('Tab');
  await expect(hole).toBeFocused();
  await expect(status).toHaveText('镂空');
  await page.evaluate(() => document.activeElement.blur());
  await expect(status).toHaveText('完成 1 张');

  await white.click();
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(2);
  await page.evaluate(() => window.postToUI({ type: 'done', token: 2, ok: false, message: '测试失败说明' }));
  await hole.hover();
  await expect(status).toHaveText('失败 1 张');
  await ui.locator('#quick-smart').focus();
  await page.keyboard.press('Tab');
  await expect(hole).toBeFocused();
  await expect(status).toHaveText('失败 1 张');
  await expect(ui.locator('#quick-details')).toBeVisible();
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(0, 0);
  await expect(status).toHaveText('失败 1 张');

  await setFigmaTheme(ui, 'dark', {
    bg: '#2c2c2c', 'bg-secondary': '#383838', border: '#505050',
    text: '#f5f5f5', 'text-secondary': '#c2c2c2'
  });
  await ui.locator('body').screenshot({ path: testInfo.outputPath('toolbar-dark.png') });
});

test('快捷条运行中禁用且不排队，改选 B 图后按 B 的选区恢复（#78／#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const whiteBg = ui.locator('#quick-white-bg');
  await postSelection(page, PURE_WHITE_PIXELS);
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(1);

  // A 图处理中改选 B：不自动执行、不排队；执行入口保持不可用。
  await postSelection(page, PURE_WHITE_PIXELS, { id: 'panel-b', name: '按钮底图 B' });
  for (const id of QUICK_EXECUTING_IDS) await expectQuickUnavailable(ui.locator('#' + id));
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(1);

  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, ok: true, message: '✅ 已生成' }));
  await expectQuickAvailable(whiteBg);
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages[1]))
    .toEqual({ sourceId: 'panel-b', mode: 'white-bg' });
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(2);
});

test('快捷条运行中镂空与裁切不多开大图，一次点击最多提交一个任务（#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page, PURE_WHITE_PIXELS);
  await postCropFixture(page, { width: 2, height: 2 });
  const whiteBg = ui.locator('#quick-white-bg');
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(1);

  for (const id of QUICK_EXECUTING_IDS) await expectQuickUnavailable(ui.locator('#' + id));
  // 强行派发点击也不会多提交、不会打开大图、不展开面板。
  for (const id of QUICK_EXECUTING_IDS) await ui.locator('#' + id).dispatchEvent('click');
  await ui.locator('#quick-hole').dispatchEvent('click');
  await ui.locator('#quick-crop').dispatchEvent('click');
  await expect(ui.locator('#panel-body')).toBeHidden();
  expect(await page.evaluate(() => window.startMessages.length)).toBe(1);
  expect(await page.evaluate(() => window.editorOpens)).toEqual([]);
  expect(await page.evaluate(() => window.cropOpens)).toEqual([]);
  // 运行中的临时说明不顶掉处理中：状态仍是本批进度（#84）。
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');

  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, ok: true, message: '✅ 已生成' }));
  await expectQuickAvailable(whiteBg);
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(2);
});

test('快捷条失败保留可点开的详情入口，不自动展开面板（#78）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page);
  await ui.locator('#quick-white-bg').click();
  // 等 UI 自己把像素结果发回宿主，再模拟主线程的失败回执，避免旧的处理中状态盖住回执。
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: false,
    message: '四边不是白底：本次没有生成图层；原图未修改。'
  }));

  await expect(ui.locator('#quick-status')).toHaveText('失败 1 张');
  const details = ui.getByRole('button', { name: '详情' });
  await expect(details).toBeVisible();
  await expect(ui.locator('#panel-body')).toBeHidden();
  await details.click();
  await expect(ui.locator('#panel-body')).toBeVisible();
  await expect(ui.locator('#status')).toContainText('四边不是白底');
});

test('快捷条部分失败时同时给出完成与失败摘要，并可查看逐项原因（#78）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page);
  await ui.locator('#quick-white-bg').click();
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);

  // 一项成功、一项失败：摘要同时说明，详情入口保留。
  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, itemIndex: 0, total: 2, ok: true }));
  await page.evaluate(() => window.postToUI({
    type: 'batch-done', token: 1, total: 2, succeeded: 1, skippedCount: 0, failedCount: 1,
    processed: 2, message: '本批 2 个对象，已处理 2 个：成功 1 张，失败 1 张。'
  }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张 · 失败 1 张');
  await expect(ui.getByRole('button', { name: '详情' })).toBeVisible();
  await expect(ui.locator('#panel-body')).toBeHidden();
});

// ---- 精简设置面板（#80）：先执行、后参数；工具切换、折叠与助手恢复入口 ----

/**
 * 直接下发批次回执，不启动真实任务：用来观察「首屏只有计数」与明细折叠，
 * 避免快捷执行路径把批次摘要写进别处。
 */
async function postBatchOutcome(page, { token = 7, failedIndex = 1, failedReason = '四边不是白底，未生成图层。' } = {}) {
  await page.evaluate(async payload => {
    window.postToUI({
      type: 'batch', token: payload.token, mode: 'white-bg', total: 2,
      items: [
        { index: 0, name: '光效底图', imageWidth: 2, imageHeight: 2 },
        { index: 1, name: '按钮底图', imageWidth: 2, imageHeight: 2 }
      ],
      skipped: []
    });
    window.postToUI({
      type: 'done', token: payload.token, itemIndex: 0, total: 2, ok: true,
      width: 2, height: 2, message: '✅ 已生成「光效底图 白底抠图」，尺寸 2 × 2；原图未修改。'
    });
    window.postToUI({
      type: 'done', token: payload.token, itemIndex: payload.failedIndex, total: 2, ok: false,
      message: payload.failedReason
    });
    window.postToUI({
      type: 'batch-done', token: payload.token, total: 2, succeeded: 1, skippedCount: 0,
      failedCount: 1, processed: 2,
      message: '本批 2 个对象，已处理 2 个：成功 1 张，失败 1 张。原图与已有结果未修改。'
    });
  }, { token, failedIndex, failedReason });
}

test('展开默认最近使用的工具：无记录为抠图，展开前用过拆分则显示拆分（#80）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });

  // 没有本会话记录：展开是抠图。
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '白底抠图', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-matting')).toBeVisible();

  // 面板里切换工具只换视图，不发任务。
  await ui.getByRole('tab', { name: '图标拆分' }).click();
  await expect(ui.locator('#panel-split')).toBeVisible();
  await expect(ui.locator('#panel-matting')).toBeHidden();
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
  await ui.getByRole('tab', { name: '白底抠图', exact: true }).click();
  await expect(ui.locator('#panel-matting')).toBeVisible();

  // 收起后用快捷条跑一次图标拆分：本会话最近使用的工具变成拆分。
  await ui.getByRole('button', { name: '收起设置' }).click();
  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] }
  ]);
  await ui.getByRole('button', { name: '图标拆分', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.splitStarts.length)).toBe(1);

  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '图标拆分' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-split')).toBeVisible();
  await expect(ui.locator('#panel-matting')).toBeHidden();
  // 开合与切换都没有补发任务。
  expect(await page.evaluate(() => window.startMessages.length)).toBe(1);

  // 面板里点裁切页签只换视图，不制造最近记录：收起再展开仍回到最近点过的拆分。
  await ui.getByRole('tab', { name: '裁切' }).click();
  await expect(ui.locator('#panel-crop')).toBeVisible();
  await ui.getByRole('button', { name: '收起设置' }).click();
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '图标拆分' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-split')).toBeVisible();

  // 从快捷条进入大图裁切再收起：最近工具变成裁切，展开默认停在裁切。
  await ui.getByRole('button', { name: '收起设置' }).click();
  await postSelection(page);
  await postCropFixture(page, { width: 2, height: 2 });
  await ui.locator('#quick-crop').click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await ui.getByRole('button', { name: '收起', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.cropCloses.length)).toBe(1);
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '裁切' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-crop')).toBeVisible();
  expect(await page.evaluate(() => window.startMessages.length)).toBe(1);
});

for (const expanded of [false, true]) {
  test(`反相从${expanded ? '展开页签' : '收起工具条'}生成整张 PNG，保留透明边和半透明像素`, async ({ page }) => {
    const ui = await openPanel(page, TRUSTED, { collapsed: !expanded });
    await postSelection(page, [[0, 0, 0, 255], [255, 0, 0, 128], [0, 0, 0, 0], [0, 0, 0, 0]]);
    await expect(ui.locator('#quick-status')).toContainText(expanded ? '光效底图' : '已选中 1 张图片');
    await ui.locator('#quick-invert').click();
    if (expanded) {
      await expect(ui.locator('#panel-invert')).toBeVisible();
      await expectNoQuickRunMessages(page);
      await ui.locator('#run-invert').click();
    } else {
      await expect(ui.locator('#panel-body')).toBeHidden();
    }
    await expect.poll(() => page.evaluate(() => window.startMessages))
      .toEqual([{ sourceId: 'panel-art', mode: 'invert' }]);
    await expect.poll(() => page.evaluate(() => {
      const result = window.resultInfo;
      return result && [result.width, result.height, result.pixels.slice(0, 2), result.pixels.slice(2).map(pixel => pixel[3])];
    })).toEqual([2, 2, [[255, 255, 255, 255], [0, 255, 255, 128]], [0, 0]]);
  });
}

test('收起时描边先打开预览，记住当前设置，生成才回传带透明度的 PNG', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page, [[255, 0, 0, 255], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  await ui.locator('#quick-outline').click();
  await expect(ui.locator('#outline-note')).toContainText('8 × 8');
  await expect(ui.locator('#outline-thickness')).toHaveValue('2');
  await expect(ui.locator('#outline-hex')).toHaveValue('#000000');
  await expect(ui.locator('#outline-opacity')).toHaveValue('100');
  await expectNoQuickRunMessages(page);

  await ui.locator('#outline-thickness').fill('1');
  await ui.locator('#outline-hex').fill('#00ff00');
  await ui.locator('#outline-opacity').fill('0');
  await expect(ui.locator('#run-outline')).toBeDisabled();
  await expect(ui.locator('#outline-note')).toContainText('不会生成副本');
  await ui.locator('#outline-opacity').fill('50');
  await expect(ui.locator('#outline-note')).toContainText('6 × 6');
  await ui.locator('#quick-toggle').click();
  await ui.locator('#quick-outline').click();
  await expect(ui.locator('#outline-thickness')).toHaveValue('1');
  await expect(ui.locator('#outline-color')).toHaveValue('#00ff00');
  await expect(ui.locator('#outline-opacity')).toHaveValue('50');
  await expect(ui.locator('#outline-note')).toContainText('6 × 6');
  await expectNoQuickRunMessages(page);

  await ui.locator('#run-outline').click();
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-art', mode: 'outline' }]);
  await expect.poll(() => page.evaluate(() => {
    const result = window.resultInfo;
    return result && [result.width, result.height, result.pixels[14], result.pixels[8], result.pixels[2][3]];
  })).toEqual([6, 6, [255, 0, 0, 255], [0, 255, 0, 128], 0]);
});

test('描边扩边超过 Figma 图片上限时提示原因，不发送生成任务', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postSizedSelection(page, 4096, 1, Array.from({ length: 4096 }, () => [255, 0, 0, 255]));
  await ui.locator('#quick-outline').click();
  await expect(ui.locator('#outline-note')).toContainText('超过 4096 px');
  await expect(ui.locator('#run-outline')).toBeDisabled();
  await expectNoQuickRunMessages(page);
});

test('描边批量仅请求首图，换选后不显示晚到的预览', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const source = id => ({ id, name: id, layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 });
  await postBatchSelection(page, [source('旧首图'), source('第二张')], []);
  await ui.locator('#quick-outline').click();
  await expect.poll(() => page.evaluate(() => window.outlinePreviewRequest?.sourceId)).toBe('旧首图');
  const old = await page.evaluate(() => window.outlinePreviewRequest);
  await postBatchSelection(page, [source('新首图'), source('第二张')], []);
  await expect.poll(() => page.evaluate(() => window.outlinePreviewRequest?.sourceId)).toBe('新首图');
  await page.evaluate(async old => {
    const bytes = await window.makePng([[255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
    window.postToUI({ ...old, bytes });
    window.postToUI({ ...window.outlinePreviewRequest, bytes });
  }, old);
  await expect(ui.locator('#outline-note')).toHaveText('首图预览 · 新首图 · 8 × 8');
  await expect(ui.locator('#run-outline')).toBeEnabled();
  await expectNoQuickRunMessages(page);
});

test('展开八个 PNG 页签只切换逻辑面板，键盘和无选区仍可导航', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const tabs = ui.getByRole('tab');
  await expect(tabs).toHaveCount(QUICK_TOOL_IDS.length);
  await expect(ui.locator('#tab-matting, #tab-split, #tab-crop')).toHaveCount(0);
  const ids = QUICK_TOOL_IDS;
  const panels = ['panel-matting', 'panel-matting', 'panel-matting', 'panel-matting', 'panel-split', 'panel-crop', 'panel-invert', 'panel-outline'];
  const actions = ['run-white-bg', 'run-effect', 'run-smart', 'open-editor', 'run-split', 'crop-generate', 'run-invert', 'run-outline'];
  for (let i = 0; i < ids.length; i++) {
    const tab = ui.locator('#' + ids[i]);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toHaveAttribute('aria-controls', panels[i]);
    await expect(tab.locator('img')).toHaveCount(1);
    await expect(ui.locator('#' + panels[i])).toBeVisible();
    await expect(ui.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
  }
  await expectNoQuickRunMessages(page);
  await postSelection(page);
  for (let i = 0; i < ids.length; i++) {
    await ui.locator('#' + ids[i]).click();
    await expect(ui.locator('#' + actions[i])).toBeVisible();
    for (let j = 0; j < 4; j++) {
      if (j !== i) await expect(ui.locator('#' + actions[j])).toBeHidden();
    }
  }
  await ui.locator('#quick-crop').press('Home');
  await expect(ui.locator('#quick-white-bg')).toBeFocused();
  await ui.locator('#quick-white-bg').press('ArrowRight');
  await expect(ui.locator('#quick-effect')).toBeFocused();
  await ui.locator('#quick-effect').press('End');
  await expect(ui.locator('#quick-outline')).toBeFocused();
  await ui.locator('#quick-outline').press('ArrowRight');
  await expect(ui.locator('#quick-white-bg')).toBeFocused();
  await ui.locator('#quick-white-bg').press('ArrowLeft');
  await expect(ui.locator('#quick-outline')).toBeFocused();
  await expectNoQuickRunMessages(page);
});

test('批次失败只在首屏留计数与一句摘要，逐项原因收进可点开的批次明细（#80）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postBatchSelection(page, BATCH_SOURCES, BATCH_SKIPPED);
  await expect(ui.locator('#hint')).toContainText('1 个对象跳过');
  // 多选取区明细：首屏是压缩摘要，逐项原因折叠。
  await expect(ui.locator('#source-name')).toHaveText('已选中 2 张图片');
  await expect(ui.locator('#selection-details')).not.toHaveAttribute('open', '');
  await expect(ui.locator('#selection-list')).toBeHidden();

  await postBatchOutcome(page);
  await expect(ui.locator('#batch-counts')).toHaveText('成功 1 · 跳过 0 · 失败 1');
  await expect(ui.locator('#batch-summary-line')).toBeHidden();
  await expect(ui.locator('#batch-summary-line')).toContainText('本批 2 个对象');
  // 明细默认收起：首屏看不到逐项原因。
  await expect(ui.locator('#batch-list')).toBeHidden();
  await expect(ui.locator('#batch-list .batch-row.failed')).toBeHidden();
  await expect(ui.locator('#batch-panel').getByText('四边不是白底')).toBeHidden();
  // 失败时提供可见的详情入口，点开才展开逐项清单。
  const detailOpen = ui.locator('#quick-details');
  await expect(detailOpen).toBeVisible();
  await expect(detailOpen).toHaveText('详情');
  await detailOpen.click();
  await expect(ui.locator('#batch-list')).toBeVisible();
  await expect(ui.locator('#batch-list')).toContainText('四边不是白底');
  await expect(ui.locator('#batch-list .batch-row.success')).toHaveCount(1);
  await expect(ui.locator('#batch-list .batch-row.failed')).toHaveCount(1);
  // 面板里不再有第二个「查看详情」按钮：提示条是唯一失败入口。
  await expect(ui.locator('#batch-detail-open')).toHaveCount(0);

  // 选区明细展开后能看到被跳过的对象与原因。
  await ui.locator('#selection-details > summary').click();
  await expect(ui.locator('#selection-list')).toContainText('标题文字');
  await expect(ui.locator('#selection-list')).toContainText('没有图片填充');
});

test('快捷条失败详情打开面板后直接定位到批次明细（#80）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postBatchSelection(page, BATCH_SOURCES, []);
  await ui.getByRole('button', { name: '白底抠图', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);
  await postBatchOutcome(page, { token: 1 });

  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张 · 失败 1 张');
  const details = ui.locator('#quick-details');
  await expect(details).toBeVisible();
  await expect(ui.locator('#batch-list')).toBeHidden();
  await details.click();
  await expect(ui.locator('#panel-body')).toBeVisible();
  // 直接定位到失败明细，而不是停在首屏等使用者再点一次。
  await expect(ui.locator('#batch-list')).toBeVisible();
  await expect(ui.locator('#batch-list')).toContainText('四边不是白底');
  await expect(ui.locator('#batch-list')).toBeFocused();
});

test('助手异常只影响依赖它的路径：首屏出现「打开本机助手」，展开后仍能配对（#80）', async ({ page }) => {
  await page.route(HELPER + '/**', route => route.abort('connectionrefused'));
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  // 平时不占首屏：本机助手与恢复入口都收起。
  await expect(ui.locator('#helper-token')).toBeHidden();
  await expect(ui.locator('#helper-recovery')).toBeHidden();
  // 不需要助手的路径始终可用。
  const whiteBg = ui.locator('#panel-matting').getByRole('button', { name: '白底抠图', exact: true });
  await expect(whiteBg).toBeEnabled();

  await ui.locator('#quick-smart').click();
  await ui.locator('#run-smart').click();
  await expect(ui.locator('#status')).toContainText('智能抠图助手');
  // 对应错误附近出现恢复入口，仍不展开助手卡片。
  const recovery = ui.locator('#helper-recovery');
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText('智能抠图');
  await expect(ui.locator('#helper-token')).toBeHidden();
  const openHelper = recovery.getByRole('button', { name: '打开本机助手' });
  await expect(openHelper).toBeVisible();

  await openHelper.click();
  await expect(ui.locator('#helper-token')).toBeVisible();
  await expect(ui.getByRole('button', { name: '忘记配对' })).toBeVisible();
  await ui.locator('#helper-token').fill('a'.repeat(64));
  await ui.getByRole('button', { name: '配对并连接' }).click();
  await expect(ui.locator('#helper-state')).toHaveText(/未连接/);

  // 本地路径没有被助手异常阻断。
  await ui.locator('#quick-white-bg').click();
  await whiteBg.click();
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-art', mode: 'white-bg' }]);
});

test('紧凑白底首屏没有横向滚动，顶部32px静态预览与唯一执行按钮可见（#80）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  // 低频内容的折叠容器都在，且默认收起。
  await expect(ui.locator('#effect-settings')).not.toHaveAttribute('open', '');
  await expect(ui.locator('#defringe')).toBeHidden();
  await expect(ui.locator('#helper-token')).toBeHidden();
  await expect(ui.locator('#selection-details')).toHaveCount(1);
  await expect(ui.locator('#selection-details')).toBeHidden();
  await expect(ui.locator('#batch-details')).toHaveCount(1);
  await expect(ui.locator('#batch-details')).not.toHaveAttribute('open', '');
  await expect(ui.locator('#helper-recovery')).toHaveCount(1);
  await expect(ui.locator('#helper-recovery')).toBeHidden();

  const metrics = await ui.locator('body').evaluate(() => {
    const scroller = document.getElementById('app-scroll');
    const status = document.getElementById('status').getBoundingClientRect();
    return {
      innerWidth, innerHeight,
      rootScrollWidth: document.documentElement.scrollWidth,
      rootClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
      scrollerScrollWidth: scroller.scrollWidth,
      scrollerClientWidth: scroller.clientWidth,
      scrollerScrollHeight: scroller.scrollHeight,
      scrollerClientHeight: scroller.clientHeight,
      statusTop: status.top,
      statusBottom: status.bottom
    };
  });
  expect(metrics.innerWidth).toBe(PANEL_SIZE.width);
  expect(metrics.innerHeight).toBeGreaterThanOrEqual(200);
  expect(metrics.innerHeight).toBeLessThan(624);
  expect(metrics.rootScrollWidth).toBeLessThanOrEqual(metrics.rootClientWidth);
  expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.bodyClientWidth);
  expect(metrics.scrollerScrollWidth).toBeLessThanOrEqual(metrics.scrollerClientWidth);
  // 首屏全部收起时不需要纵向滚动，底部状态区完整可见。
  expect(metrics.scrollerScrollHeight).toBeLessThanOrEqual(metrics.scrollerClientHeight + 1);
  await expect(ui.locator('#status')).toBeHidden();
  expect(metrics.statusBottom).toBeLessThanOrEqual(PANEL_SIZE.height);

  // 首屏保留：紧凑工具切换、选区摘要、单图缩略图与点选去镂空入口、唯一主执行按钮。
  await expect(ui.getByRole('tablist')).toBeVisible();
  await expect(ui.locator('#source-name')).toHaveText('光效底图');
  await expect(ui.locator('#preview-wrap')).toBeVisible();
  await expect(ui.locator('#open-editor')).toBeHidden();
  await expect(ui.locator('#run-white-bg')).toBeVisible();
  const preview = ui.locator('#preview-wrap');
  await expect(preview).toHaveCSS('width', '32px');
  await expect(preview).toHaveCSS('height', '32px');
  await preview.click();
  expect(await page.evaluate(() => window.editorOpens)).toEqual([]);
  await expect(ui.locator('#panel-matting button.primary')).toHaveCount(0);
  await expect(ui.locator('#panel-split button.primary')).toHaveCount(1);
});

// ---- 大图裁切（#81）：快捷条入口、大图工作台、草稿恢复与快捷回切 ----

const CONTAINER_TEXT = '请直接选中图片图层本身。插件不会在组、Frame、组件或实例里查找图片。';
const CROP_VIEW_SIZE = { width: 720, height: 720 };

/** 宿主替身：把一张图设为下一次 crop-open 的会话源图。 */
async function postCropFixture(page, options = {}) {
  const width = options.width || 4;
  const height = options.height || 3;
  await page.evaluate(async payload => {
    const bytes = await window.makePngSized(payload.width, payload.height, payload.pixels);
    window.cropFixture = {
      source: {
        id: payload.id, name: payload.name, layerWidth: payload.layerWidth,
        layerHeight: payload.layerHeight, imageWidth: payload.width, imageHeight: payload.height
      },
      bytes,
      draftKey: payload.draftKey,
      previousView: payload.previousView
    };
  }, {
    width, height,
    pixels: cropPixels(width, height),
    id: options.id || 'panel-art',
    name: options.name || '光效底图',
    layerWidth: options.layerWidth || width,
    layerHeight: options.layerHeight || height,
    draftKey: options.draftKey === undefined ? 'page-0:panel-art:image-0' : options.draftKey,
    previousView: options.previousView || 'quick'
  });
}

async function expectCropViewFitted(ui) {
  const stage = await ui.locator('#crop-stage').boundingBox();
  const canvas = await ui.locator('#crop-canvas').boundingBox();
  // 进入即适应窗口并居中：图完整落在舞台内，四周尽量等距。
  expect(canvas.width).toBeLessThanOrEqual(stage.width + 0.5);
  expect(canvas.height).toBeLessThanOrEqual(stage.height + 0.5);
  expect(Math.abs((canvas.x - stage.x) - (stage.x + stage.width - (canvas.x + canvas.width))))
    .toBeLessThan(2);
}

test('大图裁切：无效选区只在快捷条原地提示，不请求放大窗口（#81）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const crop = ui.getByRole('button', { name: '裁切', exact: true });
  const notice = ui.locator('#quick-status');
  const cropOpens = () => page.evaluate(() => window.cropOpens);

  // 没有选区：原地提示，不展开面板，也不请求进入大图。
  await crop.click();
  await expect(notice).toHaveText('请选择一张图片图层。');
  await expect(ui.locator('#panel-body')).toBeHidden();
  expect(await cropOpens()).toEqual([]);

  // 多选沿用现有原因文案：一次只处理一张。
  await postBatchSelection(page, [
    { id: 'a', name: '图 A', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 },
    { id: 'b', name: '图 B', layerWidth: 2, layerHeight: 2, imageWidth: 2, imageHeight: 2 }
  ], []);
  await crop.click();
  await expect(notice).toContainText('已选中 2 张图片：裁切一次只处理一张');
  await expect(ui.locator('#panel-body')).toBeHidden();
  expect(await cropOpens()).toEqual([]);

  // 容器等不支持的对象沿用既有原因。
  await page.evaluate(message => window.postToUI({
    type: 'selection', state: 'unsupported', reason: 'container', message
  }), CONTAINER_TEXT);
  await crop.click();
  await expect(notice).toHaveText(CONTAINER_TEXT);
  await expect(ui.locator('#panel-body')).toBeHidden();
  expect(await cropOpens()).toEqual([]);
  await expect(ui.locator('#crop-view')).toBeHidden();
});

test('大图裁切：有效单图进入同一窗口的大图，显示完整源图与图层信息（#81）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page);
  await postCropFixture(page, { width: 2, height: 2, layerWidth: 472, layerHeight: 606 });

  await ui.getByRole('button', { name: '裁切', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.cropOpens)).toEqual([{ sourceId: 'panel-art' }]);

  // 同一窗口临时放大：工具条仍在上方，下面几乎全部给裁切舞台；提示条让位给大图状态行。
  await expect(ui.locator('#crop-view')).toBeVisible();
  expect(await ui.locator('body').evaluate(() => window.innerHeight)).toBe(CROP_VIEW_SIZE.height);
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(ui.locator('#quick-status-bar')).toBeHidden();
  await expect(ui.locator('#crop-view-status')).toBeVisible();
  await expect(ui.locator('#crop-view-name')).toHaveText('光效底图');
  await expect(ui.locator('#crop-view-meta')).toHaveText('源图 2 × 2 · 图层 472 × 606');
  await expect(ui.locator('#crop-transform')).toBeVisible();
  await expect(ui.locator('#crop-output')).toHaveText('输出 2 × 2');
  await expect(ui.locator('#crop-generate')).toBeDisabled();
  const stage = await ui.locator('#crop-stage').boundingBox();
  expect(stage.height).toBeGreaterThan(400);
  // 进入即适应窗口并居中。
  await expectCropViewFitted(ui);
  // 只是工作台：不提交裁切，也不生成任何图层。
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
  expect(await page.evaluate(() => window.cropViewGenerates)).toEqual([]);
  await expect(ui.locator('#crop-view-status')).toContainText('生成后才写回画布');
});

test('大图裁切：输入、拖线、缩放平移与两种输出都只在大图里，生成后留在原地（#81）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSizedSelection(page, 40, 20, cropPixels(40, 20));
  await postCropFixture(page, { width: 40, height: 20, layerWidth: 40, layerHeight: 20 });
  await ui.getByRole('button', { name: '裁切', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await expect(ui.locator('#crop-output')).toHaveText('输出 40 × 20');

  // 整数输入与预览双向同步；只改预览，不提交裁切。
  await ui.locator('#crop-left').fill('2');
  await ui.locator('#crop-top').fill('1');
  await expect(ui.locator('#crop-output')).toHaveText('输出 38 × 19');
  await expect(ui.locator('#crop-generate')).toBeEnabled();
  const canvasBox = await ui.locator('#crop-canvas').boundingBox();
  const scale = canvasBox.width / 40;
  const maskLeft = await ui.locator('#crop-mask-left').boundingBox();
  expect(Math.abs(maskLeft.width - canvasBox.width * 2 / 40)).toBeLessThan(1);
  const lineLeft = await ui.locator('#crop-line-left').boundingBox();
  expect(Math.abs(lineLeft.x + lineLeft.width / 2 - (canvasBox.x + canvasBox.width * 2 / 40)))
    .toBeLessThan(1);
  expect(lineLeft.width).toBeLessThanOrEqual(1.5);

  // 拖线吸附整数像素：从第 2 条边界再拖一格。
  const stage = await ui.locator('#crop-stage').boundingBox();
  await page.mouse.move(canvasBox.x + scale * 2, canvasBox.y + canvasBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + scale * 3, canvasBox.y + canvasBox.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(ui.locator('#crop-left')).toHaveValue('3');
  await expect(ui.locator('#crop-output')).toHaveText('输出 37 × 19');

  // 以指针为锚放大：锚点下的原图像素不动，线宽保持 1 CSS px（缩放下限就是适应窗口倍数）。
  const anchor = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2 };
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.wheel(0, -400);
  await expect(ui.locator('#crop-zoom')).not.toHaveText('8×');
  const zoomed = await ui.locator('#crop-canvas').boundingBox();
  const zoomedLine = await ui.locator('#crop-line-left').boundingBox();
  expect(zoomed.width).toBeGreaterThan(canvasBox.width);
  expect(Math.abs(zoomedLine.width)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(zoomedLine.x + zoomedLine.width / 2 - (zoomed.x + zoomed.width * 3 / 40)))
    .toBeLessThan(1.5);

  // 空格拖动只平移：边距不变，线与画布的相对位置不变。
  const beforePan = await ui.locator('#crop-line-left').boundingBox();
  const beforeCanvas = await ui.locator('#crop-canvas').boundingBox();
  await page.keyboard.down('Space');
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width / 2 - 30, stage.y + stage.height / 2 + 16, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  const afterPan = await ui.locator('#crop-line-left').boundingBox();
  const afterCanvas = await ui.locator('#crop-canvas').boundingBox();
  expect(Math.abs((afterPan.x - afterCanvas.x) - (beforePan.x - beforeCanvas.x))).toBeLessThan(1);
  await expect(ui.locator('#crop-left')).toHaveValue('3');

  // 生成：走大图会话的 crop-generate，不经过面板的 start。
  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropViewResults.length)).toBe(1);
  const sent = await page.evaluate(() => window.cropViewGenerates[0]);
  expect(sent.crop).toEqual({ left: 3, right: 0, top: 1, bottom: 0, keepSize: false });
  const first = await page.evaluate(() => {
    const entry = window.cropViewResults[0];
    return {
      width: entry.width, height: entry.height, offsetX: entry.offsetX, offsetY: entry.offsetY,
      pixels: entry.result.pixels
    };
  });
  expect(first.width).toBe(37);
  expect(first.height).toBe(19);
  expect(first.offsetX).toBe(3);
  expect(first.offsetY).toBe(1);
  expect(first.pixels[0]).toEqual([120, 40, 120, 255]);
  // 生成后留在大图并保留裁切框，可继续微调再生成。
  await expect(ui.locator('#crop-view')).toBeVisible();
  await expect(ui.locator('#crop-left')).toHaveValue('3');
  await expect(ui.locator('#crop-generate')).toBeEnabled();
  expect(await page.evaluate(() => window.cropCloses)).toEqual([]);

  // 第二种输出：保留原尺寸，框外 Alpha 为 0。
  await ui.locator('#crop-keep-size').check();
  await expect(ui.locator('#crop-output')).toHaveText('输出 40 × 20（原尺寸）');
  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropViewResults.length)).toBe(2);
  const second = await page.evaluate(() => {
    const entry = window.cropViewResults[1];
    return { width: entry.width, height: entry.height, pixels: entry.result.pixels };
  });
  expect(second.width).toBe(40);
  expect(second.height).toBe(20);
  expect(second.pixels[0]).toEqual([0, 0, 120, 0]);
  expect(second.pixels[1 * 40 + 3]).toEqual([120, 40, 120, 255]);
  // 全程没有走面板裁切的 start 路径。
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
});

test('大图裁切：收起不生成，同图重开恢复框／开关／视野，换图与切页重置（#81）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSizedSelection(page, 40, 20, cropPixels(40, 20));
  await postCropFixture(page, { width: 40, height: 20, layerWidth: 40, layerHeight: 20, draftKey: 'page-0:panel-art:image-0' });
  const crop = ui.getByRole('button', { name: '裁切', exact: true });
  const close = ui.getByRole('button', { name: '收起', exact: true });

  await crop.click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await ui.locator('#crop-left').fill('4');
  await ui.locator('#crop-bottom').fill('2');
  await ui.locator('#crop-keep-size').check();
  await expect(ui.locator('#crop-output')).toHaveText('输出 40 × 20（原尺寸）');

  // 放大并平移，作为要恢复的视野。
  let canvas = await ui.locator('#crop-canvas').boundingBox();
  const stage = await ui.locator('#crop-stage').boundingBox();
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await page.mouse.wheel(0, -300);
  await page.keyboard.down('Space');
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width / 2 - 36, stage.y + stage.height / 2 + 18, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  const before = await ui.locator('body').evaluate(() => {
    const canvas = document.getElementById('crop-canvas').getBoundingClientRect();
    const stage = document.getElementById('crop-stage').getBoundingClientRect();
    return {
      zoom: document.getElementById('crop-zoom').textContent,
      dx: canvas.left - stage.left, dy: canvas.top - stage.top
    };
  });
  expect(before.zoom).not.toBe('8×');

  // 收起：回到快捷条，不生成任何图层、不提交裁切。
  await close.click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect(ui.locator('#quick-status-bar')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.cropCloses.length)).toBe(1);
  await expect.poll(() => ui.locator('body').evaluate(() => window.innerHeight)).toBe(72);
  expect(await page.evaluate(() => window.cropCloses[0].toQuick)).toBe(false);
  expect(await page.evaluate(() => window.cropViewGenerates)).toEqual([]);
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);

  // 同一张图重开：恢复四边、保留原尺寸开关与缩放平移。
  await crop.click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await expect(ui.locator('#crop-view-status')).toContainText('已恢复上次的保留区');
  await expect(ui.locator('#crop-left')).toHaveValue('4');
  await expect(ui.locator('#crop-bottom')).toHaveValue('2');
  await expect(ui.locator('#crop-keep-size')).toBeChecked();
  await expect(ui.locator('#crop-output')).toHaveText('输出 40 × 20（原尺寸）');
  await expect(ui.locator('#crop-zoom')).toHaveText(before.zoom);
  const restored = await ui.locator('body').evaluate(() => {
    const canvas = document.getElementById('crop-canvas').getBoundingClientRect();
    const stage = document.getElementById('crop-stage').getBoundingClientRect();
    return { dx: canvas.left - stage.left, dy: canvas.top - stage.top };
  });
  expect(Math.abs(restored.dx - before.dx)).toBeLessThan(1.5);
  expect(Math.abs(restored.dy - before.dy)).toBeLessThan(1.5);

  // 换图（同一图层、同一尺寸但源图已替换）：草稿键不同，旧框不套到新图。
  await ui.getByRole('button', { name: '收起', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await postCropFixture(page, { width: 40, height: 20, layerWidth: 40, layerHeight: 20, draftKey: 'page-0:panel-art:image-1' });
  await crop.click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await expect(ui.locator('#crop-left')).toHaveValue('0');
  await expect(ui.locator('#crop-bottom')).toHaveValue('0');
  await expect(ui.locator('#crop-keep-size')).not.toBeChecked();
  await expect(ui.locator('#crop-zoom')).toHaveText('8×');

  // 切页（页版本变化）：即使回到同一图层也不复用旧草稿。
  await ui.locator('#crop-left').fill('5');
  await ui.locator('#crop-keep-size').check();
  await ui.getByRole('button', { name: '收起', exact: true }).click();
  await postCropFixture(page, { width: 40, height: 20, layerWidth: 40, layerHeight: 20, draftKey: 'page-1:panel-art:image-1' });
  await crop.click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await expect(ui.locator('#crop-left')).toHaveValue('0');
  await expect(ui.locator('#crop-keep-size')).not.toBeChecked();
});

test('大图裁切中点快捷抠图／方式／拆分：先收起，再按当前画布选区执行（#81）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page, PURE_WHITE_PIXELS);
  await postCropFixture(page, { width: 2, height: 2 });
  const crop = ui.getByRole('button', { name: '裁切', exact: true });
  const main = ui.getByRole('button', { name: '白底抠图', exact: true });

  await crop.click();
  await expect(ui.locator('#crop-view')).toBeVisible();

  // 大图中的改选不换会话图，但快捷执行要用当前画布选区。
  await postSelection(page, PURE_WHITE_PIXELS, { id: 'panel-b', name: '按钮底图 B' });
  await expect(ui.locator('#crop-view-name')).toHaveText('光效底图');

  // 1) 点抠图主区：先收起大图（toQuick），再按当前选区跑白底抠图。
  await main.click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.cropCloses)).toEqual([{ token: 801, toQuick: true }]);
  await expect.poll(() => page.evaluate(() => window.startMessages))
    .toEqual([{ sourceId: 'panel-b', mode: 'white-bg' }]);
  expect(await page.evaluate(() => window.cropViewGenerates)).toEqual([]);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  await expect(main).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, ok: true, message: '✅ 已生成' }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await expect(ui.locator('#panel-body')).toBeHidden();

  // 2) 在大图里点特效工具：先收起，再按当前选区执行。
  await crop.click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await ui.locator('#quick-effect').click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.startMessages.length)).toBe(2);
  expect(await page.evaluate(() => window.startMessages[1]))
    .toEqual({ sourceId: 'panel-b', mode: 'auto' });
  await expect(ui.locator('#quick-effect')).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#quick-effect')).toHaveAttribute('aria-label', '特效抠图');
  expect(await page.evaluate(() => window.cropViewGenerates)).toEqual([]);
  // 窗口缩小后鼠标可能落到另一个工具上，移出后再检查真实结果。
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.postToUI({ type: 'done', token: 2, ok: true, message: '✅ 已生成' }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');

  // 3) 在大图里点图标拆分：同样先收起，再按当前选区拆分。
  await crop.click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await ui.getByRole('button', { name: '图标拆分', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.splitStarts.length)).toBe(1);
  expect(await page.evaluate(() => window.splitStarts[0]))
    .toEqual({ sourceId: 'panel-b', sourceIds: ['panel-b'], splitMode: 'auto', tiles: null });
  expect(await page.evaluate(() => window.cropViewGenerates)).toEqual([]);
  expect(await page.evaluate(() => window.cropCloses.length)).toBe(3);
  // 裁切草稿没有变成裁切提交：start 里始终没有 crop 模式。
  const modes = await page.evaluate(() => window.startMessages.map(entry => entry.mode));
  expect(modes).not.toContain('crop');
});

test('大图裁切：从面板裁切 Tab 进入，收起回到该 Tab 且面板裁切仍可用（#81）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED);
  await postSizedSelection(page, 40, 20, cropPixels(40, 20));
  await postCropFixture(page, {
    width: 40, height: 20, layerWidth: 40, layerHeight: 20,
    draftKey: 'page-0:panel-art:image-0', previousView: 'panel'
  });

  await ui.getByRole('tab', { name: '裁切', exact: true }).click();
  await expect(ui.locator('#crop-transform')).toBeVisible();
  await expect(ui.locator('#crop-stage')).toHaveCSS('height', '192px');
  // The compact stage still generates a real PNG before opening the same controls at 720px.
  await ui.locator('#crop-left').fill('1');
  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropResults.length)).toBe(1);
  expect(await page.evaluate(() => ({ width: window.cropResult.width, height: window.cropResult.height })))
    .toEqual({ width: 39, height: 20 });
  await expect(ui.locator('#crop-generate')).toBeEnabled();
  await ui.locator('#crop-reset').click();
  await ui.getByRole('button', { name: '放大裁切' }).click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.cropOpens)).toEqual([{ sourceId: 'panel-art' }]);
  // 同一套舞台与控件搬进大图，面板暂时不可操作（只有一份实现）。
  await expect(ui.locator('#crop-view-host #crop-stage')).toHaveCount(1);
  await expect(ui.locator('#panel-body')).toHaveJSProperty('inert', true);
  await expect(ui.locator('#crop-view-name')).toHaveText('光效底图');

  // 收起：回到完整面板的裁切 Tab，而不是快捷条。
  await ui.getByRole('button', { name: '收起', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await expect(ui.locator('#panel-body')).toBeVisible();
  await expect(ui.locator('#panel-body')).toHaveJSProperty('inert', false);
  await expect(ui.getByRole('tab', { name: '裁切' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-crop #crop-stage')).toHaveCount(1);
  await expect(ui.locator('#crop-transform')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.cropCloses)).toEqual([{ token: 801, toQuick: false }]);
  expect(await page.evaluate(() => window.startMessages)).toEqual([{ sourceId: 'panel-art', mode: 'crop' }]);
  expect(await page.evaluate(() => window.cropViewGenerates)).toEqual([]);

  // 面板裁切自己的生成路径不变：仍走 start + crop 批次。
  await ui.locator('#crop-left').fill('1');
  await expect(ui.locator('#crop-output')).toHaveText('输出 39 × 20');
  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropStarts.length)).toBe(2);
  expect(await page.evaluate(() => window.cropStarts[1]))
    .toEqual({ sourceId: 'panel-art', sourceIds: ['panel-art'],
      crop: { left: 1, right: 0, top: 0, bottom: 0, keepSize: false } });

  // 再进大图：同一源图沿用面板里刚改的保留区，不把框重置。
  await expect(ui.locator('#crop-generate')).toBeEnabled();
  await ui.getByRole('button', { name: '放大裁切' }).click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await expect(ui.locator('#crop-left')).toHaveValue('1');
  await expect(ui.locator('#crop-output')).toHaveText('输出 39 × 20');
});


// ---- 代码评审修复（#77）：恢复入口复位、菜单可达性、最近工具与锚点 ----

/** 彩色底合图：自动模式判为非均匀白底，需要本机智能模型。 */
async function postColoredMontage(page) {
  await page.evaluate(async () => {
    const width = 240;
    const height = 140;
    const pixels = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) pixels.push([40 + (x % 180), 90, 160, 255]);
    }
    const bytes = await window.makePngSized(width, height, pixels);
    const source = {
      id: 'color-montage', name: '彩色底合图', layerWidth: width, layerHeight: height,
      imageWidth: width, imageHeight: height
    };
    window.splitSources = [{ source, bytes }];
    window.postToUI({ type: 'selection', state: 'ready', sources: [source], source, bytes, total: 1 });
  });
}

test('助手恢复入口在改用本地路径、无需助手的成功或选区清空后收起（#77）', async ({ page }) => {
  await page.route(HELPER + '/**', route => route.abort('connectionrefused'));
  const ui = await openPanel(page, TRUSTED);
  const recovery = ui.locator('#helper-recovery');
  const splitButton = ui.locator('#panel-split').getByRole('button', { name: '图标拆分', exact: true });
  await ui.getByRole('tab', { name: '图标拆分' }).click();

  // 依赖助手的智能模型失败：恢复入口出现在首屏上方。
  await postColoredMontage(page);
  await splitButton.click();
  await expect(recovery).toBeVisible();
  await expect(recovery.getByRole('button', { name: '打开本机助手' })).toBeVisible();

  // 改用本地路径：恢复入口不再占首屏，且不提交任务。
  const startsBefore = await page.evaluate(() => window.startMessages.length);
  await ui.locator('#split-mode-white').click();
  await expect(recovery).toBeHidden();
  expect(await page.evaluate(() => window.startMessages.length)).toBe(startsBefore);

  // 再次失败后换成白底合图、本地拆分成功：恢复入口同样收起。
  await ui.locator('#split-mode-auto').click();
  await expect(recovery).toBeHidden();
  await splitButton.click();
  await expect(recovery).toBeVisible();
  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await expect(splitButton).toBeEnabled();
  await splitButton.click();
  await expect.poll(() => page.evaluate(() => window.splitRuns.length)).toBeGreaterThan(0);
  await expect(recovery).toBeHidden();

  // 选区清空时也收起：先用智能抠图把入口叫出来，再清空选区。
  await ui.getByRole('tab', { name: '白底抠图', exact: true }).click();
  await postSelection(page);
  await ui.locator('#quick-smart').click();
  await ui.locator('#run-smart').click();
  await expect(recovery).toBeVisible();
  await page.evaluate(() => window.postToUI({ type: 'selection', state: 'empty' }));
  await expect(recovery).toBeHidden();
  await expect(ui.locator('#helper-token')).toBeHidden();
});

test('无选区时点任一抠图工具只原地提示，不记偏好也不提交任务（#77／#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });

  for (const id of QUICK_EXECUTING_IDS) {
    const button = ui.locator('#' + id);
    await expectQuickUnavailable(button);
    await button.click({ force: true });
    await expect(ui.locator('#quick-status')).toHaveText('请选择图片图层后再执行。');
    await expect(ui.locator('#panel-body')).toBeHidden();
    // 被守卫拦下没有真正执行：不提交任务，也不把它记成最近工具。
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(ui.locator('#quick-bar button[aria-pressed="true"]')).toHaveCount(0);
  }
  await expectNoQuickRunMessages(page);
  await expectNoForbiddenQuickMessages(page);
});

test('无选区时快捷工具仍能悬停／聚焦读名称，点击不执行（#77／#83）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const targets = QUICK_TOOL_IDS.map(id => [ui.locator('#' + id), id]);
  for (const [button, id] of targets) {
    await expect(button).toHaveAttribute('aria-label', QUICK_TOOL_NAMES[id]);
    const label = QUICK_TOOL_HINTS[id];
    await button.hover();
    await expect.poll(() => quickHintText(button)).toContain(label);
    await page.mouse.move(0, 0);
    await expect.poll(() => quickHintText(button)).toBe('');
    await button.focus();
    await expect(button).toBeFocused();
    await expect.poll(() => quickHintText(button)).toContain(label);
    await button.click({ force: true });
    await expect.poll(() => page.evaluate(() => window.startMessages)).toEqual([]);
  }
  // 描边是预览入口：最后点击它会展开，但不能提交任务。
  await expect(ui.locator('#panel-outline')).toBeVisible();
  await expect(ui.locator('#run-outline')).toBeDisabled();
});

test('从快捷条进入大图裁切记为最近工具，收起后展开默认停在裁切（#77）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page);
  await postCropFixture(page, { width: 2, height: 2 });

  await ui.getByRole('button', { name: '裁切', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await ui.getByRole('button', { name: '收起', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeHidden();

  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '裁切' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-crop')).toBeVisible();
  await expect(ui.locator('#panel-matting')).toBeHidden();
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
});

test('大图裁切中点收起箭头回到快捷条，不提交裁切也不展开面板（#77）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page);
  await postCropFixture(page, { width: 4, height: 3 });
  await ui.getByRole('button', { name: '裁切', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  // 已改过的保留区是草稿，不是提交。
  await ui.locator('#crop-left').fill('1');
  await expect(ui.locator('#crop-output')).toHaveText('输出 3 × 3');

  await ui.locator('#quick-toggle').click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await expect(ui.locator('#panel-body')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.cropCloses)).toEqual([{ token: 801, toQuick: true }]);
  await expect.poll(() => ui.locator('body').evaluate(() => window.innerHeight)).toBe(72);
  expect(await page.evaluate(() => window.cropViewGenerates)).toEqual([]);
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
});

test('大图裁切生成期间快捷执行保持不可用，结束后恢复（#77／#83）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page, PURE_WHITE_PIXELS);
  await postCropFixture(page, { width: 2, height: 2 });
  const main = ui.locator('#quick-white-bg');
  const hole = ui.locator('#quick-hole');
  const split = ui.locator('#quick-split');

  await ui.getByRole('button', { name: '裁切', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await ui.locator('#crop-left').fill('1');
  await page.evaluate(() => { window.holdCropDone = true; });
  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropViewGenerates.length)).toBe(1);
  // 生成是异步解码后才有回执；等替身真正挂起回执，避免提交后立刻释放的竞态。
  await expect.poll(() => page.evaluate(() => typeof window.pendingCropDone)).toBe('function');

  // 生成中：抠图工具都不可用；大图入口仍可点，但守卫只提示、不多开一套大图。
  for (const id of QUICK_EXECUTING_IDS) await expectQuickUnavailable(ui.locator('#' + id));
  await main.dispatchEvent('click');
  await split.dispatchEvent('click');
  await hole.dispatchEvent('click');
  await expect(ui.locator('#crop-view')).toBeVisible();
  expect(await page.evaluate(() => window.cropViewGenerates.length)).toBe(1);
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
  expect(await page.evaluate(() => window.splitStarts)).toEqual([]);
  expect(await page.evaluate(() => window.editorOpens)).toEqual([]);

  // 生成结束后按当前选区恢复，快捷执行回到可用。
  await page.evaluate(() => {
    window.holdCropDone = false;
    const pending = window.pendingCropDone;
    window.pendingCropDone = null;
    pending();
  });
  await expect(ui.locator('#crop-view-status')).toContainText('已生成');
  for (const id of QUICK_EXECUTING_IDS) await expectQuickAvailable(ui.locator('#' + id));
  await expect(ui.locator('#crop-view')).toBeVisible();
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);

  // 第二轮：生成期间画布选区被清空，结束后按最新选区保持不可用，退出大图也不会提前启用。
  await ui.locator('#crop-top').fill('1');
  await page.evaluate(() => { window.holdCropDone = true; });
  await ui.locator('#crop-generate').click();
  await expect.poll(() => page.evaluate(() => window.cropViewGenerates.length)).toBe(2);
  await expect.poll(() => page.evaluate(() => typeof window.pendingCropDone)).toBe('function');
  await page.evaluate(() => window.postToUI({ type: 'selection', state: 'empty' }));
  await page.evaluate(() => {
    window.holdCropDone = false;
    const pending = window.pendingCropDone;
    window.pendingCropDone = null;
    pending();
  });
  await expect.poll(() => page.evaluate(() => window.cropViewResults.length)).toBe(2);
  await expectQuickUnavailable(main);
  await expectQuickUnavailable(split);
  await ui.getByRole('button', { name: '收起', exact: true }).click();
  await expect(ui.locator('#crop-view')).toBeHidden();
  await expectQuickUnavailable(main);
  await postSelection(page, PURE_WHITE_PIXELS);
  await expectQuickAvailable(main);
});

test('工具条不再请求窗口加高：收起 72px 只由工具条与状态条组成（#83／#84）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const whiteBg = ui.locator('#quick-white-bg');
  const toggle = ui.locator('#quick-toggle');
  // 浏览器宿主的 iframe 默认 624 高；这里缩到真实收起的 72 px（工具条 48 + 状态条 24）。
  await page.evaluate(({ width, height }) => window.resizeView(width, height), QUICK_SIZE);
  await expect.poll(() => ui.locator('body').evaluate(() => window.innerHeight)).toBe(72);
  const before = await whiteBg.boundingBox();

  // 悬停与聚焦只显示名称，不发窗口加高请求、不改窗口高度。
  await whiteBg.hover();
  await expect.poll(() => quickHintText(whiteBg)).toContain('白底抠图');
  const layout = await ui.locator('body').evaluate(() => {
    const line = document.getElementById('quick-status-bar').getBoundingClientRect();
    return { line: { top: line.top, bottom: line.bottom, height: line.height }, inner: innerHeight };
  });
  expect(layout.inner).toBe(72);
  expect(layout.line.height).toBe(QUICK_STATUS_HEIGHT);
  expect(layout.line.bottom).toBeLessThanOrEqual(layout.inner + 0.5);
  expect(await page.evaluate(() => window.pluginMessages
    .filter(message => message.type === 'mode-menu-open' || message.type === 'mode-menu-close')))
    .toEqual([]);

  // 开合只发面板请求，工具条按钮不移动。
  await toggle.click();
  // 宿主还没跟着加高（iframe 只有 72px），只看开合状态翻转，不要求面板此刻有高度。
  await expect(ui.locator('#panel-body')).toHaveJSProperty('hidden', false);
  await expect.poll(() => page.evaluate(() => window.pluginMessages.map(message => message.type)
    .filter(type => type === 'panel-expand' || type === 'panel-collapse')))
    .toEqual(['panel-expand']);
  expect(await page.evaluate(() => window.pluginMessages
    .filter(message => message.type === 'mode-menu-open' || message.type === 'mode-menu-close')))
    .toEqual([]);
  const after = await whiteBg.boundingBox();
  expect(after.width).toBe(before.width);
  expect(after.height).toBe(before.height);
  expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(0.5);
});

// ---- 常驻一行状态提示条（#84）：工具条之外的独立窄条 ----

async function postRunBatch(page, token, total, skipped = []) {
  await page.evaluate(payload => window.postToUI({
    type: 'batch', token: payload.token, mode: 'white-bg', total: payload.total,
    items: Array.from({ length: payload.total }, (_, index) => ({
      index, name: '图 ' + (index + 1), imageWidth: 2, imageHeight: 2
    })),
    skipped: payload.skipped
  }), { token, total, skipped });
}

async function postRunItem(page, token, itemIndex, total, ok, message = '') {
  await page.evaluate(payload => window.postToUI({
    type: 'done', token: payload.token, itemToken: 900 + payload.itemIndex,
    itemIndex: payload.itemIndex, total: payload.total, ok: payload.ok,
    width: payload.ok ? 2 : 0, height: payload.ok ? 2 : 0, message: payload.message
  }), { token, itemIndex, total, ok, message });
}

async function postRunDone(page, token, counts) {
  await page.evaluate(payload => window.postToUI({
    type: 'batch-done', token: payload.token, total: payload.total,
    succeeded: payload.succeeded, skippedCount: payload.skippedCount,
    failedCount: payload.failedCount, processed: payload.processed,
    message: payload.message || '本批已结束。'
  }), Object.assign({}, counts, { token }));
}

/** 状态提示条只读公开 DOM 几何与 computed style，不碰内部变量。 */
async function statusBarGeometry(ui) {
  return ui.locator('body').evaluate(() => {
    const bar = document.getElementById('quick-bar');
    const line = document.getElementById('quick-status-bar');
    const span = document.getElementById('quick-status');
    const text = document.getElementById('quick-status-text');
    const details = document.getElementById('quick-details');
    const barRect = bar.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    const spanRect = span.getBoundingClientRect();
    const detailsRect = details.getBoundingClientRect();
    const style = getComputedStyle(span);
    return {
      innerHeight,
      parentIsBody: line.parentElement === document.body,
      inBar: bar.contains(span),
      bar: { top: barRect.top, bottom: barRect.bottom, height: barRect.height },
      line: {
        top: lineRect.top, bottom: lineRect.bottom, height: lineRect.height,
        left: lineRect.left, right: lineRect.right
      },
      span: {
        top: spanRect.top, bottom: spanRect.bottom, height: spanRect.height,
        left: spanRect.left, right: spanRect.right,
        scrollWidth: text.scrollWidth, clientWidth: text.clientWidth
      },
      details: { top: detailsRect.top, bottom: detailsRect.bottom, height: detailsRect.height },
      role: span.getAttribute('role'),
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      textOverflow: style.textOverflow
    };
  });
}

async function setFigmaTheme(ui, name, palette) {
  await ui.locator('html').evaluate((root, theme) => {
    root.classList.remove('figma-light', 'figma-dark');
    root.classList.add('figma-' + theme.name);
    let style = root.querySelector('#figma-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'figma-style';
      document.head.appendChild(style);
    }
    style.textContent = ':root{' + Object.entries(theme.palette)
      .map(([key, value]) => `--figma-color-${key}:${value}`).join(';') + '}';
  }, { name, palette });
}

test('状态提示条常驻在工具条外，收起高度固定为 72px 且文字变化不伸缩（#84）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await page.evaluate(({ width, height }) => window.resizeView(width, height), QUICK_SIZE);
  await expect.poll(() => ui.locator('body').evaluate(() => innerHeight)).toBe(72);
  await expect(ui.locator('#quick-status-bar')).toBeVisible();
  await expect(ui.locator('#quick-status')).toHaveText('未选择图片');

  const idle = await statusBarGeometry(ui);
  expect(idle.parentIsBody).toBe(true);
  expect(idle.inBar).toBe(false);
  expect(idle.role).toBe('status');
  expect(idle.bar.height).toBe(QUICK_BAR_HEIGHT);
  expect(idle.line.height).toBe(QUICK_STATUS_HEIGHT);
  expect(idle.line.top).toBeGreaterThanOrEqual(idle.bar.bottom - 0.5);
  expect(idle.span.height).toBeLessThanOrEqual(QUICK_STATUS_HEIGHT);
  expect(idle.innerHeight).toBe(QUICK_SIZE.height);
  expect(idle.whiteSpace).toBe('nowrap');
  expect(idle.overflow).toBe('hidden');
  expect(idle.textOverflow).toBe('ellipsis');

  const expectStable = async () => {
    const now = await statusBarGeometry(ui);
    expect(now.innerHeight).toBe(QUICK_SIZE.height);
    expect(now.bar).toEqual(idle.bar);
    expect(now.line).toEqual(idle.line);
    expect(now.span.height).toBe(idle.span.height);
    return now;
  };

  await postSelection(page);
  await expect(ui.locator('#quick-status')).toHaveText('已选中 1 张图片');
  await expectStable();

  // 超长说明只做单行省略，不撑高状态条。
  await page.evaluate(message => window.postToUI({
    type: 'selection', state: 'unsupported', reason: 'container', message
  }), '请直接选中图片图层本身。插件不会在组、Frame、组件或实例里查找图片。'.repeat(8));
  await expect(ui.locator('#quick-status')).toContainText('请直接选中图片图层本身');
  const longNotice = await expectStable();
  expect(longNotice.span.scrollWidth).toBeGreaterThan(longNotice.span.clientWidth);

  await postSelection(page);
  await postRunBatch(page, 11, 5);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/5');
  await expectStable();
  for (let index = 0; index < 3; index += 1) await postRunItem(page, 11, index, 5, true);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 3/5');
  await expectStable();

  await postRunDone(page, 11, {
    total: 5, succeeded: 4, skippedCount: 1, failedCount: 0, processed: 5
  });
  await expect(ui.locator('#quick-status')).toHaveText('完成 4 张 · 跳过 1 张');
  await expectStable();

  await postRunBatch(page, 12, 2);
  await postRunItem(page, 12, 0, 2, true);
  await postRunItem(page, 12, 1, 2, false, '四边不是白底：本次没有生成图层；原图未修改。');
  await postRunDone(page, 12, {
    total: 2, succeeded: 1, skippedCount: 0, failedCount: 1, processed: 2
  });
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张 · 失败 1 张');
  await expect(ui.locator('#quick-details')).toHaveText('详情');
  await expect(ui.locator('#quick-details')).toHaveAttribute('aria-label', '查看失败详情');
  await expect(ui.locator('#quick-details')).toBeVisible();
  await expect(ui.locator('#quick-status')).not.toHaveAttribute('title');
  const failure = await expectStable();
  expect(failure.details.height).toBeLessThanOrEqual(QUICK_STATUS_HEIGHT);
});

test('运行中点的工具不记为最近工具，临时说明也不顶掉处理中（#82／#83／#84）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page, PURE_WHITE_PIXELS);

  await ui.locator('#quick-white-bg').click();
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  await expect(ui.locator('#quick-white-bg')).toHaveAttribute('aria-pressed', 'true');

  // 运行中点特效／镂空／裁切都被守卫拦下：说明只暂时记着，状态仍是处理中。
  await ui.locator('#quick-effect').dispatchEvent('click');
  await ui.locator('#quick-hole').dispatchEvent('click');
  await ui.locator('#quick-crop').dispatchEvent('click');
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  for (const id of ['quick-effect', 'quick-hole', 'quick-crop']) {
    await expect(ui.locator('#' + id)).toHaveAttribute('aria-pressed', 'false');
  }
  await expect(ui.locator('#quick-white-bg')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.startMessages.length)).toBe(1);
  expect(await page.evaluate(() => window.editorOpens)).toEqual([]);
  expect(await page.evaluate(() => window.cropOpens)).toEqual([]);

  // 本批结束后仍按真实执行结果给摘要，被拦下的说明不会补显示。
  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, ok: true, message: '✅ 已生成' }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');

  // 非运行时的守卫说明仍照常出现，但同样不记最近工具。
  await page.evaluate(() => window.postToUI({ type: 'selection', state: 'empty' }));
  await ui.locator('#quick-hole').click();
  await expect(ui.locator('#quick-status')).toHaveText('请选择一张图片图层。');
  await expect(ui.locator('#quick-hole')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.locator('#quick-white-bg')).toHaveAttribute('aria-pressed', 'true');
});

test('batch-done 只在 token 明确相等时收尾，null token 不改当前批次（#84）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postRunBatch(page, 41, 3);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/3');
  await postRunItem(page, 41, 0, 3, true);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 1/3');

  // 缺 token 的汇总不得匹配当前批次，也不得提前结束运行或改写计数。
  await page.evaluate(() => window.postToUI({
    type: 'batch-done', token: null, total: 3, succeeded: 9, skippedCount: 0,
    failedCount: 0, processed: 3, message: '不应显示'
  }));
  await expect(ui.locator('#quick-status')).toHaveText('处理中 1/3');
  await expect(ui.locator('#quick-details')).toBeHidden();

  // 另一个 token 的晚到汇总同样忽略；只有当前 token 才收尾。
  await postRunDone(page, 99, {
    total: 3, succeeded: 8, skippedCount: 0, failedCount: 0, processed: 3
  });
  await expect(ui.locator('#quick-status')).toHaveText('处理中 1/3');
  await postRunDone(page, 41, {
    total: 3, succeeded: 3, skippedCount: 0, failedCount: 0, processed: 3
  });
  await expect(ui.locator('#quick-status')).toHaveText('完成 3 张');
});

test('状态优先级为失败 > 处理中 > 结果 > 选区摘要，详情是唯一失败入口（#84）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page);
  await expect(ui.locator('#quick-status')).toHaveText('已选中 1 张图片');

  // 处理中显示已处理／总数。
  await postRunBatch(page, 21, 3);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/3');
  await postRunItem(page, 21, 0, 3, true);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 1/3');

  // 失败覆盖处理中，并同时给出完成数。
  await postRunItem(page, 21, 1, 3, false, '四边不是白底：本次没有生成图层；原图未修改。');
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张 · 失败 1 张');
  await expect(ui.locator('#quick-details')).toBeVisible();
  expect(await ui.locator('#batch-detail-open').count()).toBe(0);

  // 后续成功不把失败覆盖掉。
  await postRunItem(page, 21, 2, 3, true);
  await expect(ui.locator('#quick-status')).toHaveText('完成 2 张 · 失败 1 张');
  await postRunDone(page, 21, {
    total: 3, succeeded: 2, skippedCount: 0, failedCount: 1, processed: 3
  });
  await expect(ui.locator('#quick-status')).toHaveText('完成 2 张 · 失败 1 张');

  // 提示条里的「详情」是唯一失败入口：展开面板并定位到批次明细。
  await ui.locator('#quick-details').click();
  await expect(ui.locator('#panel-body')).toBeVisible();
  await expect(ui.locator('#quick-status-bar')).toBeVisible();
  await expect(ui.locator('#batch-details')).toHaveJSProperty('open', true);
  await expect(ui.locator('#batch-list')).toBeVisible();
  await expect(ui.locator('#batch-list')).toContainText('四边不是白底');
  await expect(ui.locator('#batch-list')).toBeFocused();
  await expect(ui.locator('#batch-detail-open')).toHaveCount(0);

  // 选区变化清除最近结果，回到选区摘要；没有失败就不再有详情入口。
  await postSelection(page, SOURCE_PIXELS, { id: 'panel-b', name: '按钮底图 B' });
  await expect(ui.locator('#quick-status')).toHaveText('按钮底图 B\n源图 2 × 2 · 图层 472 × 606');
  await expect(ui.locator('#quick-details')).toBeHidden();

  // 结果覆盖选区摘要，并保留到下一次操作。
  await postRunBatch(page, 22, 1);
  await postRunItem(page, 22, 0, 1, true);
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await expect(ui.locator('#quick-details')).toBeHidden();
  await page.waitForTimeout(250);
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');

  // 跳过是中性结果：不是失败，也不出现详情入口。
  await postRunBatch(page, 23, 1, [{ name: '标题文字', message: '没有图片填充。' }]);
  await postRunDone(page, 23, {
    total: 1, succeeded: 0, skippedCount: 1, failedCount: 0, processed: 1
  });
  await expect(ui.locator('#quick-status')).toHaveText('跳过 1 张');
  await expect(ui.locator('#quick-status')).not.toHaveClass(/error/);
  await expect(ui.locator('#quick-details')).toBeHidden();
});

test('展开面板中提示条仍可见，浅／深主题下可读且使用 role=status（#84）', async ({ page }, testInfo) => {
  const ui = await openPanel(page, TRUSTED);
  await expect(ui.locator('#quick-status-bar')).toBeVisible();
  const layout = await ui.locator('body').evaluate(() => {
    const bar = document.getElementById('quick-bar').getBoundingClientRect();
    const line = document.getElementById('quick-status-bar').getBoundingClientRect();
    const panel = document.getElementById('panel-body').getBoundingClientRect();
    return {
      innerHeight,
      barBottom: bar.bottom,
      lineTop: line.top,
      lineBottom: line.bottom,
      panelTop: panel.top
    };
  });
  expect(layout.innerHeight).toBeGreaterThanOrEqual(200);
  expect(layout.innerHeight).toBeLessThan(624);
  expect(layout.lineTop).toBeGreaterThanOrEqual(layout.barBottom - 0.5);
  expect(layout.panelTop).toBeGreaterThanOrEqual(layout.lineBottom - 0.5);

  await postSelection(page);
  await postRunBatch(page, 31, 1);
  await postRunItem(page, 31, 0, 1, false, '四边不是白底：本次没有生成图层；原图未修改。');
  await expect(ui.locator('#quick-status')).toHaveText('失败 1 张');
  await expect(ui.locator('#quick-status')).toHaveAttribute('role', 'status');

  await setFigmaTheme(ui, 'light', {
    bg: '#ffffff', 'bg-secondary': '#f5f5f5', border: '#dedede',
    text: '#222222', 'text-secondary': '#595959', 'text-danger': '#bd2915'
  });
  await expect(ui.locator('#quick-status-bar')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(ui.locator('#quick-status')).toHaveCSS('background-color', 'rgb(245, 245, 245)');
  await expect(ui.locator('#quick-status')).toHaveCSS('color', 'rgb(189, 41, 21)');

  await page.screenshot({ path: testInfo.outputPath('panel-light.png') });

  await setFigmaTheme(ui, 'dark', {
    bg: '#2c2c2c', 'bg-secondary': '#383838', border: '#505050',
    text: '#f5f5f5', 'text-secondary': '#c2c2c2', 'text-danger': '#ffaaa4'
  });
  await expect(ui.locator('#quick-status-bar')).toHaveCSS('background-color', 'rgb(44, 44, 44)');
  await expect(ui.locator('#quick-status')).toHaveCSS('background-color', 'rgb(56, 56, 56)');
  await expect(ui.locator('#quick-status')).toHaveCSS('color', 'rgb(255, 170, 164)');
  await expect(ui.locator('#quick-status')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('panel-dark.png') });
});

// ---- 展开面板跟随最近工具（#85）：六工具映射、只换视图与 72px 接缝 ----

/** 展开面板当前选中的分组 id，避免在断言里重复读 ARIA。 */
async function selectedPanelId(ui) {
  return ui.locator('[role="tab"][aria-selected="true"]').evaluate(node => node.id);
}

/** 快捷条上保留淡高亮的工具；没有记录时为空。 */
async function pressedQuickIds(ui) {
  return ui.locator('#quick-bar .quick-actions button[aria-pressed="true"]')
    .evaluateAll(nodes => nodes.map(node => node.id));
}

test('展开面板跟随最近点过的工具：拆分与裁切记住，面板切换不改最近（#85）', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  const toggle = ui.getByRole('button', { name: '展开设置' });

  // 本会话还没有记录：展开落在抠图设置，八个工具都不高亮。
  await toggle.click();
  await expect(ui.getByRole('tab', { name: '白底抠图', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-matting')).toBeVisible();
  expect(await pressedQuickIds(ui)).toEqual([]);

  // 只换视图：点拆分页签不发任务，也不制造最近记录。
  await ui.getByRole('tab', { name: '图标拆分' }).click();
  await expect(ui.locator('#panel-split')).toBeVisible();
  // 只换视图：不发 start，也不发 crop-open／editor-open。
  await expectNoQuickRunMessages(page);
  await ui.getByRole('button', { name: '收起设置' }).click();
  await toggle.click();
  await expect(ui.getByRole('tab', { name: '白底抠图', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-matting')).toBeVisible();
  await ui.getByRole('button', { name: '收起设置' }).click();

  // 快捷条点过图标拆分：淡高亮拆分，展开默认拆分设置。
  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] }
  ]);
  await ui.locator('#quick-split').click();
  await expect.poll(() => page.evaluate(() => window.splitStarts.length)).toBe(1);
  await expect(ui.locator('#quick-split')).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(ui.getByRole('tab', { name: '图标拆分' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-split')).toBeVisible();

  // 展开后切回抠图看设置再收起：最近工具仍是拆分，不被页签点击改写。
  await ui.getByRole('tab', { name: '白底抠图', exact: true }).click();
  await expect(ui.locator('#panel-matting')).toBeVisible();
  expect(await pressedQuickIds(ui)).toEqual([]);
  await ui.getByRole('button', { name: '收起设置' }).click();
  await toggle.click();
  await expect(ui.getByRole('tab', { name: '图标拆分' })).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => window.startMessages.length)).toBe(1);

  // 快捷条点过裁切：展开默认裁切设置，裁切图标保留淡高亮。
  await ui.getByRole('button', { name: '收起设置' }).click();
  await postSelection(page);
  await postCropFixture(page, { width: 2, height: 2 });
  await ui.locator('#quick-crop').click();
  await expect(ui.locator('#crop-view')).toBeVisible();
  await ui.getByRole('button', { name: '收起', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.cropCloses.length)).toBe(1);
  await toggle.click();
  await expect(ui.getByRole('tab', { name: '裁切' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-crop')).toBeVisible();
  expect(await pressedQuickIds(ui)).toEqual([]);

  // 任意抠图工具真正提交任务后才映射回抠图设置组：被守卫拦下的点击不再改写记录。
  await ui.getByRole('button', { name: '收起设置' }).click();
  await page.evaluate(() => window.postToUI({ type: 'selection', state: 'empty' }));
  await expect(ui.locator('#quick-status')).toHaveText('未选择图片');
  await expectQuickUnavailable(ui.locator('#quick-white-bg'));
  await ui.locator('#quick-white-bg').click({ force: true });
  // 拦下的点击不改写已有的裁切记录：展开仍落在裁切设置。
  expect(await pressedQuickIds(ui)).toEqual(['quick-crop']);
  await toggle.click();
  await expect(ui.getByRole('tab', { name: '裁切' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-crop')).toBeVisible();
  await ui.getByRole('button', { name: '收起设置' }).click();

  // 白底与特效实际提交任务；镂空在有效单图时打开大图。
  await postSelection(page, PURE_WHITE_PIXELS);
  await expect(ui.locator('#quick-status')).toHaveText('已选中 1 张图片');
  for (const [id, start] of [
    ['quick-white-bg', () => ui.locator('#quick-white-bg').click()],
    ['quick-effect', () => ui.locator('#quick-effect').click()]
  ]) {
    const before = await page.evaluate(() => window.resultMessages.length);
    await start();
    await expect(ui.locator('#' + id)).toHaveAttribute('aria-pressed', 'true');
    // 等 UI 真正处理完这一项，再用它回执里的 token 结束，避免和下一批抢时序。
    await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(before + 1);
    const token = await page.evaluate(() => window.resultMessages.at(-1).token);
    await page.evaluate(value => window.postToUI({
      type: 'done', token: value, ok: true, message: '✅ 已生成'
    }), token);
    await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
    await toggle.click();
    await expect(ui.locator('#' + id)).toHaveAttribute('aria-selected', 'true');
    await expect(ui.locator('#panel-matting')).toBeVisible();
    expect(await pressedQuickIds(ui)).toEqual([]);
    await ui.getByRole('button', { name: '收起设置' }).click();
  }
  await postDonutSelection(page);
  await expect(ui.locator('#quick-hole')).not.toHaveAttribute('aria-disabled', 'true');
  await ui.locator('#quick-hole').click();
  await expect(ui.locator('#editor')).toBeVisible();
  await ui.locator('#editor-cancel').click();
  await expect(ui.locator('#editor')).toBeHidden();
  await expect(ui.locator('#quick-hole')).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(ui.locator('#quick-hole')).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-matting')).toBeVisible();
  expect(await pressedQuickIds(ui)).toEqual([]);
  await ui.getByRole('button', { name: '收起设置' }).click();
  // 展开与切换全程没有补发任务：只有前面的拆分和白底／特效两次真实执行。
  expect(await page.evaluate(() => window.startMessages.length)).toBe(3);
});

test('面板内显式执行也记为本会话最近工具：展开回到该组，改选与完成不恢复旧分组（#85）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await expect(ui.getByRole('tab', { name: '白底抠图', exact: true })).toHaveAttribute('aria-selected', 'true');
  expect(await pressedQuickIds(ui)).toEqual([]);

  // 面板里执行图标拆分：淡高亮跟着更新，面板保持拆分组不被切走。
  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await ui.getByRole('tab', { name: '图标拆分' }).click();
  await ui.locator('#run-split').click();
  await expect.poll(() => page.evaluate(() => window.splitStarts.length)).toBe(1);
  await expect(ui.locator('#quick-split')).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-split')).toBeVisible();
  // 重复结果卡片隐藏，但结果细节仍保留可读。
  await expect.poll(() => page.evaluate(() => window.splitRuns.length)).toBeGreaterThan(0);
  await expect(ui.locator('#split-result')).toBeHidden();
  await expect(ui.locator('#split-count')).toContainText('2');

  // 切回抠图设置、收起再展开：仍按最近执行过的拆分打开；改选不恢复旧分组。
  await ui.getByRole('tab', { name: '白底抠图', exact: true }).click();
  await ui.getByRole('button', { name: '收起设置' }).click();
  await postSelection(page);
  await expect(ui.locator('#quick-split')).toHaveAttribute('aria-pressed', 'true');
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '图标拆分' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#panel-split')).toBeVisible();

  // 面板里显式点白底抠图：记录白底，收起再展开回到抠图设置。
  await ui.getByRole('tab', { name: '白底抠图', exact: true }).click();
  await expect(ui.locator('#run-white-bg')).toBeEnabled();
  await ui.locator('#run-white-bg').click();
  await expect.poll(() => page.evaluate(() => window.startMessages.at(-1)))
    .toEqual({ sourceId: 'panel-art', mode: 'white-bg' });
  await expect(ui.locator('#quick-white-bg')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(2);
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 2, ok: true, message: '✅ 已生成「光效底图 白底抠图」，尺寸 2 × 2；原图未修改。'
  }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await ui.getByRole('button', { name: '收起设置' }).click();
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(await selectedPanelId(ui)).toBe('quick-white-bg');
});

test('本会话无记录默认抠图；面板切换不写记录，重开不恢复上次分组与高亮（#85）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });
  await postSelection(page, PURE_WHITE_PIXELS);

  // 手动看拆分设置、收起再展开：没有点过任何工具，仍回抠图设置。
  await ui.getByRole('button', { name: '展开设置' }).click();
  await ui.getByRole('tab', { name: '图标拆分' }).click();
  await expect(ui.locator('#panel-split')).toBeVisible();
  await ui.getByRole('button', { name: '收起设置' }).click();
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(await selectedPanelId(ui)).toBe('quick-white-bg');
  expect(await pressedQuickIds(ui)).toEqual([]);
  await expectNoQuickRunMessages(page);

  // 跑完一次白底抠图：只留淡高亮与抠图默认，不恢复“上次分组”。
  await ui.getByRole('button', { name: '收起设置' }).click();
  await ui.locator('#quick-white-bg').click();
  await expect(ui.locator('#quick-white-bg')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: true, message: '✅ 已生成「光效底图 白底抠图」，尺寸 2 × 2；原图未修改。'
  }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');

  // 重开插件：无高亮、无任务、无摘要，展开仍是默认抠图设置。
  await page.mouse.move(0, 0);
  await page.reload();
  const reopened = page.frameLocator('iframe[title="bridge"]').frameLocator('iframe[title="preview"]');
  await expect(reopened.locator('#quick-bar')).toBeVisible();
  await expect(reopened.locator('#quick-status')).toHaveText('未选择图片');
  expect(await reopened.locator('#quick-bar button[aria-pressed="true"]').count()).toBe(0);
  await reopened.getByRole('button', { name: '展开设置' }).click();
  await expect(reopened.locator('#panel-matting')).toBeVisible();
  await expect(reopened.getByRole('tab', { name: '白底抠图', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(reopened.locator('#panel-split')).toBeHidden();
  await expect(reopened.locator('#panel-crop')).toBeHidden();
  expect(await page.evaluate(() => window.startMessages)).toEqual([]);
});

test('88px顶部占用下动态面板无横向溢出，达到624上限后内容滚动且助手恢复可见（#84／#85）', async ({ page }) => {
  await page.route(HELPER + '/**', route => route.abort('connectionrefused'));
  const ui = await openPanel(page, TRUSTED);

  // 顶部工具条 48px + 常驻提示条 24px 固定占用，面板从 72px 开始，窗口按内容缩高。
  const top = await ui.locator('body').evaluate(() => {
    const bar = document.getElementById('quick-bar').getBoundingClientRect();
    const line = document.getElementById('quick-status-bar').getBoundingClientRect();
    const panel = document.getElementById('panel-body').getBoundingClientRect();
    return {
      inner: { width: innerWidth, height: innerHeight },
      barHeight: bar.height, barBottom: bar.bottom,
      lineHeight: line.height, lineTop: line.top, lineBottom: line.bottom,
      panelTop: panel.top
    };
  });
  expect(top.inner.width).toBe(440);
  expect(top.inner.height).toBeGreaterThanOrEqual(200);
  expect(top.inner.height).toBeLessThan(624);
  expect(top.barHeight).toBe(QUICK_BAR_HEIGHT);
  expect(top.lineHeight).toBe(40);
  expect(top.lineTop).toBeGreaterThanOrEqual(top.barBottom - 0.5);
  expect(top.lineBottom).toBe(QUICK_BAR_HEIGHT + 40);
  expect(top.panelTop).toBeGreaterThanOrEqual(top.lineBottom - 0.5);

  // 展开长选区原因，内容达到 624px 上限后只在 #app-scroll 内滚动。
  const longSkip = { name: '标题文字', message: '没有图片填充。'.repeat(240) };
  await postBatchSelection(page, BATCH_SOURCES, [longSkip]);
  await ui.locator('#batch-details > summary').click();
  await expect(ui.locator('#batch-list')).toContainText('按钮底图');

  // 助手未配对时点智能抠图：恢复入口出现在底部状态区上方。
  await ui.locator('#quick-smart').click();
  await ui.locator('#run-smart').click();
  await expect(ui.locator('#helper-recovery')).toBeVisible();
  await ui.locator('#selection-details > summary').click();
  await expect.poll(() => ui.locator('body').evaluate(() => innerHeight)).toBe(624);

  const metrics = await ui.locator('body').evaluate(() => {
    const scroller = document.getElementById('app-scroll');
    return {
      innerWidth,
      rootScrollWidth: document.documentElement.scrollWidth,
      rootClientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
      scrollerScrollWidth: scroller.scrollWidth,
      scrollerClientWidth: scroller.clientWidth,
      scrollerScrollHeight: scroller.scrollHeight,
      scrollerClientHeight: scroller.clientHeight
    };
  });
  expect(metrics.innerWidth).toBe(PANEL_SIZE.width);
  expect(metrics.rootScrollWidth).toBeLessThanOrEqual(metrics.rootClientWidth);
  expect(metrics.bodyScrollWidth).toBeLessThanOrEqual(metrics.bodyClientWidth);
  expect(metrics.scrollerScrollWidth).toBeLessThanOrEqual(metrics.scrollerClientWidth);
  expect(metrics.scrollerScrollHeight).toBeGreaterThan(metrics.scrollerClientHeight);

  // 滚到底：底部状态与助手恢复入口都还在窗口内，不被内容区盖住。
  await ui.locator('#app-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  const bottom = await ui.locator('body').evaluate(() => {
    const status = document.getElementById('status').getBoundingClientRect();
    const recovery = document.getElementById('helper-recovery').getBoundingClientRect();
    return {
      scrollTop: document.getElementById('app-scroll').scrollTop,
      status: { top: status.top, bottom: status.bottom, height: status.height },
      recovery: { top: recovery.top, bottom: recovery.bottom, height: recovery.height }
    };
  });
  expect(bottom.scrollTop).toBeGreaterThan(0);
  expect(bottom.status.top).toBeGreaterThanOrEqual(0);
  expect(bottom.status.bottom).toBeLessThanOrEqual(PANEL_SIZE.height);
  expect(bottom.recovery.height).toBeGreaterThan(0);
  expect(bottom.recovery.top).toBeGreaterThanOrEqual(0);
  expect(bottom.recovery.bottom).toBeLessThanOrEqual(624);
  await expect(ui.locator('#status')).toBeHidden();
  await expect(ui.locator('#helper-recovery').getByRole('button', { name: '打开本机助手' })).toBeVisible();
});

test('最近工具只改展开默认分组：显式执行、设置、批次明细与结果卡片仍可用（#85）', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED, { collapsed: true });

  // 先记录拆分并把它拆完，展开默认拆分页；重复结果卡片隐藏，细节保留。
  await postSplitMontage(page, 240, 140, [
    { x: 20, y: 20, w: 80, h: 80, rgba: [30, 60, 90, 255] },
    { x: 140, y: 30, w: 80, h: 80, rgba: [200, 50, 50, 255] }
  ]);
  await ui.locator('#quick-split').click();
  await expect.poll(() => page.evaluate(() => window.splitRuns.length)).toBeGreaterThan(0);
  await ui.getByRole('button', { name: '展开设置' }).click();
  await expect(ui.getByRole('tab', { name: '图标拆分' })).toHaveAttribute('aria-selected', 'true');
  await expect(ui.locator('#split-result')).toBeHidden();
  await expect(ui.locator('#split-count')).toContainText('2');
  await expect(ui.locator('#split-summary-text')).toContainText('2');

  // 切回抠图：高亮不变，特效高级选项仍可改，显式执行按钮按这份设置提交。
  await ui.getByRole('tab', { name: '白底抠图', exact: true }).click();
  expect(await pressedQuickIds(ui)).toEqual([]);
  await postSelection(page);
  await ui.locator('#quick-effect').click();
  await ui.locator('#effect-settings > summary').click();
  await ui.locator('#defringe').evaluate(input => {
    input.value = '0.5';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(ui.locator('#defringe-value')).toHaveText('0.50');
  await ui.locator('#rebuild-alpha').check();
  await ui.locator('#run-black').click();
  await ui.locator('#run-effect').click();
  await expect.poll(() => page.evaluate(() => window.lastStartMessage)).toEqual({
    sourceId: 'panel-art', mode: 'black', defringeStrength: 0.5, rebuildAlpha: true, trim: true
  });

  // 批次计数与「批次明细」仍可用：覆盖首屏只留计数，逐项原因可展开。
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 2, ok: true, message: '✅ 已生成'
  }));
  await postBatchSelection(page, BATCH_SOURCES, [
    { name: '标题文字', message: '没有图片填充，已跳过。' }
  ]);
  await expect(ui.locator('#quick-status')).toHaveText('已选中 2 张图片');
  await expect(ui.locator('#batch-counts')).toHaveText('成功 0 · 跳过 1 · 失败 0');
  await ui.locator('#batch-details > summary').click();
  await expect(ui.locator('#batch-list')).toContainText('光效底图');
  await expect(ui.locator('#batch-list')).toContainText('标题文字');
});

test('展开运行中仍能切八页签且不提交第二个任务，收起后恢复快捷守卫', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page, PURE_WHITE_PIXELS);
  await ui.locator('#run-white-bg').click();
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);
  await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  const ids = [...QUICK_TOOL_IDS.slice(1), QUICK_TOOL_IDS[0]];
  for (const id of ids) {
    const tab = ui.locator('#' + id);
    await expect(tab).not.toHaveAttribute('aria-disabled', 'true');
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(ui.locator('#quick-status')).toHaveText('处理中 0/1');
  }
  expect(await page.evaluate(() => window.startMessages)).toHaveLength(1);
  expect(await page.evaluate(() => window.editorOpens)).toEqual([]);
  expect(await page.evaluate(() => window.cropOpens)).toEqual([]);
  await ui.locator('#quick-toggle').click();
  await expectQuickUnavailable(ui.locator('#quick-effect'));
  // ARIA-disabled remains focusable; force sends the real pointer event to exercise its guard.
  await ui.locator('#quick-effect').click({ force: true });
  expect(await page.evaluate(() => window.startMessages)).toHaveLength(1);
  await page.evaluate(() => window.postToUI({ type: 'done', token: 1, ok: true, message: '✅ 已生成' }));
  await expect(ui.locator('#quick-status')).toHaveText('完成 1 张');
  await ui.locator('#quick-toggle').click();
  await expect(ui.locator('#quick-white-bg')).toHaveAttribute('aria-selected', 'true');
});

test('共享设置跨逻辑页保持，更多设置折叠不会重置执行参数', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page, DARK_PIXELS);
  await ui.locator('#trim-transparent').check();
  await openAdvanced(ui);
  await ui.locator('#run-black').click();
  await ui.locator('#defringe').fill('0.5');
  await ui.locator('#rebuild-alpha').check();
  await ui.locator('#effect-settings > summary').click();
  await expect(ui.locator('#defringe')).toBeHidden();
  await expect(ui.locator('#effect-summary')).toHaveText('裁透明边');
  await ui.locator('#quick-smart').click();
  await expect(ui.locator('#trim-transparent')).toBeChecked();
  await ui.locator('#trim-transparent').uncheck();
  await ui.locator('#quick-hole').click();
  await ui.locator('#quick-white-bg').click();
  await expect(ui.locator('#trim-transparent')).not.toBeChecked();
  await ui.locator('#quick-effect').click();
  await expect(ui.locator('#run-black')).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#effect-summary')).toHaveText('保留原尺寸');
  await expect(ui.locator('#effect-settings')).not.toHaveAttribute('open', '');
  await ui.locator('#run-effect').click();
  await expect.poll(() => page.evaluate(() => window.lastStartMessage)).toEqual({
    sourceId: 'panel-art', mode: 'black', defringeStrength: 0.5, rebuildAlpha: true, trim: false
  });
  await expect.poll(() => page.evaluate(() => window.resultInfo && window.resultInfo.pixels)).toEqual(DARK_OUTPUT);
});

test('助手只在相关页面显示，拆分更多设置改变真实高度且收起保留摘要', async ({ page }) => {
  await page.route(HELPER + '/**', route => route.abort('connectionrefused'));
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  const height = () => ui.locator('body').evaluate(() => innerHeight);
  for (const id of ['quick-white-bg', 'quick-effect', 'quick-hole', 'quick-crop']) {
    await ui.locator('#' + id).click();
    await expect(ui.locator('#helper-panel')).toBeHidden();
  }
  await ui.locator('#quick-smart').click();
  await expect(ui.locator('#helper-panel')).toBeVisible();
  await ui.locator('#quick-split').click();
  await expect(ui.locator('#helper-panel')).toBeVisible();
  await ui.locator('#split-mode-white').click();
  await expect(ui.locator('#helper-panel')).toBeHidden();
  const compact = await height();
  await ui.locator('#split-advanced-toggle').click();
  await ui.locator('#split-output-skill').click();
  await ui.locator('#split-shape-rounded').click();
  await ui.locator('#split-tile-size').fill('256');
  await expect.poll(height).toBeGreaterThan(compact);
  await ui.locator('#quick-crop').click();
  await expect(ui.locator('#crop-stage')).toHaveCSS('height', '192px');
  await ui.locator('#quick-split').click();
  await expect(ui.locator('#split-output-skill')).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.locator('#split-tile-size')).toHaveValue('256');
  await expect(ui.locator('#split-shape-rounded')).toHaveAttribute('aria-pressed', 'true');
  await ui.locator('#split-advanced-toggle').click();
  await expect(ui.locator('#split-settings-summary')).toHaveText('技能裁切 · 圆角');
  await expect.poll(height).toBe(compact);
  await ui.locator('#split-mode-model').click();
  await expect(ui.locator('#helper-panel')).toBeVisible();
  const requests = await page.evaluate(() => window.panelSizes.filter(entry => entry.type === 'panel-resize'));
  expect(requests.length).toBeGreaterThan(2);
  for (const entry of requests) {
    expect(entry.requested).toBeGreaterThanOrEqual(200);
    expect(entry.requested).toBeLessThanOrEqual(624);
    expect(entry.keys.sort()).toEqual(['height', 'type']);
  }
  await expectNoQuickRunMessages(page);
});

test('详细状态默认隐藏，失败摘要不撑高窗口，点击唯一详情入口后才显示', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  await expect(ui.locator('#status')).toBeHidden();
  const height = () => ui.locator('body').evaluate(() => innerHeight);
  await expect.poll(height).toBe(200);
  const before = await height();
  await ui.locator('#run-white-bg').click();
  await expect.poll(() => page.evaluate(() => window.resultMessages.length)).toBe(1);
  await page.evaluate(() => window.postToUI({
    type: 'done', token: 1, ok: false, message: '四边不是白底：本次没有生成图层；原图未修改。'.repeat(8)
  }));
  await expect(ui.locator('#quick-status')).toHaveText('失败 1 张');
  await expect(ui.locator('#status')).toBeHidden();
  await page.waitForTimeout(100);
  expect(await height()).toBe(before);
  await ui.locator('#quick-white-bg').hover();
  await expect(ui.locator('#quick-status')).toHaveText('失败 1 张');
  expect(await height()).toBe(before);
  await ui.locator('#quick-details').click();
  await expect(ui.locator('#status')).toBeVisible();
  await expect(ui.locator('#status')).toContainText('四边不是白底');
  await expect(ui.locator('#status')).toBeFocused();
});

test('已展开批次详情中的长短状态替换不改变窗口高度', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  await postBatchOutcome(page, { failedReason: '短原因' });
  await ui.locator('#batch-details > summary').click();
  await ui.locator('body').evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const height = await ui.locator('body').evaluate(() => innerHeight);
  const requests = await page.evaluate(() => window.panelSizes.length);
  for (const message of ['很长的失败原因与恢复建议。'.repeat(50), '短原因']) {
    await page.evaluate(message => window.postToUI({
      type: 'done', token: 7, itemIndex: 1, total: 2, ok: false, message
    }), message);
    await expect(ui.locator('#batch-list')).toContainText(message);
    await page.waitForTimeout(100);
    expect(await ui.locator('body').evaluate(() => innerHeight)).toBe(height);
    expect(await page.evaluate(() => window.panelSizes.length)).toBe(requests);
  }
});

test('八页共用顶部两行选图提示，名称尺寸不重复，小预览保留在提示条内', async ({ page }) => {
  const ui = await openPanel(page, TRUSTED);
  const ids = QUICK_TOOL_IDS;
  for (const id of ids) {
    await ui.locator('#' + id).click();
    await expect(ui.locator('#quick-status')).toHaveText('请在画布中选中图片图层');
    await expect(ui.locator('#quick-status-bar')).toHaveCSS('height', '40px');
    await expect(ui.locator('#quick-status')).toHaveCSS('text-align', 'center');
    await expect(ui.locator('#quick-status')).toHaveCSS('align-items', 'center');
    const centers = await ui.locator('#quick-status').evaluate(node => {
      const outer = node.getBoundingClientRect();
      const inner = node.firstElementChild.getBoundingClientRect();
      return { outer: outer.y + outer.height / 2, inner: inner.y + inner.height / 2 };
    });
    expect(Math.abs(centers.outer - centers.inner)).toBeLessThanOrEqual(1);
    for (const selector of ['#hint', '#split-hint', '#crop-hint']) {
      await expect(ui.locator(selector)).toBeHidden();
    }
  }
  await postSelection(page);
  for (const id of ids) {
    await ui.locator('#' + id).click();
    await expect(ui.locator('#quick-status')).toHaveText('光效底图\n源图 2 × 2 · 图层 472 × 606');
    for (const selector of ['#source-meta', '#split-source', '#crop-source']) {
      await expect(ui.locator(selector)).toBeHidden();
    }
    if (!['quick-crop', 'quick-invert', 'quick-outline'].includes(id)) {
      const preview = ui.locator(id === 'quick-split' ? '#split-preview-wrap' : '#preview-wrap');
      await expect(preview).toBeVisible();
      const box = await preview.boundingBox();
      const status = await ui.locator('#quick-status-bar').boundingBox();
      expect(box.y).toBeGreaterThanOrEqual(status.y);
      expect(box.y + box.height).toBeLessThanOrEqual(status.y + status.height);
    }
  }
  await ui.getByRole('button', { name: '收起设置' }).click();
  await expect(ui.locator('#quick-status-bar')).toHaveCSS('height', '24px');
  await expect(ui.locator('#quick-status')).toHaveText('已选中 1 张图片');
  await expectNoQuickRunMessages(page);
});

test('八个逻辑页在浅深主题下保持紧凑几何并保存真实窗口截图', async ({ page }, testInfo) => {
  const ui = await openPanel(page, TRUSTED);
  await postSelection(page);
  const frame = page.locator('iframe[title="bridge"]');
  const origin = await frame.boundingBox();
  for (const theme of ['light', 'dark']) {
    await setFigmaTheme(ui, theme, theme === 'light' ? {
      bg: '#ffffff', 'bg-secondary': '#f5f5f5', border: '#dedede',
      text: '#222222', 'text-secondary': '#595959'
    } : {
      bg: '#2c2c2c', 'bg-secondary': '#383838', border: '#505050',
      text: '#f5f5f5', 'text-secondary': '#c2c2c2'
    });
    for (const id of QUICK_TOOL_IDS) {
      await ui.locator('#' + id).click();
      await ui.locator('body').evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))));
      // Wait for the asynchronous resize request and the nested host viewport to agree.
      await expect.poll(async () => {
        const requested = await page.evaluate(() => window.panelHeight);
        return ui.locator('body').evaluate((node, value) => innerHeight === value, requested);
      }).toBe(true);
      const metrics = await ui.locator('body').evaluate(() => ({
        width: innerWidth, height: innerHeight,
        client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth
      }));
      expect(metrics.width).toBe(440);
      expect(metrics.height).toBeGreaterThanOrEqual(200);
      expect(metrics.height).toBeLessThanOrEqual(624);
      expect(metrics.scroll).toBeLessThanOrEqual(metrics.client);
      const host = await frame.boundingBox();
      expect(host.x).toBe(origin.x);
      expect(host.y).toBe(origin.y);
      expect(host.width).toBe(metrics.width);
      expect(host.height).toBe(metrics.height);
      await frame.screenshot({ path: testInfo.outputPath(theme + '-' + id + '.png') });
    }
  }
  await expectNoQuickRunMessages(page);
});
