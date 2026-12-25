// #103 宝箱光效混合模式的浏览器像素回归：
// 1. 核对 COLOR_DODGE 在真实 Chromium 里的实际合成像素、调透明度与换底图后的动态重算；
// 2. 核对同屏 SCREEN 与 LINEAR_DODGE（plus-lighter）的实际合成像素与 Figma 公式一致；
// 3. 核对无外部网络请求、箱体与无关图层可独立定位、面板正确展示混合兼容缺项。
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { generateExport } = require('../../dist/generator.cjs');
const { makePng } = require('../png.cjs');
const { EMPTY_FONT_PACK, openPanelWithFontPack, postToUI } = require('./panel.cjs');

const META = {
  sourceName: '召唤秘阵',
  pageName: '主界面',
  exportedAt: '2026-04-20T00:00:00.000Z',
  promptVersion: 'v3'
};

function solid(r, g, b, opacity = 1) {
  return { type: 'SOLID', color: { r: r / 255, g: g / 255, b: b / 255 }, opacity };
}

function writeTempHtml(html, name = 'blend-export.html') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-blend-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

/** 从真实 Chromium 截图里取元素内部某点的实际合成 RGBA 像素。 */
async function samplePixel(page, selector, ratioX = 0.5, ratioY = 0.5) {
  const box = await page.locator(selector).boundingBox();
  expect(box).not.toBeNull();
  const px = Math.round(box.x + box.width * ratioX);
  const py = Math.round(box.y + box.height * ratioY);
  const png = await page.screenshot();
  return page.evaluate(async ({ base64, x, y }) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const [r, g, b, a] = context.getImageData(x, y, 1, 1).data;
    return [r, g, b, a];
  }, { base64: png.toString('base64'), x: px, y: py });
}

function expectRgbClose(actual, expected, tolerance = 3) {
  for (let channel = 0; channel < 3; channel += 1) {
    expect(Math.abs(actual[channel] - expected[channel])).toBeLessThanOrEqual(tolerance);
  }
}

test('宝箱颜色减淡在 Chromium 里按底图与透明度实时重算，箱体与无关图层可独立定位且无外部请求', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  // 均匀中灰 (128, 128, 128) 的真实 PNG 素材模拟宝箱光效贴图。
  const glowPng = makePng(64, 64, () => [128, 128, 128]);
  const root = {
    id: '157:7632',
    name: '召唤秘阵／开池前',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 600,
    h: 400,
    visible: true,
    fill: solid(64, 96, 128),
    children: [
      {
        id: '157:7639',
        name: '无关角标',
        kind: 'VECTOR',
        x: 20,
        y: 20,
        w: 80,
        h: 40,
        visible: true,
        fill: solid(220, 180, 40),
        children: []
      },
      {
        id: '157:7705',
        name: '可领取宝箱',
        kind: 'FRAME',
        x: 160,
        y: 80,
        w: 240,
        h: 240,
        visible: true,
        fill: null,
        children: [
          {
            id: 'I157:7705;200:4161',
            name: '箱体',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 240,
            h: 240,
            visible: true,
            fill: solid(102, 77, 51),
            children: []
          },
          {
            id: 'I157:7705;200:4162;192:5417',
            name: '特效1',
            kind: 'IMAGE',
            x: 20,
            y: 20,
            w: 200,
            h: 200,
            visible: true,
            fill: null,
            imageHash: 'glow-img',
            imageScaleMode: 'FILL',
            blendMode: 'COLOR_DODGE',
            children: []
          }
        ]
      }
    ]
  };

  const { html, report } = generateExport({
    root,
    meta: META,
    assets: [{
      hash: 'glow-img',
      mime: 'image/png',
      base64: glowPng.toString('base64'),
      width: 64,
      height: 64,
      sourceWidth: 64,
      sourceHeight: 64
    }]
  });
  expect(report.complete).toBe(true);
  expect(report.blendLayers).toEqual([
    { id: 'I157:7705;200:4162;192:5417', name: '特效1', mode: 'COLOR_DODGE', css: 'color-dodge' }
  ]);

  const externalRequests = [];
  page.on('request', request => {
    const url = request.url();
    if (/^https?:/i.test(url)) externalRequests.push(url);
  });

  const file = writeTempHtml(html, 'chest-blend.html');
  await page.goto(pathToFileURL(file).href);

  const chestBody = page.locator('[data-node-id="I157:7705;200:4161"]');
  const glow = page.locator('[data-node-id="I157:7705;200:4162;192:5417"]');
  const badge = page.locator('[data-node-id="157:7639"]');

  await expect(chestBody).toHaveAttribute('data-layer', '箱体');
  await expect(glow).toHaveAttribute('data-blend', 'color-dodge');
  await expect(badge).toHaveAttribute('data-layer', '无关角标');
  expect(await page.locator('[data-flat]').count()).toBe(0);
  expect(await glow.evaluate(el => getComputedStyle(el).mixBlendMode)).toBe('color-dodge');

  // 1. 初始叠放像素：Cb=(102,77,51), Cs=(128,128,128) → color-dodge ≈ (205, 155, 102)
  const initialPixel = await samplePixel(page, '[data-node-id="I157:7705;200:4162;192:5417"]');
  expectRgbClose(initialPixel, [205, 155, 102]);

  // 2. 调整光效透明度到 0.5：混合后像素线性回落到 (153, 116, 77)
  await glow.evaluate(el => { el.style.opacity = '0.5'; });
  const halfPixel = await samplePixel(page, '[data-node-id="I157:7705;200:4162;192:5417"]');
  expectRgbClose(halfPixel, [153, 116, 77]);

  // 3. 调整光效透明度到 0：露出原始箱体底色 (102, 77, 51)
  await glow.evaluate(el => { el.style.opacity = '0'; });
  const zeroPixel = await samplePixel(page, '[data-node-id="I157:7705;200:4162;192:5417"]');
  expectRgbClose(zeroPixel, [102, 77, 51]);

  // 4. 恢复光效并更换底图为青绿色 (40, 110, 90)：color-dodge 动态重算为 ≈ (80, 221, 181)
  await glow.evaluate(el => { el.style.opacity = '1'; });
  await chestBody.evaluate(el => { el.style.background = 'rgb(40, 110, 90)'; });
  const recoloredPixel = await samplePixel(page, '[data-node-id="I157:7705;200:4162;192:5417"]');
  expectRgbClose(recoloredPixel, [80, 221, 181]);

  // 无关角标保持原始颜色且不受影响。
  const badgePixel = await samplePixel(page, '[data-node-id="157:7639"]');
  expectRgbClose(badgePixel, [220, 180, 40]);

  expect(externalRequests).toEqual([]);
});

test('同屏 SCREEN 与 LINEAR_DODGE（plus-lighter）在 Chromium 里的实际像素与 Figma 公式一致', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  const root = {
    id: '200:0',
    name: '同屏混合对照',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 500,
    h: 300,
    visible: true,
    fill: solid(100, 80, 60),
    children: [
      {
        id: '200:1',
        name: '屏幕光效',
        kind: 'VECTOR',
        x: 40,
        y: 40,
        w: 160,
        h: 160,
        visible: true,
        fill: solid(120, 150, 100),
        blendMode: 'SCREEN',
        children: []
      },
      {
        id: '200:2',
        name: '线性减淡光效',
        kind: 'VECTOR',
        x: 260,
        y: 40,
        w: 160,
        h: 160,
        visible: true,
        fill: solid(120, 150, 220),
        blendMode: 'LINEAR_DODGE',
        children: []
      }
    ]
  };

  const { html, report } = generateExport({ root, meta: META });
  expect(report.complete).toBe(true);
  expect(report.blendLayers.map(entry => [entry.mode, entry.css])).toEqual([
    ['SCREEN', 'screen'],
    ['LINEAR_DODGE', 'plus-lighter']
  ]);

  const externalRequests = [];
  page.on('request', request => {
    if (/^https?:/i.test(request.url())) externalRequests.push(request.url());
  });

  const file = writeTempHtml(html, 'screen-linear-dodge.html');
  await page.goto(pathToFileURL(file).href);

  const screenEl = page.locator('[data-node-id="200:1"]');
  const linearEl = page.locator('[data-node-id="200:2"]');

  expect(await screenEl.evaluate(el => getComputedStyle(el).mixBlendMode)).toBe('screen');
  expect(await linearEl.evaluate(el => getComputedStyle(el).mixBlendMode)).toBe('plus-lighter');

  // SCREEN: Cb=(100,80,60), Cs=(120,150,100) → Cb + Cs - Cb*Cs/255 = (173, 183, 136)
  expectRgbClose(await samplePixel(page, '[data-node-id="200:1"]'), [173, 183, 136]);
  await screenEl.evaluate(el => { el.style.opacity = '0.5'; });
  expectRgbClose(await samplePixel(page, '[data-node-id="200:1"]'), [137, 131, 98]);

  // LINEAR_DODGE (plus-lighter): Cb=(100,80,60), Cs=(120,150,220) → min(255, Cb + αs*Cs)
  // αs=1 → (220, 230, 255); αs=0.5 → (160, 155, 170)
  expectRgbClose(await samplePixel(page, '[data-node-id="200:2"]'), [220, 230, 255]);
  await linearEl.evaluate(el => { el.style.opacity = '0.5'; });
  expectRgbClose(await samplePixel(page, '[data-node-id="200:2"]'), [160, 155, 170]);

  expect(externalRequests).toEqual([]);
});

test('面板导出时展示混合兼容缺项并忽略隐藏层的不兼容混合', async ({ page }) => {
  await openPanelWithFontPack(page, EMPTY_FONT_PACK);
  await postToUI(page, {
    type: 'selection',
    state: 'ready',
    frame: { id: '300:0', name: '召唤秘阵', width: 400, height: 300 }
  });

  const snapshotRoot = {
    id: '300:0',
    name: '召唤秘阵',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: solid(20, 20, 30),
    children: [
      {
        id: '300:1',
        name: '宝箱光效',
        kind: 'VECTOR',
        x: 10,
        y: 10,
        w: 80,
        h: 80,
        visible: true,
        fill: solid(200, 150, 50),
        blendMode: 'COLOR_DODGE',
        children: []
      },
      {
        id: '300:2',
        name: '正片叠底层',
        kind: 'VECTOR',
        x: 100,
        y: 10,
        w: 80,
        h: 80,
        visible: true,
        fill: solid(120, 80, 80),
        blendMode: 'MULTIPLY',
        children: []
      },
      {
        id: '300:3',
        name: '床币',
        kind: 'VECTOR',
        x: 200,
        y: 10,
        w: 36,
        h: 36,
        visible: true,
        fill: solid(160, 140, 100),
        compatIssues: [{
          reason: '效果「DROP_SHADOW」的混合模式「LINEAR_DODGE」无法用 CSS 单独还原，已按普通混合渲染',
          feature: 'blend'
        }],
        children: []
      },
      {
        id: '300:4',
        name: '隐藏名字底',
        kind: 'GROUP',
        x: 0,
        y: 120,
        w: 200,
        h: 60,
        visible: false,
        fill: null,
        children: [
          {
            id: '300:5',
            name: '隐藏变暗层',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 60,
            h: 60,
            visible: true,
            fill: solid(50, 50, 50),
            blendMode: 'DARKEN',
            children: []
          }
        ]
      }
    ]
  };

  await postToUI(page, { type: 'snapshot', root: snapshotRoot, meta: META });
  await postToUI(page, { type: 'assets-done', missing: [] });

  await expect(page.locator('#result')).toBeVisible();
  await expect(page.locator('#report-completeness')).toHaveText('有缺项导出 · 2 项');
  await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
  await page.locator('#report-details > summary').click();
  await expect(page.locator('#report-dynamic-row')).toBeVisible();
  await expect(page.locator('#report-dynamic')).toHaveText('混合 1');
  expect(await page.locator('#report-dynamic').getAttribute('title')).toContain('混合｜宝箱光效（COLOR_DODGE → color-dodge）');
  await expect(page.locator('#status')).toContainText('2 项兼容缺项');
  const title = await page.locator('#report-missing').getAttribute('title');
  expect(title).toContain('兼容性｜正片叠底层');
  expect(title).toContain('兼容性｜床币');
  expect(title).not.toContain('隐藏变暗层');
});

test('节点级 opacity 与 NORMAL vs PASS_THROUGH 容器隔离在 Chromium 像素级生效', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  const root = {
    id: '400:0',
    name: '隔离与透明对照',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 600,
    h: 300,
    visible: true,
    fill: solid(100, 80, 60),
    children: [
      {
        id: '400:1',
        name: '穿透组',
        kind: 'GROUP',
        x: 20,
        y: 20,
        w: 140,
        h: 140,
        visible: true,
        blendMode: 'PASS_THROUGH',
        fill: null,
        children: [
          {
            id: '400:2',
            name: '穿透减淡',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 140,
            h: 140,
            visible: true,
            blendMode: 'COLOR_DODGE',
            fill: solid(128, 128, 128),
            children: []
          }
        ]
      },
      {
        id: '400:3',
        name: '隔离容器',
        kind: 'FRAME',
        x: 200,
        y: 20,
        w: 140,
        h: 140,
        visible: true,
        blendMode: 'NORMAL',
        fill: null,
        children: [
          {
            id: '400:4',
            name: '隔离减淡',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 140,
            h: 140,
            visible: true,
            blendMode: 'COLOR_DODGE',
            fill: solid(128, 128, 128),
            children: []
          }
        ]
      },
      {
        id: '400:5',
        name: '半透明块',
        kind: 'VECTOR',
        x: 380,
        y: 20,
        w: 140,
        h: 140,
        visible: true,
        opacity: 0.5,
        fill: solid(200, 160, 120),
        children: []
      },
      {
        id: '400:6',
        name: '半透明文本',
        kind: 'TEXT',
        x: 380,
        y: 180,
        w: 140,
        h: 40,
        visible: true,
        opacity: 0.4,
        text: {
          characters: '半透明文案',
          fontFamily: 'Microsoft YaHei',
          fontStyle: 'Regular',
          fontWeight: 400,
          fontSize: 18,
          color: { r: 1, g: 1, b: 1, a: 1 }
        },
        children: []
      }
    ]
  };

  const { html, report } = generateExport({ root, meta: META });
  expect(report.complete).toBe(true);
  const file = writeTempHtml(html, 'opacity-isolation.html');
  await page.goto(pathToFileURL(file).href);

  expect(await page.locator('[data-node-id="400:1"]').evaluate(el => getComputedStyle(el).isolation)).toBe('auto');
  expect(await page.locator('[data-node-id="400:3"]').evaluate(el => getComputedStyle(el).isolation)).toBe('isolate');
  expect(await page.locator('[data-node-id="400:6"]').evaluate(el => getComputedStyle(el).opacity)).toBe('0.4');

  // 1) PASS_THROUGH 容器里的 COLOR_DODGE 能穿透并与外部底色 (100,80,60) 混合 → ≈ (201, 161, 120)
  expectRgbClose(await samplePixel(page, '[data-node-id="400:2"]'), [201, 161, 120]);
  // 2) NORMAL 隔离容器里的 COLOR_DODGE 无法穿透到外部底色，在透明容器内直接呈现自身 (128, 128, 128)
  expectRgbClose(await samplePixel(page, '[data-node-id="400:4"]'), [128, 128, 128]);
  // 3) 节点级 opacity:0.5 与底色 (100,80,60) 合成：(200*0.5 + 100*0.5, 160*0.5 + 80*0.5, 120*0.5 + 60*0.5) = (150, 120, 90)
  expectRgbClose(await samplePixel(page, '[data-node-id="400:5"]'), [150, 120, 90]);
});

test('面板同时区分展示保留动态层（混合／蒙版／3D 模型）、整块贴图与缺项清单', async ({ page }) => {
  const { REAL_SETTINGS, packModel, buildCubeGlb } = require('../model-fixtures.cjs');
  const packed = packModel('cube.glb', { 'cube.glb': buildCubeGlb({ animate: true }) });

  await openPanelWithFontPack(page, EMPTY_FONT_PACK);
  await postToUI(page, {
    type: 'selection',
    state: 'ready',
    frame: { id: '500:0', name: '全要素屏', width: 600, height: 400 }
  });

  const snapshotRoot = {
    id: '500:0',
    name: '全要素屏',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 600,
    h: 400,
    visible: true,
    fill: solid(20, 20, 30),
    children: [
      {
        id: '500:1',
        name: '光效层',
        kind: 'VECTOR',
        x: 10,
        y: 10,
        w: 80,
        h: 80,
        visible: true,
        fill: solid(200, 160, 80),
        blendMode: 'COLOR_DODGE',
        children: []
      },
      {
        id: '500:2',
        name: '门蒙版组',
        kind: 'GROUP',
        x: 100,
        y: 10,
        w: 100,
        h: 100,
        visible: true,
        fill: null,
        children: [
          {
            id: '500:3',
            name: '门矢量蒙版',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 100,
            h: 100,
            visible: true,
            isMask: true,
            maskType: 'ALPHA',
            maskShape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 100 0 L 100 100 L 0 100 Z' }] },
            children: []
          },
          {
            id: '500:4',
            name: '门内容',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 100,
            h: 100,
            visible: true,
            fill: solid(40, 120, 220),
            children: []
          }
        ]
      },
      {
        id: '500:5',
        name: '英雄3D模型',
        kind: 'IMAGE',
        x: 220,
        y: 10,
        w: 120,
        h: 120,
        visible: true,
        fill: null,
        model: { file: 'cube.glb' },
        children: []
      },
      {
        id: '500:6',
        name: '静态整块装饰',
        kind: 'FLAT',
        x: 360,
        y: 10,
        w: 80,
        h: 80,
        visible: true,
        fill: null,
        isFlat: true,
        flatReason: '噪点效果',
        children: []
      },
      {
        id: '500:7',
        name: '损坏模型',
        kind: 'IMAGE',
        x: 460,
        y: 10,
        w: 80,
        h: 80,
        visible: true,
        fill: null,
        model: { file: 'bad.glb' },
        children: []
      }
    ]
  };

  await postToUI(page, { type: 'snapshot', root: snapshotRoot, meta: META });
  await postToUI(page, {
    type: 'model',
    model: {
      nodeId: '500:5',
      name: '英雄3D模型',
      settings: { ...REAL_SETTINGS, file: 'cube.glb' },
      chunks: packed.chunks,
      chunkCount: packed.chunks.length
    }
  });
  await postToUI(page, {
    type: 'model-failures',
    failures: [{ nodeId: '500:7', name: '损坏模型', category: 'missing', reason: '缺少模型分块' }]
  });
  await postToUI(page, { type: 'assets-done', missing: [] });

  await expect(page.locator('#result')).toBeVisible();
  await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
  await page.locator('#report-details > summary').click();
  await expect(page.locator('#report-dynamic-row')).toBeVisible();
  await expect(page.locator('#report-dynamic')).toHaveText('混合 1 · 蒙版 1 · 3D 模型 1');
  const dynTitle = await page.locator('#report-dynamic').getAttribute('title');
  expect(dynTitle).toContain('混合｜光效层（COLOR_DODGE → color-dodge）');
  expect(dynTitle).toContain('蒙版｜门矢量蒙版（ALPHA）');
  expect(dynTitle).toContain('3D 模型｜英雄3D模型（动画播放');
  expect(dynTitle).not.toContain('损坏模型');

  await expect(page.locator('#report-flat-row')).toBeVisible();
  await expect(page.locator('#report-flat')).toContainText('静态整块装饰');
  await expect(page.locator('#report-missing-row')).toBeVisible();
  await expect(page.locator('#report-missing')).toContainText('损坏模型');
});
