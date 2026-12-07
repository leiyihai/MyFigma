const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// 构建把大图编辑用的视口换算原样输出为 ESM，Node 测试与插件 UI 共用同一份源码；
// 断言只针对「适应窗口／缩放／平移／命中映射」的公开结果，不碰 DOM 或会话状态。
const VIEWPORT_MODULE = path.resolve(__dirname, '..', 'dist', 'viewport.mjs');

async function viewportModule() {
  return import(pathToFileURL(VIEWPORT_MODULE).href);
}

function imagePointUnderAnchor(viewport, anchor) {
  return {
    x: (anchor.x - viewport.offsetX) / viewport.scale,
    y: (anchor.y - viewport.offsetY) / viewport.scale
  };
}

test('适应窗口：缩放取可用区域里更紧的一边，并受最大放大倍数限制', async () => {
  const { fitEditorScale, EDITOR_MAX_FIT_SCALE } = await viewportModule();
  // 400 / 100 = 4，300 / 50 = 6 → 取 4。
  assert.equal(fitEditorScale({ width: 100, height: 50 }, { width: 400, height: 300 }), 4);
  // 400 / 100 = 4，100 / 50 = 2 → 取 2。
  assert.equal(fitEditorScale({ width: 100, height: 50 }, { width: 400, height: 100 }), 2);
  // 小图标按可用区域能放到 20 倍，但面板最多放大到 8 倍，留出棋盘格边界。
  assert.equal(EDITOR_MAX_FIT_SCALE, 8);
  assert.equal(fitEditorScale({ width: 33, height: 33 }, { width: 334, height: 512 }), 8);
  // 大图按比例缩小：400 / 2000 = 0.2，300 / 1000 = 0.3 → 取 0.2。
  assert.equal(fitEditorScale({ width: 2000, height: 1000 }, { width: 400, height: 300 }), 0.2);
  // 没有可用区域时退回 1，不让 scale 变成 0 或 Infinity。
  assert.equal(fitEditorScale({ width: 100, height: 100 }, { width: 0, height: 0 }), 1);
});

test('适应窗口：初始视口居中，偏移取整到整数像素', async () => {
  const { fitEditorViewport } = await viewportModule();
  // 100 × 50 放到 400 × 300：显示 400 × 200，水平刚好铺满，垂直居中 (300 - 200) / 2 = 50。
  assert.deepEqual(
    fitEditorViewport({ width: 100, height: 50 }, { width: 400, height: 300 }),
    { scale: 4, offsetX: 0, offsetY: 50 }
  );
  // 17 × 17 放到 344 × 560：fit 到 8 倍 → 显示 136 × 136；
  // (344 - 136) / 2 = 104，(560 - 136) / 2 = 212。
  assert.deepEqual(
    fitEditorViewport({ width: 17, height: 17 }, { width: 344, height: 560 }),
    { scale: 8, offsetX: 104, offsetY: 212 }
  );
});

test('平移：视图边缘始终留出 32px 可抓，不会把图片整块拖出视野', async () => {
  const { clampEditorViewport, EDITOR_PAN_KEEP } = await viewportModule();
  assert.equal(EDITOR_PAN_KEEP, 32);
  const image = { width: 100, height: 50 };
  const stage = { width: 400, height: 300 };
  // 4 倍：显示 400 × 200。左／上最多拖到 32 - 显示尺寸，右／下最多拖到可用区域 - 32。
  assert.deepEqual(
    clampEditorViewport({ scale: 4, offsetX: 999, offsetY: 999 }, image, stage),
    { scale: 4, offsetX: 368, offsetY: 268 }
  );
  assert.deepEqual(
    clampEditorViewport({ scale: 4, offsetX: -999, offsetY: -999 }, image, stage),
    { scale: 4, offsetX: -368, offsetY: -168 }
  );
  // 范围内的偏移原样保留，不平移也会被夹取。
  assert.deepEqual(
    clampEditorViewport({ scale: 4, offsetX: 12.5, offsetY: -3 }, image, stage),
    { scale: 4, offsetX: 12.5, offsetY: -3 }
  );
  // 纯函数：不改传入对象。
  const viewport = { scale: 4, offsetX: 999, offsetY: 0 };
  clampEditorViewport(viewport, image, stage);
  assert.deepEqual(viewport, { scale: 4, offsetX: 999, offsetY: 0 });
});

test('缩放：以指针位置为锚点，锚点下的原图像素在缩放前后不变', async () => {
  const { zoomEditorViewport } = await viewportModule();
  const image = { width: 100, height: 50 };
  const stage = { width: 400, height: 300 };
  const anchor = { x: 200, y: 150 };
  const before = { scale: 4, offsetX: 0, offsetY: 50 };
  assert.deepEqual(imagePointUnderAnchor(before, anchor), { x: 50, y: 25 });

  const zoomedIn = zoomEditorViewport(before, image, stage, 2, anchor);
  // 200 - (200 - 0) × 2 = -200；150 - (150 - 50) × 2 = -50。
  assert.deepEqual(zoomedIn, { scale: 8, offsetX: -200, offsetY: -50 });
  assert.deepEqual(imagePointUnderAnchor(zoomedIn, anchor), { x: 50, y: 25 });

  const zoomedOut = zoomEditorViewport(zoomedIn, image, stage, 0.5, anchor);
  assert.deepEqual(imagePointUnderAnchor(zoomedOut, anchor), { x: 50, y: 25 });
  assert.equal(zoomedOut.scale, 4);
});

test('缩放：显示尺寸取整时锚点仍停在同一个原图像素上', async () => {
  const { zoomEditorViewport, fitEditorViewport } = await viewportModule();
  // 33 × 33 放进 334 × 512：适应窗口 8 倍、显示 264 像素，再放大 1.1 倍得 290.4 → 上屏 290。
  const image = { width: 33, height: 33 };
  const stage = { width: 334, height: 512 };
  const fit = fitEditorViewport(image, stage);
  const anchor = { x: 100, y: 100 };
  const zoomed = zoomEditorViewport(fit, image, stage, 1.1, anchor);

  const before = { width: Math.round(image.width * fit.scale), height: Math.round(image.height * fit.scale) };
  const after = { width: Math.round(image.width * zoomed.scale), height: Math.round(image.height * zoomed.scale) };
  // 锚点下的显示位置（占画布的比例）缩放前后一致；直接用倍数之比会差到半个像素。
  const fraction = (viewport, size) => (anchor.x - viewport.offsetX) / size.width;
  assert.ok(Math.abs(fraction(zoomed, after) - fraction(fit, before)) < 1e-9);
  const yFraction = (viewport, size) => (anchor.y - viewport.offsetY) / size.height;
  assert.ok(Math.abs(yFraction(zoomed, after) - yFraction(fit, before)) < 1e-9);
});

test('缩放：不超过 32 倍，也不缩到比适应窗口更小', async () => {
  const { zoomEditorViewport, fitEditorViewport, EDITOR_MAX_ZOOM } = await viewportModule();
  const image = { width: 100, height: 50 };
  const stage = { width: 400, height: 300 };
  const fit = fitEditorViewport(image, stage);
  assert.equal(EDITOR_MAX_ZOOM, 32);
  assert.equal(zoomEditorViewport(fit, image, stage, 100, { x: 0, y: 0 }).scale, 32);
  assert.equal(zoomEditorViewport(fit, image, stage, 0.0001, { x: 0, y: 0 }).scale, 4);
  // 放大后再滚轮缩回：仍停在适应窗口的倍数上，不会比它更小。
  const zoomed = zoomEditorViewport(fit, image, stage, 3, { x: 120, y: 80 });
  assert.equal(zoomed.scale, 12);
  assert.equal(zoomEditorViewport(zoomed, image, stage, 0.01, { x: 120, y: 80 }).scale, 4);
});

test('命中映射：按画布实际显示区域换算成完整抠图原图的整数像素', async () => {
  const { editorPixelAt } = await viewportModule();
  const image = { width: 100, height: 50 };
  const rect = { left: 0, top: 0, width: 400, height: 200 };
  // 每个原图像素占 4 × 4 CSS 像素：落在该格内都命中同一像素。
  assert.deepEqual(editorPixelAt({ x: 0, y: 0 }, rect, image), { x: 0, y: 0 });
  assert.deepEqual(editorPixelAt({ x: 3.99, y: 3.99 }, rect, image), { x: 0, y: 0 });
  assert.deepEqual(editorPixelAt({ x: 4, y: 4 }, rect, image), { x: 1, y: 1 });
  assert.deepEqual(editorPixelAt({ x: 399.99, y: 199.99 }, rect, image), { x: 99, y: 49 });
  // 画布之外的点不映射，避免点到棋盘格空白处改图。
  assert.equal(editorPixelAt({ x: -0.1, y: 10 }, rect, image), null);
  assert.equal(editorPixelAt({ x: 400, y: 10 }, rect, image), null);
  assert.equal(editorPixelAt({ x: 10, y: 200 }, rect, image), null);
  // 还没画出来的画布（宽或高为 0）没有可命中的像素。
  assert.equal(editorPixelAt({ x: 10, y: 10 }, { left: 0, top: 0, width: 0, height: 0 }, image), null);
});

test('命中映射：缩放平移后的画布区域仍对应原图坐标', async () => {
  const { editorPixelAt } = await viewportModule();
  const image = { width: 100, height: 50 };
  // 16 倍并平移：画布 1600 × 800，左上角落在视口外的 (-200, -50)。
  const rect = { left: -200, top: -50, width: 1600, height: 800 };
  assert.deepEqual(editorPixelAt({ x: 200, y: 150 }, rect, image), { x: 25, y: 12 });
  assert.deepEqual(editorPixelAt({ x: 216, y: 166 }, rect, image), { x: 26, y: 13 });
  // 同一屏幕点在不同视图下命中不同像素：这正是「缩放平移后仍按原图坐标点选」的判据。
  const fitRect = { left: 0, top: 0, width: 400, height: 200 };
  assert.deepEqual(editorPixelAt({ x: 216, y: 116 }, fitRect, image), { x: 54, y: 29 });
});

test('拖动判定：位移达到 4px 才算平移，小于阈值的抖动仍算点选', async () => {
  const { editorDragMoved, EDITOR_DRAG_THRESHOLD } = await viewportModule();
  assert.equal(EDITOR_DRAG_THRESHOLD, 4);
  assert.equal(editorDragMoved({ x: 10, y: 10 }, { x: 10, y: 10 }), false);
  assert.equal(editorDragMoved({ x: 10, y: 10 }, { x: 13, y: 12 }), false);
  assert.equal(editorDragMoved({ x: 10, y: 10 }, { x: 14, y: 10 }), true);
  assert.equal(editorDragMoved({ x: 10, y: 10 }, { x: 10, y: 6 }), true);
  assert.equal(editorDragMoved({ x: 10, y: 10 }, { x: 10, y: 13.9 }), false);
});
