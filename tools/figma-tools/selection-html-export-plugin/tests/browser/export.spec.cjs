const { test, expect } = require('@playwright/test');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { builtPath } = require('../built-plugin.cjs');
const { sampleExport, sampleRoot, featureRoot, META } = require('../sample-export.cjs');

const DESIGN = { width: 800, height: 600 };
// stage + 标题文本 + 底板 + 按钮 底；夹具里没有隐藏层。
const LAYERS = 4;

let exportUrl = null;
let exportPath = null;
let exportHtml = null;
let featureUrl = null;
let featureHtml = null;

test.beforeAll(async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'selection-html-export-'));
  exportPath = path.join(directory, '主界面-导出稿.html');
  exportHtml = sampleExport().html;
  await writeFile(exportPath, exportHtml, 'utf8');
  exportUrl = pathToFileURL(exportPath).href;

  featureHtml = sampleExport({ root: () => featureRoot() }).html;
  const featurePath = path.join(directory, '样式演示-导出稿.html');
  await writeFile(featurePath, featureHtml, 'utf8');
  featureUrl = pathToFileURL(featurePath).href;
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

test('保真样式在 Chromium 里生效：渐变、圆角、投影、旋转、虚线、裁剪、隐藏层与颜色变量', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(featureUrl);
  const scale = await readScale(page);

  // 线性渐变与径向渐变都解析成真实的渐变，颜色来自 CSS 变量。
  const stageBackground = await page.locator('.stage').evaluate(node => getComputedStyle(node).backgroundImage);
  expect(stageBackground).toContain('linear-gradient');
  expect(stageBackground).toContain('rgb(');
  const radialBackground = await page.locator('[data-node-id="2:7"]').evaluate(node => getComputedStyle(node).backgroundImage);
  expect(radialBackground).toContain('radial-gradient');

  // 圆角逐角、投影与旋转（Figma -30° → CSS rotate(30deg)）。
  const card = page.locator('[data-node-id="2:4"]');
  await expect(card).toHaveCSS('border-radius', '8px');
  const cardShadow = await card.evaluate(node => getComputedStyle(node).boxShadow);
  expect(cardShadow).toContain('rgba(0, 0, 0, 0.25)');
  expect(cardShadow).toContain('8px');
  const matrix = await card.evaluate(node => {
    const computed = new DOMMatrixReadOnly(getComputedStyle(node).transform);
    return { a: computed.a, b: computed.b };
  });
  expect(matrix.a).toBeCloseTo(Math.cos(Math.PI / 6), 3);
  expect(matrix.b).toBeCloseTo(Math.sin(Math.PI / 6), 3);

  // 裁剪容器：overflow hidden、逐角圆角、子层坐标相对父层。
  const container = page.locator('[data-node-id="2:2"]');
  await expect(container).toHaveCSS('overflow', 'hidden');
  // 逐角圆角：左上／右下 10px，右上／左下 0。
  await expect(container).toHaveCSS('border-top-left-radius', '10px');
  await expect(container).toHaveCSS('border-top-right-radius', '0px');
  await expect(container).toHaveCSS('border-bottom-right-radius', '10px');
  await expect(container).toHaveCSS('border-bottom-left-radius', '0px');
  const parentBox = await container.boundingBox();
  const childBox = await page.locator('[data-node-id="2:3"]').boundingBox();
  expect(childBox.x - parentBox.x).toBeCloseTo(120 * scale, 1);
  expect(childBox.y - parentBox.y).toBeCloseTo(60 * scale, 1);

  // 真正裁掉了溢出内容：容器右侧之外虽然落在子层布局盒内，命中的不是子层。
  const hit = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return element?.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null;
  }, { x: parentBox.x + parentBox.width + 10, y: parentBox.y + parentBox.height / 2 });
  expect(hit).not.toBe('2:3');

  // 三层嵌套坐标逐级相对。
  const nestedBox = await page.locator('[data-node-id="2:8"]').boundingBox();
  const innerBox = await page.locator('[data-node-id="2:9"]').boundingBox();
  expect(nestedBox.x - parentBox.x).toBeCloseTo(10 * scale, 1);
  expect(nestedBox.y - parentBox.y).toBeCloseTo(10 * scale, 1);
  expect(innerBox.x - nestedBox.x).toBeCloseTo(5 * scale, 1);
  expect(innerBox.y - nestedBox.y).toBeCloseTo(6 * scale, 1);

  // 虚线描边：间隔与线宽来自设计稿。
  const dash = await page.locator('[data-node-id="2:5"] path').evaluate(node => getComputedStyle(node).strokeDasharray);
  expect(dash.replace(/\s+/g, ' ')).toMatch(/6px,? 4px/);

  // 隐藏层保留在结构里、默认不显示。
  const hidden = page.locator('[data-node-id="2:6"]');
  await expect(hidden).toHaveCount(1);
  await expect(hidden).toHaveAttribute('data-hidden', '1');
  await expect(hidden).toBeHidden();

  // 颜色变量在 :root 只声明一次，图层行内样式只引用变量。
  const colorNames = await page.evaluate(() => {
    const names = [];
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule.selectorText === ':root') names.push(...(rule.style.cssText.match(/--color-\d{2}/g) ?? []));
      }
    }
    return names;
  });
  expect(colorNames.length).toBeGreaterThan(0);
  expect(new Set(colorNames).size).toBe(colorNames.length);
  for (const name of colorNames) {
    expect(featureHtml.match(new RegExp(`${name}:`, 'g'))).toHaveLength(1);
  }
  for (const match of featureHtml.matchAll(/<div class="(?:layer|stage)"[^>]*style="([^"]*)"/g)) {
    expect(match[1]).not.toMatch(/rgba?\(/);
  }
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
    // 素材消息按协议在快照之后发完；没有图片时 missing 为空，也不会产生素材声明。
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-layers')).toHaveText(String(LAYERS));
    await expect(page.locator('#report-assets')).toHaveText('0');
    await expect(page.locator('#report-bytes')).toHaveText(/\d+(\.\d)? (B|KB)/);
    await expect(page.locator('#report-frame')).toHaveText('主界面 · 800 × 600');
    // 构建产物里没有字体包时，面板说明用系统字体名渲染。
    await expect(page.locator('#report-fonts')).toHaveText('未放置字体，使用系统字体名');
    await expect(page.locator('#report-missing-row')).toBeHidden();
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
