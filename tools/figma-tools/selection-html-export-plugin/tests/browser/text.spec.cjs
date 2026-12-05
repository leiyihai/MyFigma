const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const { mkdtemp, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { generateExport } = require('../../dist/generator.cjs');
const { prepareExportFonts } = require('../../dist/font-runtime.cjs');
const { builtPath } = require('../built-plugin.cjs');

const META = {
  sourceName: '示例文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};
const SIMHEI = 'C:\\Windows\\Fonts\\simhei.ttf';
const HAS_SIMHEI = fs.existsSync(SIMHEI);
const SKIP_FONT = HAS_SIMHEI ? false : `本机没有 ${SIMHEI}，跳过真实字体用例`;

let directoryUrl = null;

async function writeExport(html, name) {
  if (!directoryUrl) {
    directoryUrl = await mkdtemp(path.join(tmpdir(), 'selection-html-export-text-'));
  }
  const file = path.join(directoryUrl, name);
  await writeFile(file, html, 'utf8');
  return pathToFileURL(file).href;
}

function textNode(overrides = {}) {
  return {
    id: '3:2',
    name: '标题文本',
    kind: 'TEXT',
    x: 24,
    y: 16,
    w: 320,
    h: 48,
    visible: true,
    fill: null,
    children: [],
    text: {
      characters: '你好，世界',
      fontFamily: 'Microsoft YaHei',
      fontStyle: 'Bold',
      fontWeight: 700,
      fontSize: 24,
      lineHeight: { unit: 'PIXELS', value: 32 },
      letterSpacing: { unit: 'PIXELS', value: 2 },
      align: 'CENTER',
      verticalAlign: 'TOP',
      color: { r: 1, g: 1, b: 1, a: 1 },
      ...overrides
    }
  };
}

function textRoot(node = textNode(), children = []) {
  return {
    id: '3:1',
    name: '文本页',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 640,
    h: 360,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.12 } },
    children: [node, ...children]
  };
}

function simheiPack(overrides = {}) {
  return {
    faces: [{ family: 'SimHei', style: 'Regular', file: 'simhei.ttf', postscriptName: 'SimHei' }],
    blobs: { 'simhei.ttf': fs.readFileSync(SIMHEI).toString('base64') },
    ...overrides
  };
}

test('文本在浏览器里是真实可选文本，字号／行高／字重／字距／对齐／字色与设计稿一致', async ({ page }) => {
  const { html } = generateExport({ root: textRoot(), meta: META });
  const url = await writeExport(html, '文本-无字体-导出稿.html');

  const requests = [];
  page.on('request', request => requests.push(request.url()));
  await page.goto(url);

  const node = page.locator('[data-node-id="3:2"]');
  await expect(node).toHaveAttribute('data-text', '你好，世界');
  await expect(node).toHaveAttribute('data-font-missing', 'Microsoft YaHei');
  await expect(node).toHaveText('你好，世界');
  await expect(node).toHaveCSS('font-size', '24px');
  await expect(node).toHaveCSS('line-height', '32px');
  await expect(node).toHaveCSS('font-weight', '700');
  await expect(node).toHaveCSS('letter-spacing', '2px');
  await expect(node).toHaveCSS('text-align', 'center');
  await expect(node).toHaveCSS('color', 'rgb(255, 255, 255)');
  // 系统字体名兜底渲染：字体目录为空时也不阻塞导出。
  expect(await node.evaluate(element => getComputedStyle(element).fontFamily)).toContain('Microsoft YaHei');

  // 文字可以被选中、复制。
  const selected = await node.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  expect(selected).toBe('你好，世界');

  // 单文件自包含：字体没有外链时也不产生任何网络请求。
  for (const requestUrl of requests) {
    expect(requestUrl.startsWith('file:') || requestUrl.startsWith('data:') || requestUrl.startsWith('blob:')).toBe(true);
  }
  expect(html).not.toMatch(/https?:\/\//);
});

test('子集字体在 Chromium 里真的加载并渲染真实字形', { skip: SKIP_FONT }, async ({ page }) => {
  const node = textNode({ fontFamily: 'SimHei', fontStyle: 'Regular', fontWeight: 400, letterSpacing: { unit: 'PIXELS', value: 0 } });
  const root = textRoot(node);
  const { fonts } = prepareExportFonts(root, simheiPack());
  expect(fonts.length).toBe(1);
  expect(fonts[0].family).toBe('SimHei');

  const { html, report } = generateExport({ root, meta: META, fonts });
  expect(report.missingFonts).toEqual([]);
  expect(html).toMatch(/@font-face\s*\{\s*font-family: "SimHei";\s*src: url\(data:font\/ttf;base64,/);

  const url = await writeExport(html, '文本-内嵌字体-导出稿.html');
  await page.goto(url);

  const target = page.locator('[data-node-id="3:2"]');
  await expect(target).toHaveText('你好，世界');
  await expect(target).not.toHaveAttribute('data-font-missing', /.+/);

  const metrics = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = await document.fonts.load('24px "SimHei"');
    const check = document.fonts.check('24px "SimHei"');
    // SimHei 每个汉字 advanceWidth = 256，unitsPerEm = 256：256px 字号下两个汉字应为 512px。
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.font = '256px "SimHei"';
    return { loaded: loaded.length, check, width: context.measureText('你好').width };
  });
  expect(metrics.loaded).toBeGreaterThan(0);
  expect(metrics.check).toBe(true);
  expect(metrics.width).toBeCloseTo(512, 0);
});

test('匹配不到的字族在浏览器里用兜底字体渲染，并标出原字族名', { skip: SKIP_FONT }, async ({ page }) => {
  const node = textNode({ fontFamily: 'PingFang SC', fontStyle: 'Regular' });
  const root = textRoot(node);
  const pack = simheiPack({
    faces: [{ family: 'SimHei', style: 'Regular', file: 'simhei.ttf', postscriptName: 'SimHei', fallback: true }]
  });
  const { fonts } = prepareExportFonts(root, pack);
  const { html, report } = generateExport({ root, meta: META, fonts });

  expect(report.missingFonts).toEqual([{ family: 'PingFang SC', usedBy: '标题文本' }]);
  expect(html).toMatch(/--font-01:\s*"SimHei";/);

  const url = await writeExport(html, '文本-兜底字体-导出稿.html');
  await page.goto(url);
  const target = page.locator('[data-node-id="3:2"]');
  await expect(target).toHaveAttribute('data-font-missing', 'PingFang SC');
  const loadedFamily = await target.evaluate(async element => {
    await document.fonts.ready;
    return getComputedStyle(element).fontFamily;
  });
  expect(loadedFamily).toContain('SimHei');
  expect(await page.evaluate(() => document.fonts.check('24px "SimHei"'))).toBe(true);
});

test.describe('面板', () => {
  test.use({ viewport: { width: 360, height: 620 } });

  test('字体目录为空时面板说明未放置字体，并列出未匹配字族', async ({ page }) => {
    await page.addInitScript(() => {
      window.pluginMessages = [];
      window.addEventListener('message', event => {
        const message = event.data && event.data.pluginMessage;
        if (message) window.pluginMessages.push(message);
      });
    });
    await page.goto(pathToFileURL(builtPath('ui')).href);

    await page.evaluate(() => {
      window.postMessage({ pluginMessage: { type: 'selection', state: 'ready', frame: { id: '3:1', name: '文本页', width: 640, height: 360 } } }, '*');
    });
    await page.locator('#run-export').click();
    await page.evaluate(root => {
      window.postMessage({ pluginMessage: { type: 'snapshot', root, meta: {
        sourceName: '示例文件', pageName: '主页面', exportedAt: '2026-12-05T08:00:00.000Z', promptVersion: 'v1'
      } } }, '*');
      window.postMessage({ pluginMessage: { type: 'assets-done', missing: [] } }, '*');
    }, textRoot());

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-fonts')).toHaveText('未放置字体，使用系统字体名');
    await expect(page.locator('#report-font-missing-row')).toBeVisible();
    await expect(page.locator('#report-font-missing')).toHaveText('Microsoft YaHei（标题文本）');
    await expect(page.locator('#download')).toBeVisible();
  });

  test('构建产物带字体包时，面板导出会按本屏字符子集化并内嵌字体', { skip: SKIP_FONT }, async ({ page }) => {
    // 真实构建的产物里 fonts/ 为空；这里把测试字体包替换进去，验证 UI 的读包 → 子集化 → 生成器链路。
    const built = fs.readFileSync(builtPath('ui'), 'utf8');
    const sourceNode = textNode({ fontFamily: 'SimHei', fontStyle: 'Regular', fontWeight: 400 });
    const pack = simheiPack();
    const withFonts = built.replace(
      /<script type="application\/json" id="font-packs">[\s\S]*?<\/script>/,
      `<script type="application/json" id="font-packs">${JSON.stringify(pack).replace(/</g, '\\u003c')}</script>`
    );
    const panelDir = await mkdtemp(path.join(tmpdir(), 'selection-font-panel-'));
    const panelPath = path.join(panelDir, '预览.html');
    await writeFile(panelPath, withFonts, 'utf8');

    await page.addInitScript(() => {
      window.pluginMessages = [];
      window.addEventListener('message', event => {
        const message = event.data && event.data.pluginMessage;
        if (message) window.pluginMessages.push(message);
      });
    });
    await page.goto(pathToFileURL(panelPath).href);
    await page.evaluate(root => {
      window.postMessage({ pluginMessage: { type: 'selection', state: 'ready', frame: { id: '3:1', name: '文本页', width: 640, height: 360 } } }, '*');
      window.postMessage({ pluginMessage: { type: 'snapshot', root, meta: {
        sourceName: '示例文件', pageName: '主页面', exportedAt: '2026-12-05T08:00:00.000Z', promptVersion: 'v1'
      } } }, '*');
      window.postMessage({ pluginMessage: { type: 'assets-done', missing: [] } }, '*');
    }, textRoot(sourceNode));

    await expect(page.locator('#report-fonts')).toHaveText('内嵌 1 个字面 · 未匹配 0 个');
    await expect(page.locator('#result')).toBeVisible();

    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    const savedPath = path.join(panelDir, '导出稿.html');
    await file.saveAs(savedPath);
    const exported = fs.readFileSync(savedPath, 'utf8');

    expect(exported).toMatch(/@font-face\s*\{\s*font-family: "SimHei";\s*src: url\(data:font\/ttf;base64,/);
    expect(exported).not.toMatch(/data-font-missing/);
    const base64 = exported.match(/base64,([A-Za-z0-9+/=]+)\) format\("truetype"\)/)[1];
    const fontkit = await import('fontkit');
    const subset = fontkit.create(Buffer.from(base64, 'base64'));
    expect(subset.numGlyphs).toBeLessThanOrEqual(6, '只嵌入「你好，世界」用到的字形');
    expect(subset.glyphForCodePoint('界'.codePointAt(0)).id).toBeGreaterThan(0);

    // 下载的导出稿本身也能在浏览器里加载内嵌字体。
    await page.goto(pathToFileURL(savedPath).href);
    const check = await page.evaluate(async () => {
      await document.fonts.ready;
      return document.fonts.check('24px "SimHei"');
    });
    expect(check).toBe(true);
  });
});
