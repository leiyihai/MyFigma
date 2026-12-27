// #106：离线打开单文件 HTML 的真实 WebGL2 渲染验收（无动画 GLB / 真实去动画 GLB / 含动画未播放 / 失败降级 / 零外链）。
const { test, expect } = require('@playwright/test');
const { mkdtemp, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { generateExport } = require('../../dist/generator.cjs');
const { prepareModelSource } = require('../../dist/models.cjs');
const { META } = require('../sample-export.cjs');
const {
  REAL_SETTINGS,
  realModelSource,
  packModel,
  stripAnimations,
  rewriteGlb,
  realGlb,
  buildCubeGlb,
  testPng
} = require('../model-fixtures.cjs');

let tempDir;

test.beforeAll(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), 'selection-html-model-'));
});

async function writeHtml(name, html) {
  const filePath = path.join(tempDir, name);
  await writeFile(filePath, html, 'utf8');
  return pathToFileURL(filePath).href;
}

function makeFrameWithModels(children) {
  return {
    id: '157:7632',
    name: '模型测试屏',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 900,
    h: 600,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.08, g: 0.09, b: 0.12 }, opacity: 1 },
    fills: [{ type: 'SOLID', color: { r: 0.08, g: 0.09, b: 0.12 }, opacity: 1 }],
    children
  };
}

function previewAsset(hash = 'preview-hash') {
  const png = testPng(16);
  return {
    hash,
    mime: 'image/png',
    base64: png.toString('base64'),
    width: 16,
    height: 16,
    sourceWidth: 16,
    sourceHeight: 16
  };
}

/** 采样 canvas 像素：统计非透明像素数与平均 RGB，确认真的画出了 3D 几何而非空白。 */
async function sampleCanvas(page, nodeId) {
  return page.locator(`[data-node-id="${nodeId}"] canvas.model-canvas`).evaluate(canvas => {
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return { w, h, nonTransparent: 0, avgR: 0, avgG: 0, avgB: 0 };
    const probe = document.createElement('canvas');
    probe.width = w;
    probe.height = h;
    const ctx = probe.getContext('2d');
    ctx.drawImage(canvas, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    let nonTransparent = 0;
    let sumR = 0, sumG = 0, sumB = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 16) {
        nonTransparent += 1;
        sumR += data[i];
        sumG += data[i + 1];
        sumB += data[i + 2];
      }
    }
    return {
      w,
      h,
      nonTransparent,
      avgR: nonTransparent ? sumR / nonTransparent : 0,
      avgG: nonTransparent ? sumG / nonTransparent : 0,
      avgB: nonTransparent ? sumB / nonTransparent : 0
    };
  });
}

/** 抓一帧 canvas 的 RGBA 像素数组（降采样到 96×96，方便比较两帧差异）。 */
async function captureCanvasPixels(page, nodeId) {
  return page.locator(`[data-node-id="${nodeId}"] canvas.model-canvas`).evaluate(canvas => {
    const w = 96;
    const h = 96;
    const probe = document.createElement('canvas');
    probe.width = w;
    probe.height = h;
    const ctx = probe.getContext('2d');
    ctx.drawImage(canvas, 0, 0, w, h);
    return Array.from(ctx.getImageData(0, 0, w, h).data);
  });
}

function diffPixelCount(a, b, threshold = 8) {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]);
    if (d > threshold) diff += 1;
  }
  return diff;
}

test('无动画的真实蒙皮 GLB（去动画版）离线 WebGL2 静态渲染：位置/尺寸/可见性正确、像素稳定、不启动 rAF 且零外部请求', async ({ page }) => {
  await page.addInitScript(() => {
    window.__rafCount = 0;
    const orig = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = cb => {
      window.__rafCount += 1;
      return orig(cb);
    };
  });
  const requests = [];
  page.on('request', req => requests.push(req.url()));

  const packed = packModel('beeguardian-static.glb', { 'beeguardian-static.glb': stripAnimations() });
  const prepared = await prepareModelSource(realModelSource({
    chunks: packed.chunks,
    chunkCount: packed.chunks.length,
    settings: { ...REAL_SETTINGS, file: 'beeguardian-static.glb' }
  }));
  expect(prepared.ok).toBe(true);

  const root = makeFrameWithModels([
    {
      id: '188:206',
      name: 'g1108_role_beeguardian_idle',
      kind: 'IMAGE',
      x: 80,
      y: 40,
      w: 360,
      h: 420,
      visible: true,
      fill: null,
      fills: [],
      imageHash: 'preview-hash',
      imageScaleMode: 'FILL',
      model: { file: 'beeguardian-static.glb' },
      children: []
    },
    {
      id: '188:207',
      name: '隐藏模型',
      kind: 'IMAGE',
      x: 500,
      y: 40,
      w: 200,
      h: 200,
      visible: false,
      fill: null,
      fills: [],
      imageHash: 'preview-hash',
      imageScaleMode: 'FILL',
      model: { file: 'beeguardian-static.glb' },
      children: []
    }
  ]);

  const { html } = generateExport({
    root,
    meta: META,
    assets: [previewAsset()],
    models: [prepared.model, { ...prepared.model, nodeId: '188:207', name: '隐藏模型' }]
  });
  const url = await writeHtml('static-beeguardian.html', html);
  await page.goto(url);

  // 零外部请求
  for (const reqUrl of requests) {
    expect(reqUrl.startsWith('file:') || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')).toBe(true);
  }

  const layer = page.locator('[data-node-id="188:206"]');
  await expect(layer).toHaveAttribute('data-model-state', 'static', { timeout: 10000 });
  await expect(layer).toHaveAttribute('data-model-has-animations', '0');

  // 几何位置与尺寸与设计稿一致
  const geom = await layer.evaluate(el => ({
    left: parseFloat(el.style.left),
    top: parseFloat(el.style.top),
    width: parseFloat(el.style.width),
    height: parseFloat(el.style.height)
  }));
  expect(geom).toEqual({ left: 80, top: 40, width: 360, height: 420 });

  // canvas 显示、预览图隐藏、诊断条隐藏
  await expect(layer.locator('canvas.model-canvas')).toBeVisible();
  await expect(layer.locator('.fill-image')).toBeHidden();
  await expect(layer.locator('.model-diagnostic')).toBeHidden();

  // 真实 3D 像素存在且随时间保持静止、不启动 rAF
  const pixels = await sampleCanvas(page, '188:206');
  expect(pixels.nonTransparent).toBeGreaterThan(2000);
  const frameA = await captureCanvasPixels(page, '188:206');
  await page.waitForTimeout(300);
  const frameB = await captureCanvasPixels(page, '188:206');
  expect(diffPixelCount(frameA, frameB, 2)).toBe(0);
  expect(await page.evaluate(() => window.__rafCount)).toBe(0);

  // 隐藏模型层保持不可见
  await expect(page.locator('[data-node-id="188:207"]')).toBeHidden();
});

test('视角（ry）与灯光强弱会真实影响 3D 渲染像素（贴图立方体无动画 GLB）', async ({ page }) => {
  const cubeGlb = buildCubeGlb({ animate: false, withTexture: true });
  const packed = packModel('cube.glb', { 'cube.glb': cubeGlb });

  const frontSettings = {
    ...REAL_SETTINGS,
    file: 'cube.glb',
    rx: 0,
    ry: 0,
    rz: 0,
    fov: 35,
    scale: 100,
    fit: true,
    fitScale: 100,
    ambient: 25,
    env: 0,
    lights: [{ type: 'sun', on: true, color: '#ffffff', intensity: 140, size: 25, azimuth: 0, elevation: 15, position: [0, 1, 1] }]
  };
  const sideSettings = { ...frontSettings, ry: 90 };
  const dimLightSettings = {
    ...frontSettings,
    ambient: 5,
    lights: [{ type: 'sun', on: true, color: '#ffffff', intensity: 25, size: 25, azimuth: 0, elevation: 15, position: [0, 1, 1] }]
  };

  const m1 = await prepareModelSource({ nodeId: 'm1', name: '正面红面', settings: frontSettings, chunks: packed.chunks, chunkCount: packed.chunks.length });
  const m2 = await prepareModelSource({ nodeId: 'm2', name: '旋转90度绿面', settings: sideSettings, chunks: packed.chunks, chunkCount: packed.chunks.length });
  const m3 = await prepareModelSource({ nodeId: 'm3', name: '弱光正面', settings: dimLightSettings, chunks: packed.chunks, chunkCount: packed.chunks.length });
  expect(m1.ok && m2.ok && m3.ok).toBe(true);

  const root = makeFrameWithModels([
    { id: 'm1', name: '正面红面', kind: 'IMAGE', x: 20, y: 80, w: 260, h: 260, visible: true, fill: null, fills: [], imageHash: 'preview-hash', imageScaleMode: 'FILL', model: { file: 'cube.glb' }, children: [] },
    { id: 'm2', name: '旋转90度绿面', kind: 'IMAGE', x: 310, y: 80, w: 260, h: 260, visible: true, fill: null, fills: [], imageHash: 'preview-hash', imageScaleMode: 'FILL', model: { file: 'cube.glb' }, children: [] },
    { id: 'm3', name: '弱光正面', kind: 'IMAGE', x: 600, y: 80, w: 260, h: 260, visible: true, fill: null, fills: [], imageHash: 'preview-hash', imageScaleMode: 'FILL', model: { file: 'cube.glb' }, children: [] }
  ]);

  const { html } = generateExport({ root, meta: META, assets: [previewAsset()], models: [m1.model, m2.model, m3.model] });
  await page.goto(await writeHtml('cube-camera-light.html', html));

  await expect(page.locator('[data-node-id="m1"]')).toHaveAttribute('data-model-state', 'static', { timeout: 10000 });
  await expect(page.locator('[data-node-id="m2"]')).toHaveAttribute('data-model-state', 'static', { timeout: 10000 });
  await expect(page.locator('[data-node-id="m3"]')).toHaveAttribute('data-model-state', 'static', { timeout: 10000 });

  const s1 = await sampleCanvas(page, 'm1');
  const s2 = await sampleCanvas(page, 'm2');
  const s3 = await sampleCanvas(page, 'm3');
  expect(s1.nonTransparent).toBeGreaterThan(2000);
  expect(s2.nonTransparent).toBeGreaterThan(2000);
  expect(s3.nonTransparent).toBeGreaterThan(2000);

  // 正面是红色贴图像限（avgR 远高于 avgG），旋转 90° 后看到绿色贴图像限（avgG 远高于 avgR）
  expect(s1.avgR).toBeGreaterThan(s1.avgG + 60);
  expect(s2.avgG).toBeGreaterThan(s2.avgR + 60);
  // 同一正面弱光后显著变暗
  expect(s1.avgR).toBeGreaterThan(s3.avgR + 40);
});

test('含内置动画的真实蜂卫 GLB：自动播放 idle 动画、姿势随时间变化、外观有效且零外部请求', async ({ page }) => {
  const requests = [];
  page.on('request', req => requests.push(req.url()));

  const prepared = await prepareModelSource(realModelSource());
  expect(prepared.ok).toBe(true);
  const root = makeFrameWithModels([
    { id: '188:206', name: 'g1108_role_beeguardian_idle', kind: 'IMAGE', x: 60, y: 40, w: 360, h: 420, visible: true, fill: null, fills: [], imageHash: 'preview-hash', imageScaleMode: 'FILL', model: { file: 'g1108_role_beeguardian_idle.glb' }, children: [] }
  ]);
  const { html } = generateExport({ root, meta: META, assets: [previewAsset()], models: [prepared.model] });
  await page.goto(await writeHtml('animated-beeguardian.html', html));

  for (const reqUrl of requests) {
    expect(reqUrl.startsWith('file:') || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')).toBe(true);
  }

  const layer = page.locator('[data-node-id="188:206"]');
  await expect(layer).toHaveAttribute('data-model-state', 'playing', { timeout: 10000 });
  await expect(layer).toHaveAttribute('data-model-has-animations', '1');
  await expect(layer).toHaveAttribute('data-model-animation', 'g1108_role_beeguardian_idle');
  await expect(layer.locator('canvas.model-canvas')).toBeVisible();
  await expect(layer.locator('.fill-image')).toBeHidden();
  await expect(layer.locator('.model-diagnostic')).toBeHidden();

  const pixels = await sampleCanvas(page, '188:206');
  expect(pixels.nonTransparent).toBeGreaterThan(2000);
  expect(pixels.avgR + pixels.avgG + pixels.avgB).toBeGreaterThan(60);

  const frameA = await captureCanvasPixels(page, '188:206');
  await page.waitForTimeout(550);
  const frameB = await captureCanvasPixels(page, '188:206');
  expect(diffPixelCount(frameA, frameB, 8)).toBeGreaterThan(20);

  const meta = await page.locator('#export-metadata').evaluate(el => JSON.parse(el.textContent));
  expect(meta.complete).toBe(true);
  expect(meta.modelLayers[0].state).toBe('playing');
  expect(meta.modelLayers[0].animation.name).toBe('g1108_role_beeguardian_idle');
});

test('多片段与全通道（CUBICSPLINE translation / LINEAR rotation / STEP scale）：确定性选待机片段并随时间播放', async ({ page }) => {
  const multiGlb = buildCubeGlb({ multiClip: true, withTexture: true });
  const packed = packModel('multi.glb', { 'multi.glb': multiGlb });
  const prepared = await prepareModelSource({
    nodeId: 'multi-1',
    name: '多片段模型',
    settings: { ...REAL_SETTINGS, file: 'multi.glb', animation: -1, animTime: 0, animSpeed: 1, fov: 40, scale: 100, fitScale: 100 },
    chunks: packed.chunks,
    chunkCount: packed.chunks.length
  });
  expect(prepared.ok).toBe(true);

  const root = makeFrameWithModels([
    { id: 'multi-1', name: '多片段模型', kind: 'IMAGE', x: 60, y: 60, w: 300, h: 300, visible: true, fill: null, fills: [], imageHash: 'preview-hash', imageScaleMode: 'FILL', model: { file: 'multi.glb' }, children: [] }
  ]);
  const { html } = generateExport({ root, meta: META, assets: [previewAsset()], models: [prepared.model] });
  await page.goto(await writeHtml('multi-clip.html', html));

  const layer = page.locator('[data-node-id="multi-1"]');
  await expect(layer).toHaveAttribute('data-model-state', 'playing', { timeout: 10000 });
  await expect(layer).toHaveAttribute('data-model-animation', 'hero_idle');

  const frameA = await captureCanvasPixels(page, 'multi-1');
  await page.waitForTimeout(400);
  const frameB = await captureCanvasPixels(page, 'multi-1');
  expect(diffPixelCount(frameA, frameB, 8)).toBeGreaterThan(30);
});

test('默认隐藏的动画 GLB 层（自身隐藏与祖先隐藏）不提前显示', async ({ page }) => {
  const prepared = await prepareModelSource(realModelSource());
  expect(prepared.ok).toBe(true);

  const root = makeFrameWithModels([
    {
      id: '188:206',
      name: '自身隐藏动画模型',
      kind: 'IMAGE',
      x: 40,
      y: 40,
      w: 300,
      h: 300,
      visible: false,
      fill: null,
      fills: [],
      imageHash: 'preview-hash',
      imageScaleMode: 'FILL',
      model: { file: 'g1108_role_beeguardian_idle.glb' },
      children: []
    },
    {
      id: 'hidden-group',
      name: '隐藏父容器',
      kind: 'FRAME',
      x: 380,
      y: 40,
      w: 320,
      h: 320,
      visible: false,
      fill: null,
      fills: [],
      children: [
        {
          id: '188:208',
          name: '祖先隐藏动画模型',
          kind: 'IMAGE',
          x: 10,
          y: 10,
          w: 300,
          h: 300,
          visible: true,
          fill: null,
          fills: [],
          imageHash: 'preview-hash',
          imageScaleMode: 'FILL',
          model: { file: 'g1108_role_beeguardian_idle.glb' },
          children: []
        }
      ]
    }
  ]);

  const { html } = generateExport({
    root,
    meta: META,
    assets: [previewAsset()],
    models: [prepared.model, { ...prepared.model, nodeId: '188:208', name: '祖先隐藏动画模型' }]
  });
  await page.goto(await writeHtml('hidden-animated.html', html));

  await expect(page.locator('[data-node-id="188:206"]')).toHaveAttribute('data-model-state', 'playing', { timeout: 10000 });
  await expect(page.locator('[data-node-id="188:208"]')).toHaveAttribute('data-model-state', 'playing', { timeout: 10000 });
  await expect(page.locator('[data-node-id="188:206"]')).toBeHidden();
  await expect(page.locator('[data-node-id="188:208"]')).toBeHidden();
});

test('运行期动画解析/通道不支持失败：显式报 error 与诊断、不伪装成 static、不影响兄弟层', async ({ page }) => {
  const prepared = await prepareModelSource(realModelSource());
  expect(prepared.ok).toBe(true);

  // 模拟载荷里的 GLB 包含不支持的动画目标通道（weights），检验运行期兜底不伪装成 static
  const brokenGlb = rewriteGlb(realGlb(), json => {
    json.animations[0].channels[0].target.path = 'weights';
  });
  const tamperedModel = { ...prepared.model, glbBase64: brokenGlb.toString('base64') };

  const root = makeFrameWithModels([
    { id: '188:206', name: '坏动画模型', kind: 'IMAGE', x: 40, y: 40, w: 300, h: 300, visible: true, fill: null, fills: [], imageHash: 'preview-hash', imageScaleMode: 'FILL', model: { file: 'g1108_role_beeguardian_idle.glb' }, children: [] },
    { id: 'sibling', name: '普通兄弟层', kind: 'VECTOR', x: 400, y: 40, w: 120, h: 80, visible: true, fill: { type: 'SOLID', color: { r: 0.2, g: 0.7, b: 0.3 }, opacity: 1 }, fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.7, b: 0.3 }, opacity: 1 }], children: [] }
  ]);
  const { html } = generateExport({ root, meta: META, assets: [previewAsset()], models: [tamperedModel] });
  await page.goto(await writeHtml('broken-anim-runtime.html', html));

  const layer = page.locator('[data-node-id="188:206"]');
  await expect(layer).toHaveAttribute('data-model-state', 'error', { timeout: 10000 });
  await expect(layer.locator('canvas.model-canvas')).toBeHidden();
  await expect(layer.locator('.fill-image')).toBeVisible();
  await expect(layer.locator('.model-diagnostic')).toBeVisible();
  await expect(layer.locator('.model-diagnostic')).toContainText('weights');
  await expect(page.locator('[data-node-id="sibling"]')).toBeVisible();

  const meta = await page.locator('#export-metadata').evaluate(el => JSON.parse(el.textContent));
  expect(meta.complete).toBe(false);
  expect(meta.modelLayers[0].state).toBe('error');
  expect(meta.runtimeIssues.length).toBeGreaterThan(0);
});

test('运行期 WebGL2 不可用或 GLB 失败：隐藏 canvas、保留预览图并显示可见诊断、回写 complete=false', async ({ page }) => {
  // 模拟浏览器没有 WebGL2 上下文
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      if (type === 'webgl2') return null;
      return orig.call(this, type, ...rest);
    };
  });

  const packed = packModel('cube.glb', { 'cube.glb': buildCubeGlb() });
  const prepared = await prepareModelSource({
    nodeId: 'm-err',
    name: '降级模型',
    settings: { ...REAL_SETTINGS, file: 'cube.glb' },
    chunks: packed.chunks,
    chunkCount: packed.chunks.length
  });
  expect(prepared.ok).toBe(true);

  const root = makeFrameWithModels([
    { id: 'm-err', name: '降级模型', kind: 'IMAGE', x: 40, y: 40, w: 300, h: 300, visible: true, fill: null, fills: [], imageHash: 'preview-hash', imageScaleMode: 'FILL', model: { file: 'cube.glb' }, children: [] },
    { id: 'sibling', name: '普通兄弟层', kind: 'VECTOR', x: 400, y: 40, w: 120, h: 80, visible: true, fill: { type: 'SOLID', color: { r: 0.2, g: 0.7, b: 0.3 }, opacity: 1 }, fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.7, b: 0.3 }, opacity: 1 }], children: [] }
  ]);
  const { html } = generateExport({ root, meta: META, assets: [previewAsset()], models: [prepared.model] });
  await page.goto(await writeHtml('runtime-fallback.html', html));

  const layer = page.locator('[data-node-id="m-err"]');
  await expect(layer).toHaveAttribute('data-model-state', 'error', { timeout: 10000 });
  await expect(layer.locator('canvas.model-canvas')).toBeHidden();
  await expect(layer.locator('.fill-image')).toBeVisible();
  await expect(layer.locator('.model-diagnostic')).toBeVisible();
  await expect(layer.locator('.model-diagnostic')).toContainText('WebGL2');

  // 兄弟图层不受影响
  await expect(page.locator('[data-node-id="sibling"]')).toBeVisible();

  // 元数据回写 complete=false，不冒充成功
  const meta = await page.locator('#export-metadata').evaluate(el => JSON.parse(el.textContent));
  expect(meta.complete).toBe(false);
  expect(meta.modelLayers[0].state).toBe('error');
  expect(meta.runtimeIssues.length).toBeGreaterThan(0);
});

test('插件面板 UI 端到端：收到 model 分块后解包校验并产出单文件 HTML；失败模型在状态栏计为 3D 模型异常', async ({ page }) => {
  const { builtPath } = require('../built-plugin.cjs');
  const uiUrl = pathToFileURL(builtPath('ui')).href;
  await page.goto(uiUrl);

  const packed = packModel('cube.glb', { 'cube.glb': buildCubeGlb() });
  const root = makeFrameWithModels([
    { id: 'ok-1', name: '有效立方体', kind: 'IMAGE', x: 0, y: 0, w: 200, h: 200, visible: true, fill: null, fills: [], model: { file: 'cube.glb' }, children: [] },
    { id: 'bad-1', name: '缺块模型', kind: 'IMAGE', x: 220, y: 0, w: 200, h: 200, visible: true, fill: null, fills: [], model: { file: 'bad.glb' }, children: [] }
  ]);

  await page.evaluate(({ root, meta, chunks, settings }) => {
    window.postMessage({ pluginMessage: { type: 'selection', state: 'ready', frame: { id: root.id, name: root.name, width: root.w, height: root.h } } }, '*');
    window.postMessage({ pluginMessage: { type: 'snapshot', root, meta } }, '*');
    window.postMessage({
      pluginMessage: {
        type: 'model',
        model: { nodeId: 'ok-1', name: '有效立方体', settings, chunks, chunkCount: chunks.length }
      }
    }, '*');
    window.postMessage({
      pluginMessage: {
        type: 'model-failures',
        failures: [{ nodeId: 'bad-1', name: '缺块模型', category: 'missing', reason: '分块缺失' }]
      }
    }, '*');
    window.postMessage({ pluginMessage: { type: 'assets-done', missing: [] } }, '*');
  }, { root, meta: META, chunks: packed.chunks, settings: { ...REAL_SETTINGS, file: 'cube.glb' } });

  await expect(page.locator('#result')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#report-completeness')).toContainText('有缺项导出');
  await expect(page.locator('#status')).toContainText('1 个 3D 模型异常');

  const href = await page.locator('#download').getAttribute('href');
  expect(href).toMatch(/^blob:/);
  const downloadedHtml = await page.evaluate(async url => (await fetch(url)).text(), href);
  expect(downloadedHtml).toContain('id="model-payload"');
  expect(downloadedHtml).toContain('data-node-id="ok-1"');
  expect(downloadedHtml).toContain('data-node-id="bad-1"');
  expect(downloadedHtml).toContain('分块缺失');
});

test('createInteractiveScreen 克隆含 3D 模型的屏后，原屏与交互屏双侧 3D 均独立挂载渲染', async ({ page }) => {
  const packed = packModel('cube.glb', { 'cube.glb': buildCubeGlb() });
  const prepared = await prepareModelSource({
    nodeId: 'm-clone-1',
    name: '英雄模型',
    settings: { ...REAL_SETTINGS, file: 'cube.glb' },
    chunks: packed.chunks,
    chunkCount: packed.chunks.length
  });
  expect(prepared.ok).toBe(true);
  const root = makeFrameWithModels([
    {
      id: 'm-clone-1',
      name: '英雄模型',
      kind: 'IMAGE',
      x: 40,
      y: 40,
      w: 220,
      h: 220,
      visible: true,
      fill: null,
      fills: [],
      model: { file: 'cube.glb' },
      children: []
    }
  ]);
  const { html } = generateExport({ root, meta: META, models: [prepared.model] });
  const dir = await mkdtemp(path.join(tmpdir(), 'selection-html-model-clone-'));
  const file = path.join(dir, 'model-clone.html');
  await writeFile(file, html, 'utf8');
  await page.goto(pathToFileURL(file).href);
  await expect(page.locator('[data-node-id="m-clone-1"]').first()).toHaveAttribute('data-model-state', 'static', { timeout: 10000 });

  await page.evaluate(() => {
    window.__EXPORT_VFX__.createInteractiveScreen({ baseScreenIndex: 1, name: '交互体验' });
  });
  await expect(page.locator('.screen[data-screen-kind="interactive"] [data-node-id="m-clone-1"]')).toHaveAttribute('data-model-state', 'static', { timeout: 10000 });
  await expect(page.locator('.screen:not([data-screen-kind="interactive"]) [data-node-id="m-clone-1"]')).toHaveAttribute('data-model-state', 'static');
});
