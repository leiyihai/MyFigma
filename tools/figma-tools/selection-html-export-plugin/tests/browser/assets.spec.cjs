// #63 图片素材内嵌：产物接缝。真实 PNG 字节 → 生成器 → Chromium 里检查渲染与无外部请求。
const { test, expect } = require('@playwright/test');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openPanel, postToUI, postAsset } = require('./panel.cjs');
const { makePng, pngSize } = require('../png.cjs');
const { generateExport } = require('../../dist/generator.cjs');

const META = {
  sourceName: '素材文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

// 两张真实可解码的图片：一张 2×1（红｜蓝），一张 64×32（左绿右黄）。
const PHOTO_A = makePng(2, 1, x => (x === 0 ? [255, 0, 0] : [0, 0, 255]));
const PHOTO_B = makePng(64, 32, x => (x < 32 ? [0, 128, 0] : [255, 255, 0]));

function assetInput(hash, buffer, sourceWidth, sourceHeight, overrides = {}) {
  const size = pngSize(buffer);
  return {
    hash,
    mime: 'image/png',
    base64: buffer.toString('base64'),
    width: size.width,
    height: size.height,
    sourceWidth: sourceWidth ?? size.width,
    sourceHeight: sourceHeight ?? size.height,
    ...overrides
  };
}

/** 四种 scaleMode 各一个图层的 400×300 选区帧；只有两张素材，用来同时验证去重。 */
function imageFixture() {
  const image = (id, name, x, y, w, h, hash, extra) => ({
    id,
    name,
    kind: 'IMAGE',
    x,
    y,
    w,
    h,
    visible: true,
    fill: null,
    imageHash: hash,
    children: [],
    ...extra
  });
  return {
    id: '3:0',
    name: '图片素材演示',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.05, g: 0.05, b: 0.08 } },
    children: [
      image('3:1', '铺满', 20, 20, 100, 80, 'photo-a', { imageScaleMode: 'FILL' }),
      image('3:2', '适应', 140, 20, 100, 80, 'photo-a', { imageScaleMode: 'FIT' }),
      // 图片 64×32 按 1:1 显示在 100×80 的框里：a = 100/64、e = 80/32，像素空间等比，不拉伸。
      image('3:3', '裁切', 20, 120, 100, 80, 'photo-b', {
        imageScaleMode: 'CROP',
        imageTransform: [[100 / 64, 0, 0.1], [0, 80 / 32, 0.2]]
      }),
      image('3:4', '平铺', 140, 120, 100, 80, 'photo-b', {
        imageScaleMode: 'TILE',
        imageScalingFactor: 0.5
      })
    ]
  };
}

function imageExport() {
  return generateExport({
    root: imageFixture(),
    meta: META,
    assets: [assetInput('photo-a', PHOTO_A), assetInput('photo-b', PHOTO_B)]
  });
}

let directory = null;
let exportPath = null;
let exportHtml = null;

test.beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'selection-html-assets-'));
  exportPath = path.join(directory, '图片素材演示-导出稿.html');
  exportHtml = imageExport().html;
  await writeFile(exportPath, exportHtml, 'utf8');
});

test('图片填充的导出稿仍是单文件：data URI 只在样式表里，四种 scaleMode 在 Chromium 里生效', async ({ page }) => {
  const requests = [];
  page.on('request', request => requests.push(request.url()));

  await page.goto(pathToFileURL(exportPath).href);

  expect(requests.length).toBeGreaterThan(0);
  for (const url of requests) {
    expect(url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')).toBe(true);
  }
  expect(exportHtml).not.toMatch(/https?:\/\//);

  // 两张素材只声明两次；四个图层都引用变量，行内样式里没有 base64。
  expect([...exportHtml.matchAll(/--asset-\d{2}:\s*url\("data:image\/png;base64,/g)]).toHaveLength(2);
  for (const match of exportHtml.matchAll(/<div [^>]*style="([^"]*)"/g)) {
    expect(match[1]).not.toContain('base64');
  }

  // 图片确实被解码：data URI 能加载出正确像素尺寸。
  const sizes = [];
  for (const asset of ['--asset-01', '--asset-02']) {
    sizes.push(await page.evaluate(name => {
      const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const url = value.slice(4, -1).replace(/^["']|["']$/g, '');
      return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => reject(new Error('data URI 解不出来'));
        image.src = url;
      });
    }, asset));
  }
  expect(sizes).toEqual([{ width: 2, height: 1 }, { width: 64, height: 32 }]);

  // FILL：铺满裁剪；FIT：完整适应。
  await expect(page.locator('[data-node-id="3:1"] .fill-image')).toHaveCSS('background-size', 'cover');
  await expect(page.locator('[data-node-id="3:1"] .fill-image')).toHaveCSS('background-position', '50% 50%');
  await expect(page.locator('[data-node-id="3:1"] .fill-image')).toHaveCSS('background-repeat', 'no-repeat');
  await expect(page.locator('[data-node-id="3:2"] .fill-image')).toHaveCSS('background-size', 'contain');

  // CROP：普通图片填充用 px，拉伸时只改裁剪窗口，图片本身不被拉伸。
  const crop = page.locator('[data-node-id="3:3"] .fill-image');
  await expect(crop).toHaveCSS('background-size', '64px 32px');
  await expect(crop).toHaveCSS('background-position', '-6.4px -6.4px');
  const cropSize = await crop.evaluate(node => {
    const parts = getComputedStyle(node).backgroundSize.split(' ').map(parseFloat);
    return { width: parts[0], height: parts[1] };
  });
  expect(cropSize.width).toBeCloseTo(64, 1);
  expect(cropSize.height).toBeCloseTo(32, 1);
  // 100 × 80 的图层：图片换算回像素正好是素材原始 64 × 32，没有被拉伸。
  expect(cropSize.width).toBeCloseTo(64, 1);
  expect(cropSize.height).toBeCloseTo(32, 1);

  // TILE：按原始像素 × 0.5 平铺。
  const tile = page.locator('[data-node-id="3:4"] .fill-image');
  await expect(tile).toHaveCSS('background-size', '32px 16px');
  await expect(tile).toHaveCSS('background-repeat', 'repeat');

  // 四个图片图层都保持设计稿几何（宽高比 100:80），图片填充不改变布局。
  for (const id of ['3:1', '3:2', '3:3', '3:4']) {
    const bounds = await page.locator(`[data-node-id="${id}"]`).boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds.width / bounds.height).toBeCloseTo(100 / 80, 2);
  }

  // 图片填充层必须铺满所属图层：图层是行内绝对定位，填充层若没有尺寸就会整张不可见。
  for (const id of ['3:1', '3:2', '3:3', '3:4']) {
    const layerBox = await page.locator(`[data-node-id="${id}"]`).boundingBox();
    const fillBox = await page.locator(`[data-node-id="${id}"] .fill-image`).boundingBox();
    expect(fillBox).not.toBeNull();
    expect(fillBox.width).toBeCloseTo(layerBox.width, 1);
    expect(fillBox.height).toBeCloseTo(layerBox.height, 1);
  }
});

function imageSnapshot(hash = 'photo-a', name = '背景图') {
  return {
    type: 'snapshot',
    root: {
      id: '4:0',
      name: '图片界面',
      kind: 'FRAME',
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      visible: true,
      fill: null,
      children: [{
        id: '4:1',
        name,
        kind: 'IMAGE',
        x: 10,
        y: 10,
        w: 200,
        h: 150,
        visible: true,
        fill: null,
        imageHash: hash,
        imageScaleMode: 'FILL',
        children: []
      }]
    },
    meta: META
  };
}

test.describe('面板素材', () => {
  test.use({ viewport: { width: 360, height: 620 } });

  test('面板接收图片字节后导出稿内嵌 data URI，面板显示素材数', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '4:0', name: '图片界面', width: 400, height: 300 }
    });
    await page.locator('#run-export').click();
    await postToUI(page, imageSnapshot());
    await postAsset(page, {
      hash: 'photo-a',
      name: '背景图',
      width: 2,
      height: 1,
      base64: PHOTO_A.toString('base64')
    });
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-assets')).toHaveText('1');
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-downscaled-row')).toBeHidden();
    await expect(page.locator('#report-missing-row')).toBeHidden();
    await expect(page.locator('#status')).toContainText('已自动触发下载（完整导出）');

    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const saved = await readFile(await file.path(), 'utf8');
    const declaration = saved.match(/--asset-01: url\("data:image\/png;base64,([^"]+)"\)/);
    expect(declaration).not.toBeNull();
    // 小图按原始字节内嵌：不解码、不重编码。
    expect(Buffer.from(declaration[1], 'base64').equals(PHOTO_A)).toBe(true);
    expect(saved).toMatch(/background-image:var\(--asset-01\)/);
    expect(saved).not.toMatch(/style="[^"]*base64/);
  });

  test('超过 4096 像素的素材在面板里降采样，报告记录前后尺寸', async ({ page }) => {
    const big = makePng(4200, 8, x => (x % 2 === 0 ? [255, 0, 0] : [0, 0, 255]));
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '4:0', name: '图片界面', width: 400, height: 300 }
    });
    await page.locator('#run-export').click();
    await postToUI(page, imageSnapshot('photo-big', '超大背景'));
    await postAsset(page, {
      hash: 'photo-big',
      name: '超大背景',
      width: 4200,
      height: 8,
      base64: big.toString('base64')
    });
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-downscaled-row')).toBeVisible();
    await expect(page.locator('#report-downscaled')).toContainText('4200×8');
    await expect(page.locator('#report-downscaled')).toContainText('4096×8');
    await expect(page.locator('#report-assets')).toHaveText('1');

    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const saved = await readFile(await file.path(), 'utf8');
    const base64 = saved.match(/--asset-01: url\("data:image\/png;base64,([^"]+)"\)/)[1];
    const embedded = Buffer.from(base64, 'base64');
    expect(pngSize(embedded)).toEqual({ width: 4096, height: 8 });
    expect(embedded.equals(big)).toBe(false);
  });

  test('单张素材在面板里解码失败时只记缺项，其余素材照常内嵌', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '4:0', name: '图片界面', width: 400, height: 300 }
    });
    await page.locator('#run-export').click();

    const snapshot = imageSnapshot('photo-good', '好图');
    snapshot.root.children.push({
      id: '4:2',
      name: '坏图',
      kind: 'IMAGE',
      x: 120,
      y: 10,
      w: 100,
      h: 100,
      visible: true,
      fill: null,
      imageHash: 'photo-broken',
      imageScaleMode: 'FILL',
      children: []
    });
    await postToUI(page, snapshot);
    await postAsset(page, {
      hash: 'photo-good',
      name: '好图',
      width: 2,
      height: 1,
      base64: PHOTO_A.toString('base64')
    });
    // 尺寸未知 + 字节不是图片：面板解码时会失败，只能记缺项。
    await postAsset(page, {
      hash: 'photo-broken',
      name: '坏图',
      width: 0,
      height: 0,
      base64: Buffer.from([1, 2, 3, 4]).toString('base64')
    });
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-assets')).toHaveText('1', '好图照常内嵌，素材数只算成功的一张');
    await expect(page.locator('#report-completeness')).toHaveText('有缺项导出 · 1 项');
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-missing-row')).toBeVisible();
    await expect(page.locator('#report-missing')).toContainText('坏图');
    await expect(page.locator('#status')).toContainText('素材缺失');

    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const saved = await readFile(await file.path(), 'utf8');
    expect(saved).toContain('--asset-01:');
    expect(saved).not.toContain('--asset-02:');
    expect(saved).toContain('data-layer="好图"');
    expect(saved).toContain('data-layer="坏图"', '处理失败的图层仍保留结构，只是没有图片背景');
  });

  test('单张素材缺失时面板显示缺项，导出稿照常产出其余图片', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '4:0', name: '图片界面', width: 400, height: 300 }
    });
    await page.locator('#run-export').click();
    await postToUI(page, imageSnapshot('photo-missing', '缺图'));
    await postToUI(page, {
      type: 'assets-done',
      missing: [{ hash: 'photo-missing', name: '缺图', reason: '取图片字节失败：boom' }]
    });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-assets')).toHaveText('0');
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-missing-row')).toBeVisible();
    await expect(page.locator('#report-missing')).toContainText('缺图');
    await expect(page.locator('#status')).toContainText('素材缺失');

    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const saved = await readFile(await file.path(), 'utf8');
    const withoutPixiRuntime = saved.replace(/<script id="pixi-vfx-runtime">[\s\S]*?<\/script>/, '');
    expect(withoutPixiRuntime).not.toMatch(/--asset-/);
    expect(withoutPixiRuntime).not.toMatch(/data:image/);
  });
});

// ---- 超过单个 CSS 声明上限的素材（Chromium 会静默丢弃这类声明）----

/** 标准 CRC-32；PNG 的每个 chunk 都要带。 */
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 在 IHDR 之后插一个超大的 tEXt chunk：PNG 仍然合法，但 base64 会超过 CSS 声明上限。 */
function withBigTextChunk(buffer, payloadLength) {
  const type = Buffer.from('tEXt');
  const payload = Buffer.alloc(payloadLength, 0x41);
  const chunk = Buffer.alloc(12 + payload.length);
  chunk.writeUInt32BE(payload.length, 0);
  type.copy(chunk, 4);
  payload.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([type, payload])), 8 + payload.length);
  const afterIhdr = 8 + 4 + 4 + 13 + 4;
  return Buffer.concat([buffer.subarray(0, afterIhdr), chunk, buffer.subarray(afterIhdr)]);
}

test('超过单个 CSS 声明上限的素材改走 Blob 运行时，在 Chromium 里仍然渲染出来', async ({ page }) => {
  // PHOTO_B 只有几十字节；塞 1.2MB 的 tEXt 后 base64 超过 1.5MB 阈值，但仍是合法的 64×32 PNG。
  const big = withBigTextChunk(PHOTO_B, 1_200_000);
  const root = {
    id: '9:0',
    name: '大素材演示',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 200,
    h: 160,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.04, g: 0.04, b: 0.06 } },
    children: [
      {
        id: '9:1',
        name: '大图',
        kind: 'IMAGE',
        x: 20,
        y: 20,
        w: 160,
        h: 120,
        visible: true,
        fill: null,
        imageHash: 'photo-big',
        imageScaleMode: 'FILL',
        children: []
      }
    ]
  };
  const html = generateExport({
    root,
    meta: META,
    assets: [assetInput('photo-big', big)]
  }).html;

  // 变量不进样式表（会被丢弃），改由 JSON 载荷 + Blob 注入。
  expect(html).toContain('id="asset-payload"');
  expect(html).not.toMatch(/--asset-01: url\("data:image\/png;base64,A{100}/);

  const file = path.join(directory, '大素材演示-导出稿.html');
  await writeFile(file, html, 'utf8');
  await page.goto(pathToFileURL(file).href);

  const fill = page.locator('[data-node-id="9:1"] .fill-image');
  const value = await fill.evaluate(node => getComputedStyle(node).backgroundImage);
  expect(value.startsWith('url("blob:')).toBe(true);

  // Blob URL 真的能解码成原始 64×32 图片。
  const size = await fill.evaluate(async node => {
    const url = getComputedStyle(node).backgroundImage.slice(5).replace(/["')]/g, '');
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error('Blob URL 解不出来'));
      image.src = url;
    });
  });
  expect(size).toEqual({ width: 64, height: 32 });

  // 填充层有真实尺寸，图不是零面积。
  const box = await fill.boundingBox();
  expect(box.width).toBeGreaterThan(0);
  expect(box.height).toBeGreaterThan(0);
});
