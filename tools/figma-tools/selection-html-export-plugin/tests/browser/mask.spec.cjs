// #104 矢量 Alpha 蒙版：真实导出 HTML 的 Chromium 像素回归。
// 验证初始渲染、左右门独立移动后的蒙版裁切、同级作用域、普通父级 clipsContent 裁剪与零外部请求。
const { test, expect } = require('@playwright/test');
const { mkdtemp, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openPanel, postToUI } = require('./panel.cjs');
const { generateExport } = require('../../dist/generator.cjs');
const { PIXEL_COLORS, maskRoot, maskMeta } = require('../mask-fixture.cjs');

/**
 * 从真实截图中按 stage 设计坐标采样 RGB（兼容画布等比缩放与 deviceScaleFactor=1）。
 * 直接采样 Chromium 合成后的屏幕像素，确保 mask-image 与 overflow:hidden 的真实视觉生效。
 */
async function sampleStagePixels(page, points) {
  const screenshot = await page.screenshot({ type: 'png' });
  const base64 = screenshot.toString('base64');
  return page.evaluate(async ({ data, coords }) => {
    const stage = document.querySelector('.stage');
    const rect = stage.getBoundingClientRect();
    const designW = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--design-width')) || 800;
    const designH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--design-height')) || 600;
    const scaleX = rect.width / designW;
    const scaleY = rect.height / designH;

    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = 'data:image/png;base64,' + data;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);

    const out = {};
    for (const [label, [sx, sy]] of Object.entries(coords)) {
      const px = Math.round(rect.left + sx * scaleX);
      const py = Math.round(rect.top + sy * scaleY);
      const pixel = ctx.getImageData(px, py, 1, 1).data;
      out[label] = [pixel[0], pixel[1], pixel[2]];
    }
    return out;
  }, { data: base64, coords: points });
}

function expectRgbClose(actual, expected, label) {
  for (let i = 0; i < 3; i += 1) {
    expect(Math.abs(actual[i] - expected[i]), `${label} channel ${i}: got ${actual}, expected ${expected}`).toBeLessThanOrEqual(4);
  }
}

let directory = null;
let exportPath = null;
let scopePath = null;

test.beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'selection-html-mask-'));

  exportPath = path.join(directory, '开奖动画-导出稿.html');
  const generated = generateExport({ root: maskRoot(), meta: maskMeta() });
  await writeFile(exportPath, generated.html, 'utf8');

  // 额外构造同级作用域夹具：前序兄弟不受蒙版裁切，后续兄弟受蒙版裁切。
  const scopeRoot = {
    id: '2:0',
    name: '同级作用域',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: { type: 'SOLID', color: { r: 10 / 255, g: 20 / 255, b: 30 / 255 } },
    children: [
      {
        id: '2:1',
        name: '前序背景',
        kind: 'VECTOR',
        x: 20,
        y: 20,
        w: 300,
        h: 200,
        visible: true,
        fill: { type: 'SOLID', color: { r: 120 / 255, g: 40 / 255, b: 180 / 255 } },
        children: []
      },
      {
        id: '2:2',
        name: '方形蒙版',
        kind: 'VECTOR',
        x: 100,
        y: 60,
        w: 120,
        h: 100,
        visible: true,
        fill: { type: 'SOLID', color: { r: 1, g: 1, b: 1 } },
        isMask: true,
        maskType: 'ALPHA',
        maskShape: {
          kind: 'paths',
          paths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 120 0 L 120 100 L 0 100 Z' }]
        },
        children: []
      },
      {
        id: '2:3',
        name: '被蒙版覆盖的后续兄弟',
        kind: 'VECTOR',
        x: 20,
        y: 20,
        w: 300,
        h: 200,
        visible: true,
        fill: { type: 'SOLID', color: { r: 0, g: 200 / 255, b: 120 / 255 } },
        children: []
      }
    ]
  };
  scopePath = path.join(directory, '同级作用域-导出稿.html');
  await writeFile(scopePath, generateExport({ root: scopeRoot, meta: maskMeta() }).html, 'utf8');
});

test('初始画面、独立移动左右门与普通父级 clipsContent 裁剪均按真实像素生效，且零外部请求', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const requests = [];
  page.on('request', request => requests.push(request.url()));

  await page.goto(pathToFileURL(exportPath).href);
  for (const url of requests) {
    expect(url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')).toBe(true);
  }

  // 结构核对：蒙版不作为前景 data-node-id 出现，左右门独立可寻址，无整块贴图、无自动动画。
  await expect(page.locator('[data-node-id="218:11990"]')).toHaveCount(0);
  await expect(page.locator('.layer-mask[data-mask-id="218:11990"]')).toHaveCount(1);
  await expect(page.locator('[data-node-id="218:12636"]')).toHaveCount(1);
  await expect(page.locator('[data-node-id="218:12634"]')).toHaveCount(1);
  await expect(page.locator('[data-flat="1"]')).toHaveCount(0);

  // 1. 初始画面：
  // - (72, 72) 是 group 内 (12, 12)，位于左门范围内但在蒙版左上切角外 -> 必须是底色，不是蓝色也不是蒙版白色。
  // - (160, 260) 蒙版内左门 -> 蓝色。
  // - (339, 260) 蒙版内中心蜂巢 -> 黄色。
  // - (460, 260) 蒙版内右门 -> 红色。
  // - (740, 60) 普通 clipsContent 容器内子层 -> 绿色。
  // - (780, 60) 普通 clipsContent 容器外溢出区域 -> 底色。
  const initial = await sampleStagePixels(page, {
    chamferOutside: [72, 72],
    leftInside: [160, 260],
    hiveCenter: [339, 260],
    rightInside: [460, 260],
    clipInside: [740, 60],
    clipOutside: [780, 60]
  });
  expectRgbClose(initial.chamferOutside, PIXEL_COLORS.background, '初始左上切角外应被蒙版裁掉');
  expectRgbClose(initial.leftInside, PIXEL_COLORS.left, '初始蒙版内左门应可见且不被白色蒙版盖住');
  expectRgbClose(initial.hiveCenter, PIXEL_COLORS.hive, '初始中心蜂巢应按图层顺序可见');
  expectRgbClose(initial.rightInside, PIXEL_COLORS.right, '初始蒙版内右门应可见');
  expectRgbClose(initial.clipInside, PIXEL_COLORS.clipChild, '普通 clipsContent 容器内子层应可见');
  expectRgbClose(initial.clipOutside, PIXEL_COLORS.background, '普通 clipsContent 容器外溢出部分应被裁剪');

  // 2. 独立移动左门向左 180px：蒙版外 (20, 260) 无左门像素，蒙版内 (100, 260) 仍可见，原位 (200, 260) 露出底色，右门不动。
  await page.locator('[data-node-id="218:12636"]').evaluate(el => {
    el.style.transform = 'translateX(-180px)';
  });
  const afterLeftMove = await sampleStagePixels(page, {
    leftOutsideMask: [20, 260],
    leftStillInsideMask: [100, 260],
    leftVacated: [200, 260],
    rightUnchanged: [460, 260]
  });
  expectRgbClose(afterLeftMove.leftOutsideMask, PIXEL_COLORS.background, '左门移出蒙版外不得出现像素');
  expectRgbClose(afterLeftMove.leftStillInsideMask, PIXEL_COLORS.left, '左门仍在蒙版内的部分应可见');
  expectRgbClose(afterLeftMove.leftVacated, PIXEL_COLORS.background, '左门移走后原位应露出底色');
  expectRgbClose(afterLeftMove.rightUnchanged, PIXEL_COLORS.right, '仅移动左门时右门应保持原位');

  // 3. 独立移动右门向右 180px：蒙版外 (650, 260) 无右门像素，蒙版内 (580, 260) 仍可见，原位 (460, 260) 露出底色。
  await page.locator('[data-node-id="218:12634"]').evaluate(el => {
    el.style.transform = 'translateX(180px)';
  });
  const afterRightMove = await sampleStagePixels(page, {
    rightOutsideMask: [650, 260],
    rightStillInsideMask: [580, 260],
    rightVacated: [460, 260]
  });
  expectRgbClose(afterRightMove.rightOutsideMask, PIXEL_COLORS.background, '右门移出蒙版外不得出现像素');
  expectRgbClose(afterRightMove.rightStillInsideMask, PIXEL_COLORS.right, '右门仍在蒙版内的部分应可见');
  expectRgbClose(afterRightMove.rightVacated, PIXEL_COLORS.background, '右门移走后原位应露出底色');
});

test('同级作用域：蒙版前的兄弟不被裁切，蒙版后的兄弟仅在蒙版内可见', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.goto(pathToFileURL(scopePath).href);

  const pixels = await sampleStagePixels(page, {
    beforeMaskOutside: [40, 40],
    insideMask: [150, 100],
    afterMaskOutside: [260, 100]
  });
  expectRgbClose(pixels.beforeMaskOutside, [120, 40, 180], '蒙版前的兄弟在蒙版外仍完整显示');
  expectRgbClose(pixels.insideMask, [0, 200, 120], '蒙版后的兄弟在蒙版内覆盖前序兄弟');
  expectRgbClose(pixels.afterMaskOutside, [120, 40, 180], '蒙版后的兄弟在蒙版外被裁掉，露出前序兄弟');
});

test.describe('面板兼容缺项回报', () => {
  test.use({ viewport: { width: 360, height: 620 } });

  test('主线程发来 compatIssues 时，面板标为有缺项并在状态栏提示兼容缺项', async ({ page }) => {
    await openPanel(page);
    await postToUI(page, {
      type: 'selection',
      state: 'ready',
      frame: { id: '157:7632', name: '召唤秘阵／开池前', width: 800, height: 600 }
    });
    await page.locator('#run-export').click();
    await postToUI(page, {
      type: 'snapshot',
      root: maskRoot(),
      meta: maskMeta(),
      compatIssues: [
        { id: '216:11987', name: '范围', reason: '布尔组合蒙版（SUBTRACT）暂不支持，已降级处理', kind: 'compat', feature: 'mask' }
      ]
    });
    await postToUI(page, { type: 'assets-done', missing: [] });

    await expect(page.locator('#result')).toBeVisible();
    await expect(page.locator('#report-completeness')).toContainText('有缺项导出');
    await expect(page.locator('#report-details')).not.toHaveAttribute('open', '');
    await page.locator('#report-details > summary').click();
    await expect(page.locator('#report-missing-row')).toBeVisible();
    await expect(page.locator('#report-missing')).toContainText('范围');
    await expect(page.locator('#status')).toContainText('1 项兼容缺项');
  });
});
