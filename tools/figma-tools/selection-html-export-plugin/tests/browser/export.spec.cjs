const { test, expect } = require('@playwright/test');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { builtPath } = require('../built-plugin.cjs');
const { sampleExport, sampleRoot, META } = require('../sample-export.cjs');

const DESIGN = { width: 800, height: 600 };
// stage + 标题文本 + 底板 + 按钮 底；夹具里没有隐藏层。
const LAYERS = 4;

let exportUrl = null;
let exportPath = null;
let exportHtml = null;

test.beforeAll(async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'selection-html-export-'));
  exportPath = path.join(directory, '主界面-导出稿.html');
  exportHtml = sampleExport().html;
  await writeFile(exportPath, exportHtml, 'utf8');
  exportUrl = pathToFileURL(exportPath).href;
});

/** 读 stage 当前的实际缩放倍数（来自 CSS transform）。 */
function readScale(page) {
  return page.locator('.stage').evaluate(node => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
    return matrix.a;
  });
}

function stageDesignSize(page) {
  return page.locator('.stage').evaluate(node => ({ width: node.offsetWidth, height: node.offsetHeight }));
}

test('产物双击可打开：无外部请求，单屏结构、图层名与节点 ID 齐全', async ({ page }) => {
  const requests = [];
  page.on('request', request => requests.push(request.url()));

  await page.goto(exportUrl);

  // 单文件自包含：加载过程只碰文件本身，没有任何 http(s) 请求。
  expect(requests.length).toBeGreaterThan(0);
  for (const url of requests) {
    expect(url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')).toBe(true);
  }
  expect(exportHtml).not.toMatch(/https?:\/\//);

  await expect(page.locator('section.screen')).toHaveCount(1);
  await expect(page.locator('.screen-switcher')).toHaveCount(0);

  // stage 的布局尺寸严格等于 Frame 尺寸。
  expect(await stageDesignSize(page)).toEqual(DESIGN);
  const stage = page.locator('.stage');
  await expect(stage).toHaveAttribute('data-layer', '主界面');
  await expect(stage).toHaveAttribute('data-node-id', '1:2');

  // 每个图层都能被认出：图层名 + 节点 ID。
  const title = page.locator('[data-node-id="1:3"]');
  await expect(title).toHaveAttribute('data-layer', '标题文本');
  await expect(page.locator('[data-node-id="1:4"]')).toHaveAttribute('data-layer', '底板');
  await expect(page.locator('[data-node-id="1:5"]')).toHaveAttribute('data-layer', '按钮 底');
  // 位置尺寸与设计稿一致（子图层相对父图层）。
  const buttonBox = await page.locator('[data-node-id="1:5"]').boundingBox();
  const panelBox = await page.locator('[data-node-id="1:4"]').boundingBox();
  const scale = await readScale(page);
  expect(buttonBox.x - panelBox.x).toBeCloseTo(16 * scale, 1);
  expect(buttonBox.y - panelBox.y).toBeCloseTo(24 * scale, 1);
  expect(buttonBox.width).toBeCloseTo(120 * scale, 1);

  // 纯色填充按设计稿渲染。
  await expect(page.locator('[data-node-id="1:4"]')).toHaveCSS('background-color', 'rgba(255, 102, 51, 0.5)');
  await expect(page.locator('[data-node-id="1:5"]')).toHaveCSS('background-color', 'rgb(0, 128, 255)');
});

test('默认等比缩放并居中，1:1 与适应窗口可以来回切换', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await page.goto(exportUrl);

  // 设计稿 800 × 600 大于窗口可用区（640 - 32、480 - 32），默认缩放小于 1。
  const fit = await readScale(page);
  const expected = Math.min((640 - 32) / DESIGN.width, (480 - 32) / DESIGN.height);
  expect(fit).toBeLessThan(1);
  expect(fit).toBeCloseTo(expected, 3);
  await expect(page.locator('#scale-fit')).toHaveAttribute('aria-pressed', 'true');

  const stageBox = await page.locator('.stage').boundingBox();
  expect(stageBox.width).toBeCloseTo(DESIGN.width * fit, 1);
  expect(stageBox.height).toBeCloseTo(DESIGN.height * fit, 1);

  // 居中：stage 中心与窗口中心重合。
  const centered = await page.locator('.stage').evaluate(node => {
    const rect = node.getBoundingClientRect();
    return {
      x: rect.x + rect.width / 2 - window.innerWidth / 2,
      y: rect.y + rect.height / 2 - window.innerHeight / 2
    };
  });
  expect(Math.abs(centered.x)).toBeLessThan(1);
  expect(Math.abs(centered.y)).toBeLessThan(1);

  // 切到 1:1：缩放为 1，尺寸回到真实像素。
  await page.locator('#scale-actual').click();
  expect(await readScale(page)).toBe(1);
  await expect(page.locator('#scale-actual')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#scale-fit')).toHaveAttribute('aria-pressed', 'false');
  const actualBox = await page.locator('.stage').boundingBox();
  expect(actualBox.width).toBeCloseTo(DESIGN.width, 1);
  expect(actualBox.height).toBeCloseTo(DESIGN.height, 1);
  expect(await stageDesignSize(page)).toEqual(DESIGN);

  // 切回适应窗口。
  await page.locator('#scale-fit').click();
  expect(await readScale(page)).toBeCloseTo(expected, 3);
});

test('说明浮层默认折叠，可展开、可收起', async ({ page }) => {
  await page.goto(exportUrl);

  const toggle = page.locator('#prompt-toggle');
  const body = page.locator('.prompt-body');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(body).toBeHidden();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(body).toBeVisible();
  await expect(page.locator('.prompt-section')).toHaveCount(7);
  await expect(page.locator('.prompt-section h2').first()).toHaveText('1. 这是什么');
  // 展开后浮层不超出窗口，长正文在浮层内部滚动。
  const viewport = page.viewportSize();
  const box = await page.locator('#prompt-overlay').boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  const scrollable = await body.evaluate(node => node.scrollHeight > node.clientHeight);
  expect(scrollable).toBe(true);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(body).toBeHidden();
});

test('末尾元数据可在浏览器里解析，且不含 Figma 链接', async ({ page }) => {
  await page.goto(exportUrl);

  const metadata = await page.locator('#export-metadata').evaluate(node => JSON.parse(node.textContent));
  expect(metadata).toMatchObject({
    schemaVersion: 1,
    promptVersion: 'v1',
    sourceName: '示例文件',
    pageName: '主页面',
    frame: { name: '主界面', width: DESIGN.width, height: DESIGN.height },
    layers: LAYERS
  });
  expect(typeof metadata.exportedAt).toBe('string');
  expect(JSON.stringify(metadata)).not.toContain('figma.com');

  // 顶部固化提示词与页面内浮层是同一份七段说明。
  expect(exportHtml).toContain('固化提示词 v1');
  expect(exportHtml).toContain('【7. 元数据指引】');
});

test.describe('面板', () => {
  test.use({ viewport: { width: 360, height: 620 } });

  async function openPanel(page) {
    await page.addInitScript(() => {
      window.pluginMessages = [];
      window.addEventListener('message', event => {
        const message = event.data && event.data.pluginMessage;
        if (message) window.pluginMessages.push(message);
      });
    });
    await page.goto(pathToFileURL(builtPath('ui')).href);
  }

  function sentMessages(page, type) {
    return page.evaluate(kind => window.pluginMessages.filter(message => message.type === kind), type);
  }

  function postToUI(page, message) {
    return page.evaluate(payload => window.postMessage({ pluginMessage: payload }, '*'), message);
  }

  test('非法选区只提示请只选一个 Frame，且不产生文件', async ({ page }) => {
    await openPanel(page);
    await expect.poll(() => sentMessages(page, 'ui-ready')).toEqual([{ type: 'ui-ready' }]);

    const metrics = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    }));
    expect([metrics.width, metrics.height]).toEqual([360, 620]);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);

    for (const state of [
      { state: 'invalid', reason: 'empty', message: '请只选一个 Frame。当前没有选中任何对象。' },
      { state: 'invalid', reason: 'multiple', message: '请只选一个 Frame。当前选中了 2 个对象，请只保留一个 Frame。' },
      { state: 'invalid', reason: 'group', message: '请只选一个 Frame。当前选中的是组「一组按钮」，请在组内选中一个 Frame 再导出。' },
      { state: 'invalid', reason: 'not-frame', message: '请只选一个 Frame。当前选中的是「按钮底图」，它不是 Frame。' }
    ]) {
      await postToUI(page, { type: 'selection', ...state });
      await expect(page.locator('#hint')).toContainText('请只选一个 Frame');
      await expect(page.locator('#run-export')).toBeDisabled();
      await expect(page.locator('#result')).toBeHidden();
      await expect(page.locator('#download')).toBeHidden();
    }
  });

  test('选中一个 Frame 后可导出并下载真实导出稿，面板显示图层数与体积', async ({ page }) => {
    await openPanel(page);

    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '1:2', name: '主界面', width: DESIGN.width, height: DESIGN.height }
    });
    await expect(page.locator('#hint')).toContainText('已选中 Frame「主界面」 · 800 × 600');
    const runButton = page.locator('#run-export');
    await expect(runButton).toBeEnabled();

    await runButton.click();
    await expect.poll(() => sentMessages(page, 'export')).toEqual([{ type: 'export' }]);
    await expect(page.locator('#status')).toContainText('正在导出');

    await postToUI(page, {
      type: 'snapshot',
      root: sampleRoot(),
      meta: { ...META, exportedAt: '2026-12-05T08:00:00.000Z', promptVersion: 'v1' }
    });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-layers')).toHaveText(String(LAYERS));
    await expect(page.locator('#report-bytes')).toHaveText(/\d+(\.\d)? (B|KB)/);
    await expect(page.locator('#report-frame')).toHaveText('主界面 · 800 × 600');
    await expect(page.locator('#status')).toContainText('导出完成');
    await expect(runButton).toBeEnabled();

    const download = page.locator('#download');
    await expect(download).toBeVisible();
    await expect(download).toHaveAttribute('download', '主界面-导出稿.html');

    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    expect(file.suggestedFilename()).toBe('主界面-导出稿.html');
    const saved = await readFile(await file.path(), 'utf8');
    expect(saved).toBe(sampleExport().html);

    // 选区一变就收起上一次的导出文件，不会让人下载到过时的稿子。
    await postToUI(page, { type: 'selection', state: 'invalid', reason: 'empty', message: '请只选一个 Frame。当前没有选中任何对象。' });
    await expect(page.locator('#result')).toBeHidden();
    await expect(runButton).toBeDisabled();
  });

  test('主线程拒绝导出时，面板显示原因且不提供下载', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '1:2', name: '主界面', width: DESIGN.width, height: DESIGN.height }
    });
    await expect(page.locator('#run-export')).toBeEnabled();

    await page.locator('#run-export').click();
    await postToUI(page, {
      type: 'export-failed',
      message: '请只选一个 Frame。选区在导出前发生了变化，请重新选择一个 Frame。'
    });

    await expect(page.locator('#status')).toContainText('请只选一个 Frame');
    await expect(page.locator('#result')).toBeHidden();
    await expect(page.locator('#download')).toBeHidden();
  });
});
