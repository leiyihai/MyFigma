// #65 整块贴图：产物接缝。验证位图层在 Chromium 里的结构，以及面板把贴图合成为不透明位图。
const { test, expect } = require('@playwright/test');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openPanel, postToUI, postAsset } = require('./panel.cjs');
const { makePng, makeRgbaPng } = require('../png.cjs');
const { generateExport } = require('../../dist/generator.cjs');

const META = {
  sourceName: '贴图文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

// 整块贴图层用的位图：100×60 的纯色块。
const FLAT_BITMAP = makePng(100, 60, () => [51, 102, 153]);
// 主线程导出的透明 PNG：整块位图必须由面板铺不透明底后重编码。
const TRANSPARENT_BITMAP = makeRgbaPng(100, 60, () => [255, 0, 0, 0]);
const FLAT_REASON = '图层混合模式「MULTIPLY」';

function flatFixture() {
  return {
    id: '5:0',
    name: '贴图演示',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.12 } },
    children: [
      {
        id: '5:1',
        name: '叠加面板',
        kind: 'FLAT',
        x: 20,
        y: 20,
        w: 100,
        h: 60,
        visible: true,
        fill: null,
        fills: [],
        isFlat: true,
        flatReason: FLAT_REASON,
        imageHash: 'flat:5:1',
        imageScaleMode: 'FILL',
        children: [
          { id: '5:9', name: '不应展开的子层', kind: 'VECTOR', x: 0, y: 0, w: 10, h: 10, visible: true, fill: null, children: [] }
        ]
      }
    ]
  };
}

function flatAsset() {
  return {
    hash: 'flat:5:1',
    mime: 'image/png',
    base64: FLAT_BITMAP.toString('base64'),
    width: 100,
    height: 60,
    sourceWidth: 100,
    sourceHeight: 60
  };
}

function flatExport() {
  return generateExport({ root: flatFixture(), meta: META, assets: [flatAsset()] });
}

let directory = null;
let exportPath = null;
let exportHtml = null;

test.beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'selection-html-flat-'));
  exportPath = path.join(directory, '贴图演示-导出稿.html');
  exportHtml = flatExport().html;
  await writeFile(exportPath, exportHtml, 'utf8');
});

test('整块贴图在导出稿里是不可拆的位图层，结构标记与素材变量都生效', async ({ page }) => {
  const requests = [];
  page.on('request', request => requests.push(request.url()));

  await page.goto(pathToFileURL(exportPath).href);
  for (const url of requests) {
    expect(url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')).toBe(true);
  }

  const layer = page.locator('[data-node-id="5:1"]');
  await expect(layer).toHaveClass(/layer-flat/);
  await expect(layer).toHaveAttribute('data-flat', '1');
  await expect(layer).toHaveAttribute('data-flat-reason', FLAT_REASON);
  // 位图层保持设计稿几何（读布局像素，不受画布等比缩放影响）。
  const geometry = await layer.evaluate(node => ({ width: node.offsetWidth, height: node.offsetHeight }));
  expect(geometry).toEqual({ width: 100, height: 60 });

  // 位图通过 --asset-01 变量引用，data URI 只出现在样式表里。
  expect([...exportHtml.matchAll(/--asset-\d{2}:\s*url\("data:image\/png;base64,/g)]).toHaveLength(1);
  const background = await layer.locator('.fill-image').evaluate(node => getComputedStyle(node).backgroundImage);
  expect(background.startsWith('url("data:image/png;base64,')).toBe(true);
  expect(exportHtml).not.toMatch(/style="[^"]*base64/);

  // 子树已经烘进位图，不再展开成 DOM。
  await expect(page.locator('[data-node-id="5:9"]')).toHaveCount(0);

  const metadata = JSON.parse(await page.locator('#export-metadata').textContent());
  expect(metadata.flatLayers).toEqual([{ name: '叠加面板', reason: FLAT_REASON }]);
});

function flatSnapshot() {
  return {
    type: 'snapshot',
    root: flatFixture(),
    meta: META
  };
}

/** 读回内嵌位图的像素：最小 alpha 与左上角颜色，验证「不透明」不是一句空话。 */
function readPixels(page, base64) {
  return page.evaluate(async data => {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = 'data:image/png;base64,' + data;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let minAlpha = 255;
    for (let index = 3; index < pixels.length; index += 4) minAlpha = Math.min(minAlpha, pixels[index]);
    return { width: canvas.width, height: canvas.height, minAlpha, corner: Array.from(pixels.slice(0, 4)) };
  }, base64);
}

test.describe('面板整块贴图', () => {
  test.use({ viewport: { width: 360, height: 620 } });

  test('整块贴图由面板合成为不透明位图，报告列出图层与触发原因', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '5:0', name: '贴图演示', width: 400, height: 300 }
    });
    await page.locator('#run-export').click();
    await postToUI(page, flatSnapshot());
    await postAsset(page, {
      hash: 'flat:5:1',
      name: '叠加面板',
      width: 100,
      height: 60,
      flat: true,
      background: '#336699',
      base64: TRANSPARENT_BITMAP.toString('base64')
    });
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-flat-row')).toBeVisible();
    await expect(page.locator('#report-flat')).toContainText('1 个');
    await expect(page.locator('#report-flat')).toContainText('叠加面板');
    await expect(page.locator('#report-assets')).toHaveText('1');
    await expect(page.locator('#status')).toContainText('已自动触发下载（完整导出）');

    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const saved = await readFile(await file.path(), 'utf8');
    expect(saved).toMatch(/data-flat="1"/);
    expect(saved).toMatch(/data-flat-reason="图层混合模式「MULTIPLY」"/);
    expect([...saved.matchAll(/--asset-\d{2}:\s*url\(/g)]).toHaveLength(1);
    const declaration = saved.match(/--asset-01: url\("data:image\/png;base64,([^"]+)"\)/);
    expect(declaration).not.toBeNull();
    const embedded = Buffer.from(declaration[1], 'base64');
    // 面板重编码过：透明源字节不能原样内嵌。
    expect(embedded.equals(TRANSPARENT_BITMAP)).toBe(false);

    const pixels = await readPixels(page, declaration[1]);
    expect(pixels).toEqual({ width: 100, height: 60, minAlpha: 255, corner: [51, 102, 153, 255] });
  });

  test('没有整块贴图时不显示报告行，也不产生 flat 素材', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '5:0', name: '贴图演示', width: 400, height: 300 }
    });
    await page.locator('#run-export').click();
    await postToUI(page, {
      type: 'snapshot',
      root: {
        id: '5:0',
        name: '贴图演示',
        kind: 'FRAME',
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        visible: true,
        fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.12 } },
        children: [
          { id: '5:2', name: '普通块', kind: 'VECTOR', x: 0, y: 0, w: 80, h: 40, visible: true, fill: null, children: [] }
        ]
      },
      meta: META
    });
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-flat-row')).toBeHidden();
    await expect(page.locator('#report-assets')).toHaveText('0');
  });

  test('填充降级在面板缺项清单里标为「填充降级」，不再静默', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '5:0', name: '贴图演示', width: 400, height: 300 }
    });
    await page.locator('#run-export').click();
    await postToUI(page, {
      type: 'snapshot',
      root: {
        id: '5:0',
        name: '贴图演示',
        kind: 'FRAME',
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        visible: true,
        fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.12 } },
        children: [{
          id: '5:3',
          name: '角度渐变',
          kind: 'VECTOR',
          x: 0,
          y: 0,
          w: 80,
          h: 40,
          visible: true,
          fill: { type: 'SOLID', color: { r: 1, g: 0, b: 0 } },
          fillDegraded: '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色',
          children: []
        }]
      },
      meta: META
    });
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#report-completeness')).toHaveText('有缺项导出 · 1 项');
    await expect(page.locator('#report-missing')).toContainText('角度渐变');
    await expect(page.locator('#report-missing')).toHaveAttribute('title', /填充降级/);
    await expect(page.locator('#status')).toContainText('填充降级');
  });
});
