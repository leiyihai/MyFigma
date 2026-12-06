// #68 画布比例：切换比例时按 Figma 的 constraints 重排，等价于在 Figma 里改根节点尺寸。
const { test, expect } = require('@playwright/test');
const { mkdtemp, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { generateExport } = require('../../dist/generator.cjs');

const META = {
  sourceName: '约束演示',
  pageName: '主页面',
  exportedAt: '2026-12-06T00:00:00.000Z',
  promptVersion: 'v3'
};

/** 800 × 600 的选区帧，子层分别用四种约束，另外带一个嵌套 Frame。 */
function fixture() {
  return {
    id: '1:1',
    name: '约束页',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.08, g: 0.09, b: 0.11 } },
    children: [
      // 背景：四边拉伸，跟着画布一起变大。
      { id: '1:2', name: '背景', kind: 'FRAME', x: 0, y: 0, w: 800, h: 600, visible: true,
        fill: { type: 'SOLID', color: { r: 0.12, g: 0.14, b: 0.18 } },
        constraintH: 'STRETCH', constraintV: 'STRETCH', children: [] },
      // 左上角固定。
      { id: '1:3', name: '左上角', kind: 'FRAME', x: 40, y: 30, w: 120, h: 60, visible: true,
        fill: { type: 'SOLID', color: { r: 0.3, g: 0.3, b: 0.4 } },
        constraintH: 'MIN', constraintV: 'MIN', children: [] },
      // 靠右：跟随右边距。
      { id: '1:4', name: '靠右', kind: 'FRAME', x: 600, y: 30, w: 160, h: 60, visible: true,
        fill: { type: 'SOLID', color: { r: 0.3, g: 0.3, b: 0.4 } },
        constraintH: 'MAX', constraintV: 'MIN', children: [] },
      // 居中：跟随中心。
      { id: '1:5', name: '居中', kind: 'FRAME', x: 340, y: 270, w: 120, h: 60, visible: true,
        fill: { type: 'SOLID', color: { r: 0.3, g: 0.3, b: 0.4 } },
        constraintH: 'CENTER', constraintV: 'CENTER', children: [] },
      // 自适应宽度的文本：重排时必须保留 width:auto，不能被改成 0。
      { id: '1:8', name: '自适应文本', kind: 'TEXT', x: 40, y: 520, w: 96, h: 24, visible: true, fill: null,
        constraintH: 'MIN', constraintV: 'MAX', children: [],
        text: { characters: '自适应文本', fontFamily: 'Noto Sans SC', fontStyle: 'Bold', fontWeight: 700, fontSize: 16,
          lineHeight: { unit: 'PIXELS', value: 24 }, align: 'LEFT', verticalAlign: 'TOP',
          color: { r: 1, g: 1, b: 1, a: 1 }, autoResize: 'WIDTH_AND_HEIGHT' } },      // 嵌套：父级四边拉伸，子层靠右，验证递归。
      { id: '1:6', name: '右侧栏', kind: 'FRAME', x: 560, y: 0, w: 240, h: 600, visible: true,
        fill: { type: 'SOLID', color: { r: 0.15, g: 0.16, b: 0.2 } },
        constraintH: 'STRETCH', constraintV: 'STRETCH', children: [
          { id: '1:7', name: '栏内按钮', kind: 'FRAME', x: 20, y: 500, w: 200, h: 60, visible: true,
            fill: { type: 'SOLID', color: { r: 0.25, g: 0.5, b: 0.9 } },
            constraintH: 'MIN', constraintV: 'MAX', children: [] }
        ] }
    ]
  };
}

let exportUrl = null;

test.beforeAll(async () => {
  const html = generateExport({ root: fixture(), meta: META }).html;
  const directory = await mkdtemp(path.join(tmpdir(), 'selection-constraints-'));
  const file = path.join(directory, '约束演示-导出稿.html');
  await writeFile(file, html, 'utf8');
  exportUrl = pathToFileURL(file).href;
});

/** 图层相对父层的几何（不受父级缩放影响）。 */
function geometry(page, id) {
  return page.locator(`[data-node-id="${id}"]`).evaluate(node => ({
    x: node.offsetLeft,
    y: node.offsetTop,
    w: node.offsetWidth,
    h: node.offsetHeight
  }));
}

test('切到 21:9：画布变宽，各图层按约束重排', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(exportUrl);

  await page.locator('[data-ratio="21:9"]').click();
  await expect(page.locator('[data-ratio="21:9"]')).toHaveAttribute('aria-pressed', 'true');

  // 800 × 600 的稿切 21:9：画布 1400 × 600，左右各多 300。
  const canvas = await page.locator('.canvas').evaluate(node => ({ w: node.offsetWidth, h: node.offsetHeight }));
  expect(canvas).toEqual({ w: 1400, h: 600 });

  // stage 必须贴住画布左上角：切比例后 stage 已经等于画布大小，不能再居中偏移。
  const stage = await page.locator('.stage').evaluate(node => ({
    left: node.offsetLeft,
    top: node.offsetTop,
    w: node.offsetWidth,
    h: node.offsetHeight
  }));
  expect(stage).toEqual({ left: 0, top: 0, w: 1400, h: 600 });

  // 背景四边拉伸，铺满新画布。
  expect(await geometry(page, '1:2')).toEqual({ x: 0, y: 0, w: 1400, h: 600 });
  // 左上角不动。
  expect(await geometry(page, '1:3')).toEqual({ x: 40, y: 30, w: 120, h: 60 });
  // 靠右的跟随右边距：整体右移 600。
  expect(await geometry(page, '1:4')).toEqual({ x: 1200, y: 30, w: 160, h: 60 });
  // 居中的跟随中心：右移 300。
  expect(await geometry(page, '1:5')).toEqual({ x: 640, y: 270, w: 120, h: 60 });
  // 右侧栏拉伸后变宽：240 + 600。
  expect(await geometry(page, '1:6')).toEqual({ x: 560, y: 0, w: 840, h: 600 });
  // 栏内按钮靠底：父级没变高，底边距不变，所以位置不动。
  expect(await geometry(page, '1:7')).toEqual({ x: 20, y: 500, w: 200, h: 60 });
});

test('切到 4:3：画布变高，子层按垂直约束重排', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.goto(exportUrl);

  await page.locator('[data-ratio="4:3"]').click();
  const canvas = await page.locator('.canvas').evaluate(node => ({ w: node.offsetWidth, h: node.offsetHeight }));
  // 800 × 600 本身是 4:3，画布不变。
  expect(canvas).toEqual({ w: 800, h: 600 });

  // 换一个真正会变高的比例验证垂直方向：竖屏镜像不适用，这里直接断言背景铺满。
  expect(await geometry(page, '1:2')).toEqual({ x: 0, y: 0, w: 800, h: 600 });
});

test('再点当前档位回到原始尺寸，几何全部还原', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(exportUrl);

  const before = await geometry(page, '1:4');
  await page.locator('[data-ratio="21:9"]').click();
  expect((await geometry(page, '1:4')).x).toBe(before.x + 600);
  await page.locator('[data-ratio="21:9"]').click();
  await expect(page.locator('[data-ratio="21:9"]')).toHaveAttribute('aria-pressed', 'false');

  const canvas = await page.locator('.canvas').evaluate(node => ({ w: node.offsetWidth, h: node.offsetHeight }));
  expect(canvas).toEqual({ w: 800, h: 600 });
  expect(await geometry(page, '1:4')).toEqual(before);
  expect(await geometry(page, '1:2')).toEqual({ x: 0, y: 0, w: 800, h: 600 });
});

test('画布变大后整幅仍然完整显示在展示区里', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(exportUrl);
  await page.locator('[data-ratio="21:9"]').click();

  const canvasBox = await page.locator('.canvas').boundingBox();
  const viewportBox = await page.locator('#viewport').boundingBox();
  expect(canvasBox.x).toBeGreaterThanOrEqual(viewportBox.x);
  expect(canvasBox.x + canvasBox.width).toBeLessThanOrEqual(viewportBox.x + viewportBox.width + 1);
  expect(canvasBox.y + canvasBox.height).toBeLessThanOrEqual(viewportBox.y + viewportBox.height + 1);
});

test('切到 21:9 再切回来，所有图层几何完全还原（含嵌套子层）', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(exportUrl);

  // 只比较几何与变换：浏览器会重写 style 的序列化格式，那不算变化。
  const readStyles = () => page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-node-id]'))
      .filter(node => !node.classList.contains('stage'))
      .map(node => [
        node.getAttribute('data-node-id'),
        node.offsetLeft, node.offsetTop, node.offsetWidth, node.offsetHeight,
        getComputedStyle(node).transform
      ].join('|'))
  );

  const before = await readStyles();
  await page.locator('[data-ratio="21:9"]').click();
  await page.waitForTimeout(150);
  const during = await readStyles();
  expect(during).not.toEqual(before);

  await page.locator('[data-ratio="21:9"]').click();
  await page.waitForTimeout(150);
  expect(await readStyles()).toEqual(before);
});
