// 离线 PixiJS v8 + 精选 pixi-filters v6 特效运行时、素材/几何桥、双层挂载位与面板开关端到端回归（ADR-0004）。
const { test, expect } = require('@playwright/test');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { generateExport } = require('../../dist/generator.cjs');
const { META } = require('../sample-export.cjs');
const { makePng } = require('../png.cjs');
const { openPanel, postToUI } = require('./panel.cjs');

const EXPECTED_FILTERS = [
  'AdvancedBloomFilter',
  'GlowFilter',
  'KawaseBlurFilter',
  'RGBSplitFilter',
  'ShockwaveFilter',
  'DropShadowFilter'
];

function solid(r, g, b, opacity = 1) {
  return { type: 'SOLID', color: { r, g, b }, opacity };
}

test('离线单文件导出稿：零外部请求、PixiJS v8 + 6 精选滤镜与自定义 Shader 可真实渲染、素材桥与比例切换同步', async ({ page }) => {
  const pngBytes = makePng(32, 32, (x, y) => [x * 8, y * 8, 220, 255]);
  const root = {
    id: '1:0',
    name: '主界面',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    visible: true,
    fill: solid(0.08, 0.09, 0.12),
    children: [
      {
        id: '1:2',
        name: '卡牌图标',
        kind: 'IMAGE',
        x: 120,
        y: 90,
        w: 160,
        h: 160,
        visible: true,
        fill: null,
        imageHash: 'card-hash',
        imageScaleMode: 'FILL',
        children: []
      }
    ]
  };
  const { html, report } = generateExport({
    root,
    meta: META,
    embedVfxRuntime: true,
    assets: [{
      hash: 'card-hash',
      mime: 'image/png',
      base64: Buffer.from(pngBytes).toString('base64'),
      width: 32,
      height: 32,
      sourceWidth: 32,
      sourceHeight: 32
    }]
  });
  expect(report.vfxRuntime).toBe('pixi-v8');

  const dir = await mkdtemp(path.join(tmpdir(), 'selection-html-vfx-'));
  const file = path.join(dir, 'vfx-export.html');
  await writeFile(file, html, 'utf8');

  const externalRequests = [];
  const pageErrors = [];
  page.on('request', req => {
    if (/^https?:/i.test(req.url())) externalRequests.push(req.url());
  });
  page.on('pageerror', err => pageErrors.push(String(err)));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(pathToFileURL(file).href);

  // 1. 零外链，且静态空态下双层特效挂载位默认隐藏且不挡点击。
  expect(externalRequests).toEqual([]);
  expect(pageErrors).toEqual([]);

  const initialCheck = await page.evaluate(async () => {
    const vfx = window.__EXPORT_VFX__;
    const active = vfx.getActiveScreen();
    const bgStyle = getComputedStyle(active.bgMount);
    const fgStyle = getComputedStyle(active.fgMount);
    const rect = vfx.getLayerRect('1:2');
    const assetUrl = vfx.getAssetUrl('1:2');
    const img = await vfx.loadImage('1:2');
    return {
      runtime: vfx.runtime,
      filters: vfx.filters,
      defaultResolution: window.PIXI.Filter.defaultOptions.resolution,
      hasAllFilterClasses: [
        'AdvancedBloomFilter',
        'GlowFilter',
        'KawaseBlurFilter',
        'RGBSplitFilter',
        'ShockwaveFilter',
        'DropShadowFilter'
      ].every(name => typeof window.PIXI.filters[name] === 'function' && typeof window.PIXI[name] === 'function'),
      bgDisplay: bgStyle.display,
      fgDisplay: fgStyle.display,
      bgPointerEvents: bgStyle.pointerEvents,
      fgPointerEvents: fgStyle.pointerEvents,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height), assetVar: rect.assetVar },
      assetUrlPrefix: assetUrl ? assetUrl.slice(0, 22) : null,
      imgSize: { w: img.naturalWidth, h: img.naturalHeight }
    };
  });

  expect(initialCheck.runtime).toBe('pixi-v8');
  expect(initialCheck.filters).toEqual(EXPECTED_FILTERS);
  expect(initialCheck.defaultResolution).toBe('inherit');
  expect(initialCheck.hasAllFilterClasses).toBe(true);
  expect(initialCheck.bgDisplay).toBe('none');
  expect(initialCheck.fgDisplay).toBe('none');
  expect(initialCheck.bgPointerEvents).toBe('none');
  expect(initialCheck.fgPointerEvents).toBe('none');
  expect(initialCheck.rect).toEqual({ x: 120, y: 90, width: 160, height: 160, assetVar: '--asset-01' });
  expect(initialCheck.assetUrlPrefix).toBe('data:image/png;base64,');
  expect(initialCheck.imgSize).toEqual({ w: 32, h: 32 });

  // 2. 在 fgMount 中真实初始化 PixiJS v8 Application，挂载精选滤镜与自定义 GLSL ES 3.0 扫光 Shader 并渲染。
  const renderResult = await page.evaluate(async () => {
    const PIXI = window.PIXI;
    const vfx = window.__EXPORT_VFX__;
    const active = vfx.getActiveScreen();
    const app = new PIXI.Application();
    await app.init({
      width: active.width,
      height: active.height,
      backgroundAlpha: 0,
      preference: 'webgl',
      antialias: true,
      autoStart: false
    });
    active.fgMount.appendChild(app.canvas);

    const img = await vfx.loadImage('1:2');
    const sprite = new PIXI.Sprite(PIXI.Texture.from(img));
    const rect = vfx.getLayerRect('1:2');
    sprite.position.set(rect.x, rect.y);
    sprite.width = rect.width;
    sprite.height = rect.height;

    const sweepShader = PIXI.Filter.from({
      gl: {
        vertex: PIXI.defaultFilterVert,
        fragment: `
          in vec2 vTextureCoord;
          out vec4 finalColor;
          uniform sampler2D uTexture;
          uniform highp vec4 uInputSize;
          uniform highp vec4 uOutputFrame;
          uniform float uProgress;
          void main() {
            vec4 base = texture(uTexture, vTextureCoord);
            vec2 uv = vTextureCoord * uInputSize.xy / uOutputFrame.zw;
            float band = smoothstep(0.18, 0.0, abs((uv.x * 0.8 + uv.y * 0.35) - uProgress));
            vec3 sheen = vec3(0.85, 0.96, 1.0) * band * 0.55 * base.a;
            finalColor = vec4(min(base.rgb + sheen, vec3(base.a)), base.a);
          }
        `
      },
      resources: {
        sweepUniforms: { uProgress: { value: 0.5, type: 'f32' } }
      }
    });

    const glow = new PIXI.filters.GlowFilter({ distance: 8, outerStrength: 1.2, color: 0x80caff });
    const rgb = new PIXI.filters.RGBSplitFilter({ red: { x: 2, y: 0 }, green: { x: 0, y: 0 }, blue: { x: -2, y: 0 } });
    sprite.filters = [glow, rgb, sweepShader];
    app.stage.filterArea = app.screen;
    app.stage.addChild(sprite);
    app.render();

    window.__vfxChanges = [];
    vfx.onStageChange(detail => {
      app.renderer.resize(detail.width, detail.height);
      app.stage.filterArea = app.screen;
      app.render();
      window.__vfxChanges.push({ width: Math.round(detail.width), height: Math.round(detail.height) });
    });

    return {
      fgDisplayAfterMount: getComputedStyle(active.fgMount).display,
      canvasW: app.renderer.width,
      canvasH: app.renderer.height
    };
  });

  expect(renderResult.fgDisplayAfterMount).toBe('block');
  expect(renderResult.canvasW).toBe(800);
  expect(renderResult.canvasH).toBe(600);

  // 3. 点击 16:9 比例按钮，确认 onStageChange 收到新画布尺寸并同步 PixiJS 渲染器。
  await page.locator('button.ratio[data-ratio="16:9"]').click();
  const stageChanges = await page.evaluate(() => window.__vfxChanges);
  expect(stageChanges.length).toBeGreaterThan(0);
  expect(stageChanges.at(-1).width).toBeGreaterThan(800);
  expect(stageChanges.at(-1).height).toBe(600);
  expect(pageErrors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test.describe('面板特效运行时开关', () => {
  test.use({ viewport: { width: 360, height: 620 } });

  test('默认勾选内嵌 PixiJS v8，取消勾选后清空旧结果并导出纯静态小体积 HTML', async ({ page }) => {
    await openPanel(page);
    const toggle = page.locator('#opt-vfx-runtime');
    await expect(toggle).toBeChecked();

    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '1:0', name: '主界面', width: 800, height: 600 },
      frames: [{ id: '1:0', name: '主界面', width: 800, height: 600 }]
    });

    const root = {
      id: '1:0',
      name: '主界面',
      kind: 'FRAME',
      x: 0,
      y: 0,
      w: 800,
      h: 600,
      visible: true,
      fill: solid(0.1, 0.1, 0.12),
      children: []
    };

    // 默认开启导出：包含 PixiJS v8 运行时。
    const dlOnPromise = page.waitForEvent('download');
    await page.locator('#run-export').click();
    await postToUI(page, { type: 'snapshot', root, roots: [root], meta: META });
    await postToUI(page, { type: 'assets-done', missing: [] });
    const htmlOn = await readFile(await (await dlOnPromise).path(), 'utf8');
    expect(htmlOn).toContain('<script id="pixi-vfx-runtime">');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-vfx')).toHaveText('PixiJS v8（6 个精选滤镜）');

    // 取消勾选：旧结果立刻收起，重新导出后不含 PixiJS 运行时且体积明显缩小。
    await toggle.uncheck();
    await expect(page.locator('#result')).toBeHidden();

    const dlOffPromise = page.waitForEvent('download');
    await page.locator('#run-export').click();
    await postToUI(page, { type: 'snapshot', root, roots: [root], meta: META });
    await postToUI(page, { type: 'assets-done', missing: [] });
    const htmlOff = await readFile(await (await dlOffPromise).path(), 'utf8');
    expect(htmlOff).not.toContain('<script id="pixi-vfx-runtime">');
    expect(htmlOff).toContain('"vfxRuntime": null');
    expect(htmlOn.length).toBeGreaterThan(htmlOff.length + 200_000);
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-vfx')).toHaveText('未内嵌（纯静态）');
  });

  test('关联组件开关默认勾选，并在导出明细显示打包组数与变体数', async ({ page }) => {
    await openPanel(page);
    const compToggle = page.locator('#opt-components');
    await expect(compToggle).toBeChecked();

    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '1:0', name: '主界面', width: 800, height: 600 },
      frames: [{ id: '1:0', name: '主界面', width: 800, height: 600 }]
    });

    const root = {
      id: '1:0',
      name: '主界面',
      kind: 'FRAME',
      x: 0,
      y: 0,
      w: 800,
      h: 600,
      visible: true,
      fill: solid(0.1, 0.1, 0.12),
      children: []
    };
    const components = [
      {
        setName: '品质底图',
        setId: '90:0',
        variantName: '品质=S',
        nodeId: '90:1',
        source: 'set-variant',
        snapshot: { id: '90:1', name: '品质=S', kind: 'FRAME', x: 0, y: 0, w: 112, h: 80, visible: true, fill: solid(0.9, 0.7, 0.1), children: [] }
      }
    ];
    const dlPromise = page.waitForEvent('download');
    await page.locator('#run-export').click();
    await postToUI(page, { type: 'snapshot', root, roots: [root], components, componentSkipped: [], meta: META });
    await postToUI(page, { type: 'assets-done', missing: [] });
    const html = await readFile(await (await dlPromise).path(), 'utf8');
    expect(html).toContain('<template id="export-components">');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-components')).toHaveText('1 组 · 1 个变体');
  });
});

test('独立交互体验屏创建、关联组件克隆与文字描边在真实 Chromium 中工作', async ({ page }) => {
  const pngBytes = makePng(24, 24, () => [240, 190, 40, 255]);
  const root = {
    id: '1:0',
    name: '开池前',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    visible: true,
    fill: solid(0.08, 0.09, 0.12),
    children: [
      {
        id: '1:2',
        name: '数量文本',
        kind: 'TEXT',
        x: 40,
        y: 40,
        w: 120,
        h: 32,
        visible: true,
        fill: null,
        stroke: { paint: solid(0, 0, 0), weight: 2, align: 'OUTSIDE' },
        text: {
          characters: '100',
          fontFamily: 'Microsoft YaHei',
          fontStyle: 'Bold',
          fontWeight: 700,
          fontSize: 22,
          color: { r: 1, g: 1, b: 1, a: 1 }
        },
        children: []
      }
    ]
  };
  const { html } = generateExport({
    root,
    meta: META,
    embedVfxRuntime: false,
    components: [
      {
        setName: '品质底图',
        setId: '90:0',
        variantName: '品质=S',
        nodeId: '90:1',
        source: 'set-variant',
        snapshot: {
          id: '90:1',
          name: '品质=S',
          kind: 'IMAGE',
          x: 0,
          y: 0,
          w: 112,
          h: 80,
          visible: true,
          fill: null,
          imageHash: 's-bg',
          imageScaleMode: 'FILL',
          children: []
        }
      }
    ],
    assets: [{
      hash: 's-bg',
      mime: 'image/png',
      base64: Buffer.from(pngBytes).toString('base64'),
      width: 24,
      height: 24,
      sourceWidth: 24,
      sourceHeight: 24
    }]
  });

  const dir = await mkdtemp(path.join(tmpdir(), 'selection-html-interactive-'));
  const file = path.join(dir, 'interactive.html');
  await writeFile(file, html, 'utf8');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(pathToFileURL(file).href);

  const check = await page.evaluate(() => {
    const vfx = window.__EXPORT_VFX__;
    const origText = document.querySelector('[data-node-id="1:2"]');
    const origStyle = getComputedStyle(origText);
    const assets = vfx.listAssets();
    const comps = vfx.listComponents();
    const cloned = vfx.cloneComponent('品质底图/品质=S');
    const created = vfx.createInteractiveScreen({ baseScreenIndex: 1, name: '交互体验' });
    if (cloned && created && created.stage) {
      created.stage.appendChild(cloned);
    }
    const tabs = Array.from(document.querySelectorAll('.screen-tab')).map(el => ({
      text: el.textContent,
      pressed: el.getAttribute('aria-pressed')
    }));
    const screens = vfx.getScreens();
    return {
      strokeWidth: origStyle.webkitTextStrokeWidth,
      paintOrder: origStyle.paintOrder,
      assetsCount: assets.length,
      compsCount: comps.length,
      clonedNodeId: cloned ? cloned.getAttribute('data-node-id') : null,
      clonedAssetVar: cloned ? vfx.getAssetVar(cloned) : null,
      activeName: vfx.getActiveScreen().name,
      screenCount: screens.length,
      origHidden: screens[1] ? screens[1].screen.hidden : null,
      tabs
    };
  });

  expect(check.strokeWidth).toBe('4px');
  expect(check.paintOrder).toContain('stroke');
  expect(check.assetsCount).toBe(1);
  expect(check.compsCount).toBe(1);
  expect(check.clonedNodeId).toBe('90:1');
  expect(check.clonedAssetVar).toBe('--asset-01');
  expect(check.activeName).toBe('交互体验');
  expect(check.screenCount).toBe(2);
  expect(check.origHidden).toBe(true);
  expect(check.tabs).toEqual([
    { text: '★ 交互体验', pressed: 'true' },
    { text: '1. 开池前', pressed: 'false' }
  ]);

  // 切回原屏 1，确认原屏完整保留、不含交互屏里新增的克隆组件。
  await page.locator('.screen-tab').nth(1).click();
  const origHasCloned = await page.evaluate(() => {
    const orig = document.querySelectorAll('.screen')[1];
    return Boolean(orig.querySelector('[data-node-id="90:1"]'));
  });
  expect(origHasCloned).toBe(false);
});

test('动态光感层（ADR-0005）：懒初始化零开销、多阶反平方光学渲染、幂等登记、脉冲回收与右侧调参面板', async ({ page }) => {
  const pngBytes = makePng(32, 32, () => [255, 220, 90, 255]);
  const root = {
    id: '1:0',
    name: '主界面',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    visible: true,
    fill: solid(0.05, 0.06, 0.09),
    children: [
      {
        id: '1:2',
        name: '可领取宝箱',
        kind: 'IMAGE',
        x: 120,
        y: 120,
        w: 96,
        h: 96,
        visible: true,
        fill: null,
        imageHash: 'chest-hash',
        imageScaleMode: 'FILL',
        children: []
      },
      {
        id: '1:3',
        name: '充能进度条',
        kind: 'FRAME',
        x: 260,
        y: 320,
        w: 240,
        h: 24,
        visible: true,
        fill: solid(0.2, 0.7, 1.0),
        children: []
      }
    ]
  };
  const { html } = generateExport({
    root,
    meta: META,
    embedVfxRuntime: true,
    assets: [{
      hash: 'chest-hash',
      mime: 'image/png',
      base64: Buffer.from(pngBytes).toString('base64'),
      width: 32,
      height: 32,
      sourceWidth: 32,
      sourceHeight: 32
    }]
  });

  const dir = await mkdtemp(path.join(tmpdir(), 'selection-html-light-'));
  const file = path.join(dir, 'light-pass.html');
  await writeFile(file, html, 'utf8');

  const pageErrors = [];
  const externalRequests = [];
  page.on('pageerror', err => pageErrors.push(String(err)));
  page.on('request', req => {
    if (/^https?:/i.test(req.url())) externalRequests.push(req.url());
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(pathToFileURL(file).href);

  // 1. 纯静态未登记时：零 WebGL 创建、无活跃循环、右侧光感面板隐藏。
  const idleState = await page.evaluate(() => {
    const vfx = window.__EXPORT_VFX__;
    const active = vfx.getActiveScreen();
    const panel = document.getElementById('light-panel');
    return {
      hasLight: Boolean(vfx.light),
      activated: vfx.light.isActivated(),
      running: vfx.light.isRunning(),
      lightMountChildren: active.lightMount ? active.lightMount.children.length : -1,
      panelHidden: panel ? panel.hidden : null,
      lightBlend: active.lightMount ? getComputedStyle(active.lightMount).mixBlendMode : null
    };
  });
  expect(idleState).toEqual({
    hasLight: true,
    activated: false,
    running: false,
    lightMountChildren: 0,
    panelHidden: true,
    lightBlend: 'screen'
  });

  // 2. 创建独立交互屏并登记纹理发光体 + 柔边形状发光体 + 重复 id 幂等覆盖 + 一次性脉冲。
  const regResult = await page.evaluate(async () => {
    const vfx = window.__EXPORT_VFX__;
    vfx.createInteractiveScreen({ baseScreenIndex: 1, name: '交互体验' });
    vfx.light.register('chest-claimable', { target: '1:2', color: '#ffd066', intensity: 1.0, pulseSpeed: 1.2 });
    // 重复用同 id 注册必须覆盖而非叠双层。
    vfx.light.register('chest-claimable', { target: '1:2', color: '#ffe082', intensity: 1.1, pulseSpeed: 1.4 });
    vfx.light.register('charge-bar', { target: '1:3', color: '#44ccff', intensity: 0.9, shape: 'rounded' });
    vfx.light.pulse('burst-pop', { target: '1:2', color: '#ffffff', intensity: 1.3, duration: 140 });

    await new Promise(resolve => setTimeout(resolve, 60));
    const listDuring = vfx.light.list();
    const active = vfx.getActiveScreen();
    const hasCanvas = Boolean(active.lightMount && active.lightMount.querySelector('canvas'));
    const panel = document.getElementById('light-panel');

    // 等一次性脉冲自动结束后确认已回收。
    await new Promise(resolve => setTimeout(resolve, 180));
    const listAfterPulse = vfx.light.list();
    return {
      countDuring: listDuring.length,
      idsDuring: listDuring.map(e => e.id).sort(),
      modesDuring: Object.fromEntries(listDuring.map(e => [e.id, e.mode])),
      countAfterPulse: listAfterPulse.length,
      idsAfterPulse: listAfterPulse.map(e => e.id).sort(),
      hasCanvas,
      panelHidden: panel ? panel.hidden : null,
      panelOpen: panel ? panel.open : null,
      running: vfx.light.isRunning()
    };
  });

  expect(regResult.countDuring).toBe(3);
  expect(regResult.idsDuring).toEqual(['burst-pop', 'charge-bar', 'chest-claimable']);
  expect(regResult.modesDuring['chest-claimable']).toBe('texture');
  expect(regResult.modesDuring['charge-bar']).toBe('shape');
  expect(regResult.countAfterPulse).toBe(2);
  expect(regResult.idsAfterPulse).toEqual(['charge-bar', 'chest-claimable']);
  expect(regResult.hasCanvas).toBe(true);
  expect(regResult.panelHidden).toBe(false);
  expect(regResult.panelOpen).toBe(false);
  expect(regResult.running).toBe(true);

  // 3. 展开右侧「光感增强」面板：切换预设、高亮定位、关闭开关与清空后休眠。
  await page.locator('#light-panel > summary').click();
  await page.locator('[data-light-preset="cinematic"]').click();
  const afterPreset = await page.evaluate(() => window.__EXPORT_VFX__.light.getConfig());
  expect(afterPreset.preset).toBe('cinematic');
  expect(afterPreset.streakIntensity).toBeGreaterThan(0.5);

  await page.locator('.light-emitter-chip').first().hover();
  await expect(page.locator('.vfx-light-highlight')).toHaveCount(1);

  // 关闭总开关 → 停止渲染循环（0% GPU 占用）。
  await page.locator('#light-enabled').uncheck();
  await page.waitForTimeout(40);
  const afterDisable = await page.evaluate(() => ({
    enabled: window.__EXPORT_VFX__.light.getConfig().enabled,
    running: window.__EXPORT_VFX__.light.isRunning()
  }));
  expect(afterDisable).toEqual({ enabled: false, running: false });

  expect(pageErrors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('getAssetVar 跳过隐藏子层与 data-blend 黑底光效，优先取可见美术贴图', async ({ page }) => {
  const glowPng = makePng(16, 16, () => [0, 0, 0, 255]);
  const chestPng = makePng(16, 16, () => [40, 120, 240, 255]);
  const root = {
    id: '1:0',
    name: '主界面',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    visible: true,
    fill: solid(0.05, 0.06, 0.09),
    children: [
      {
        id: '1:10',
        name: '宝箱容器',
        kind: 'FRAME',
        x: 100,
        y: 100,
        w: 96,
        h: 96,
        visible: true,
        fill: null,
        children: [
          {
            id: '1:11',
            name: '领取特效',
            kind: 'IMAGE',
            x: 0,
            y: 0,
            w: 96,
            h: 96,
            visible: false,
            blendMode: 'COLOR_DODGE',
            fill: null,
            imageHash: 'glow-black',
            imageScaleMode: 'FILL',
            children: []
          },
          {
            id: '1:12',
            name: '宝箱蓝',
            kind: 'IMAGE',
            x: 6,
            y: 6,
            w: 84,
            h: 84,
            visible: true,
            fill: null,
            imageHash: 'chest-visible',
            imageScaleMode: 'FILL',
            children: []
          }
        ]
      }
    ]
  };
  const { html } = generateExport({
    root,
    meta: META,
    embedVfxRuntime: true,
    assets: [
      { hash: 'glow-black', mime: 'image/png', base64: Buffer.from(glowPng).toString('base64'), width: 16, height: 16, sourceWidth: 16, sourceHeight: 16 },
      { hash: 'chest-visible', mime: 'image/png', base64: Buffer.from(chestPng).toString('base64'), width: 16, height: 16, sourceWidth: 16, sourceHeight: 16 }
    ]
  });

  const dir = await mkdtemp(path.join(tmpdir(), 'selection-html-assetvar-'));
  const file = path.join(dir, 'assetvar.html');
  await writeFile(file, html, 'utf8');
  await page.goto(pathToFileURL(file).href);

  const result = await page.evaluate(() => {
    const vfx = window.__EXPORT_VFX__;
    const chestVar = vfx.getAssetVar('1:10');
    const explicitHiddenVar = vfx.getAssetVar('1:11');
    // 同步验证 dynamicEnergy 支持直接传数值不抛错。
    vfx.light.register('chest-num-energy', { target: '1:10', color: '#ffd67b', dynamicEnergy: 0.7 });
    return { chestVar, explicitHiddenVar, emitterCount: vfx.light.list().length };
  });
  expect(result.chestVar).toBe('--asset-02');
  expect(result.explicitHiddenVar).toBe('--asset-01');
  expect(result.emitterCount).toBe(1);
});
