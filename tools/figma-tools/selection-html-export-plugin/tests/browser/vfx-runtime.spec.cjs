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
});
