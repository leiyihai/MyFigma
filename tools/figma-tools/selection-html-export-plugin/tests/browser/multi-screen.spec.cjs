// 多屏合并导出、一键自动下载、可折叠明细面板、键盘切屏与隐藏屏 3D 动画暂停/恢复回归。
const { test, expect } = require('@playwright/test');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openPanel, postToUI } = require('./panel.cjs');
const { generateExport } = require('../../dist/generator.cjs');
const { prepareModelSource } = require('../../dist/models.cjs');
const { META } = require('../sample-export.cjs');
const { REAL_SETTINGS, packModel, buildCubeGlb } = require('../model-fixtures.cjs');

function solid(r, g, b, opacity = 1) {
  return { type: 'SOLID', color: { r, g, b }, opacity };
}

function makeScreen(id, name, w, h, children = []) {
  return {
    id,
    name,
    kind: 'FRAME',
    x: 0,
    y: 0,
    w,
    h,
    visible: true,
    fill: solid(0.08, 0.09, 0.12),
    children
  };
}

test.describe('面板一键导出与折叠明细', () => {
  test.use({ viewport: { width: 360, height: 620 } });

  test('单屏一键导出：点击导出按钮后立即自动触发下载，明细默认折叠，再次下载按钮可用', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '1:0', name: '主界面', width: 800, height: 600 },
      frames: [{ id: '1:0', name: '主界面', width: 800, height: 600 }]
    });

    await expect(page.locator('#run-export')).toHaveText('导出 HTML');
    const autoDownloadPromise = page.waitForEvent('download');
    await page.locator('#run-export').click();

    const root = makeScreen('1:0', '主界面', 800, 600, [
      { id: '1:1', name: '标题', kind: 'VECTOR', x: 20, y: 20, w: 120, h: 40, visible: true, fill: solid(0.2, 0.5, 1), children: [] }
    ]);
    await postToUI(page, { type: 'snapshot', root, roots: [root], meta: META });
    await postToUI(page, { type: 'assets-done', missing: [] });

    // 未点击 #download，导出完成即自动触发下载。
    const autoFile = await autoDownloadPromise;
    expect(autoFile.suggestedFilename()).toBe('主界面-导出稿.html');
    const autoHtml = await readFile(await autoFile.path(), 'utf8');
    expect(autoHtml).toContain('data-screen-name="主界面"');

    // 结果区可见，明细面板默认折叠，展开后可见 Frame 行。
    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#status')).toContainText('已自动触发下载（完整导出）');
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await expect(page.locator('#report-frame')).toBeHidden();
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-details')).toHaveAttribute('open', '');
    await expect(page.locator('#report-frame')).toBeVisible();
    await expect(page.locator('#report-frame')).toHaveText('主界面 · 800 × 600');

    // 「再次下载」仍可重新触发下载，内容一致。
    await expect(page.locator('#download')).toHaveText('再次下载');
    const [againFile] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    expect(againFile.suggestedFilename()).toBe('主界面-导出稿.html');
    const againHtml = await readFile(await againFile.path(), 'utf8');
    expect(againHtml).toBe(autoHtml);
  });

  test('多屏一键导出：自动下载命名为 <首屏名>等2屏-导出稿.html，报告显示 2 屏且支持再次下载', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '1:0', name: '开池前', width: 800, height: 600 },
      frames: [
        { id: '1:0', name: '开池前', width: 800, height: 600 },
        { id: '2:0', name: '开池后', width: 400, height: 800 }
      ]
    });

    await expect(page.locator('#hint')).toContainText('已选中 2 个 Frame（合屏）：开池前、开池后');
    await expect(page.locator('#run-export')).toHaveText('导出合并 HTML（2 屏）');

    const autoDownloadPromise = page.waitForEvent('download');
    await page.locator('#run-export').click();

    const s1 = makeScreen('1:0', '开池前', 800, 600, [
      { id: '1:1', name: '按钮', kind: 'VECTOR', x: 20, y: 20, w: 100, h: 40, visible: true, fill: solid(1, 0.5, 0), children: [] }
    ]);
    const s2 = makeScreen('2:0', '开池后', 400, 800, [
      { id: '2:1', name: '结果卡', kind: 'VECTOR', x: 40, y: 40, w: 200, h: 100, visible: true, fill: solid(0, 0.8, 0.4), children: [] }
    ]);
    await postToUI(page, { type: 'snapshot', root: s1, roots: [s1, s2], meta: META });
    await postToUI(page, { type: 'assets-done', missing: [] });

    const autoFile = await autoDownloadPromise;
    expect(autoFile.suggestedFilename()).toBe('开池前等2屏-导出稿.html');
    const saved = await readFile(await autoFile.path(), 'utf8');
    expect(saved).toContain('data-screen-index="1"');
    expect(saved).toContain('data-screen-index="2"');

    await expect(page.locator('#report-screens')).toHaveText('2');
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-frame')).toHaveText('2 屏 · 开池前、开池后');

    const [againFile] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
    expect(againFile.suggestedFilename()).toBe('开池前等2屏-导出稿.html');
  });
});

test.describe('多屏导出稿 Chromium 交互', () => {
  let tempDir;
  let multiUrl;

  test.beforeAll(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'selection-html-multi-'));

    // 屏 1（横屏 800×600）带内置骨骼/节点动画的 GLB 模型；屏 2（竖屏 400×800）纯色图层。
    const packed = packModel('cube.glb', { 'cube.glb': buildCubeGlb({ animate: true }) });
    const prepared = await prepareModelSource({
      nodeId: '10:1',
      name: '旋转方块',
      settings: { ...REAL_SETTINGS, file: 'cube.glb', animation: 0, animTime: 0, animSpeed: 1 },
      chunks: packed.chunks,
      chunkCount: packed.chunks.length
    });
    expect(prepared.ok).toBe(true);

    const screen1 = makeScreen('10:0', '横屏主页', 800, 600, [
      {
        id: '10:1',
        name: '旋转方块',
        kind: 'IMAGE',
        x: 260,
        y: 160,
        w: 240,
        h: 240,
        visible: true,
        fill: null,
        model: { file: 'cube.glb' },
        children: []
      }
    ]);
    const screen2 = makeScreen('20:0', '竖屏详情', 400, 800, [
      {
        id: '20:1',
        name: '底部按钮',
        kind: 'VECTOR',
        x: 40,
        y: 700,
        w: 320,
        h: 60,
        visible: true,
        fill: solid(0.2, 0.7, 0.4),
        constraintH: 'STRETCH',
        constraintV: 'MAX',
        children: []
      }
    ]);

    const { html, report } = generateExport({
      root: screen1,
      roots: [screen1, screen2],
      meta: META,
      models: [prepared.model]
    });
    expect(report.screens).toBe(2);
    expect(report.complete).toBe(true);

    const filePath = path.join(tempDir, '横屏主页等2屏-导出稿.html');
    await writeFile(filePath, html, 'utf8');
    multiUrl = pathToFileURL(filePath).href;
  });

  test('屏切换、键盘左右切屏（含工具区收起态）、比例自适应、隐藏屏 GLB 动画暂停/恢复与零外链', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    const externalRequests = [];
    page.on('request', request => {
      if (/^https?:/i.test(request.url())) externalRequests.push(request.url());
    });

    // 记录 rAF 调用次数以验证隐藏屏暂停动画、切回后恢复。
    await page.addInitScript(() => {
      window.__rafCount = 0;
      const origRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = cb => {
        window.__rafCount += 1;
        return origRaf(cb);
      };
    });

    await page.goto(multiUrl);

    const screen1 = page.locator('section.screen[data-screen-index="1"]');
    const screen2 = page.locator('section.screen[data-screen-index="2"]');
    const tab1 = page.locator('.screen-tab[data-screen-target="1"]');
    const tab2 = page.locator('.screen-tab[data-screen-target="2"]');
    const modelLayer = page.locator('[data-node-id="10:1"]');

    // 1. 初始态：屏 1 可见、屏 2 隐藏；屏切换按钮状态正确；GLB 动画进入 playing。
    await expect(screen1).toBeVisible();
    await expect(screen2).toBeHidden();
    await expect(tab1).toHaveAttribute('aria-pressed', 'true');
    await expect(tab2).toHaveAttribute('aria-pressed', 'false');
    await expect(modelLayer).toHaveAttribute('data-model-state', 'playing');

    // 确认屏 1 可见时 rAF 正在活跃推进。
    const rafStart = await page.evaluate(() => window.__rafCount);
    await page.waitForTimeout(200);
    const rafVisible = await page.evaluate(() => window.__rafCount);
    expect(rafVisible).toBeGreaterThan(rafStart + 2);

    // 2. 点击 .screen-tab 切到屏 2（竖屏 400×800）：比例按钮自动镜像为竖屏标签。
    await tab2.click();
    await expect(screen1).toBeHidden();
    await expect(screen2).toBeVisible();
    await expect(tab1).toHaveAttribute('aria-pressed', 'false');
    await expect(tab2).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-ratio="16:9"]')).toHaveText('9:16');
    await expect(page.locator('[data-ratio="21:9"]')).toHaveText('9:21');

    // 3. 比例切换按当前激活屏（竖屏 400×800）的设计尺寸重算：9:16 → 450×800。
    await page.locator('[data-ratio="16:9"]').click();
    const s2Canvas = await screen2.locator('.canvas').evaluate(el => ({
      width: el.offsetWidth,
      height: el.offsetHeight
    }));
    expect(s2Canvas).toEqual({ width: 450, height: 800 });

    // 4. 隐藏屏（屏 1）的 GLB 动画应完全暂停 rAF。
    await page.waitForTimeout(100);
    const rafHiddenBefore = await page.evaluate(() => window.__rafCount);
    await page.waitForTimeout(300);
    const rafHiddenAfter = await page.evaluate(() => window.__rafCount);
    expect(rafHiddenAfter - rafHiddenBefore).toBeLessThanOrEqual(1);

    // 5. 收起工具区后（无浮条），键盘 ArrowLeft 仍能切回屏 1，且比例按屏 1（横屏 800×600）16:9 重算为 1067×600。
    await page.locator('#rail-collapse').click();
    await expect(page.locator('#tool-rail')).toBeHidden();
    await expect(page.locator('.screen-switcher')).toHaveCount(0);

    await page.keyboard.press('ArrowLeft');
    await expect(screen1).toBeVisible();
    await expect(screen2).toBeHidden();
    const s1Canvas = await screen1.locator('.canvas').evaluate(el => ({
      width: Math.round(el.offsetWidth),
      height: Math.round(el.offsetHeight)
    }));
    expect(s1Canvas).toEqual({ width: 1067, height: 600 });

    // 切回屏 1 后 GLB 动画自动恢复 rAF。
    const rafResumedBefore = await page.evaluate(() => window.__rafCount);
    await page.waitForTimeout(200);
    const rafResumedAfter = await page.evaluate(() => window.__rafCount);
    expect(rafResumedAfter).toBeGreaterThan(rafResumedBefore + 2);

    // 键盘 ArrowRight 再次切到屏 2。
    await page.keyboard.press('ArrowRight');
    await expect(screen2).toBeVisible();
    await expect(screen1).toBeHidden();

    // 零外部 HTTP(S) 请求。
    expect(externalRequests).toEqual([]);
  });
});
