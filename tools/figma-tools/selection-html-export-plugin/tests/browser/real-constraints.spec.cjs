// #68 约束重排：复刻真实设计稿的嵌套约束树，切比例后几何必须等于 Figma 改根节点尺寸的结果。
// 目标值来自 Figwright 读「测试页面」里 1280×720 / 1280×960 两个 frame 的真实数据。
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

function frame(id, name, x, y, w, h, ch, cv, children = []) {
  return { id, name, kind: 'FRAME', x, y, w, h, visible: true,
    fill: { type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.25, a: 0.5 } },
    constraintH: ch, constraintV: cv, children };
}

/** 复刻测试页 1280×720 的骨架（只保留验证嵌套递归必需的图层）。 */
function fixture() {
  return {
    id: 'root',
    name: '1280*720',
    kind: 'FRAME',
    x: 0, y: 0, w: 1280, h: 720, visible: true,
    fill: { type: 'SOLID', color: { r: 0.125, g: 0.125, b: 0.125 } },
    children: [
      frame('bg', '背景', 0, 0, 1280, 720, 'STRETCH', 'STRETCH'),
      frame('tree', '圣诞树奖励区', 192, 39, 736, 604, 'CENTER', 'CENTER', [
        frame('gift', '礼盒实例', 318, 75, 100, 108, 'MIN', 'MIN', [
          frame('gift-image', 'SCALE 图片', 0, 0, 100, 97, 'SCALE', 'SCALE')
        ])
      ]),
      frame('bottom', '底部场景装饰', 0, 551, 1280, 169, 'STRETCH', 'MAX', [
        { ...frame('flipped', '翻转装饰', 100, 0, 100, 100, 'MAX', 'MAX'),
          transform: [-1, 0, 0, 1, 200, 0] }
      ]),
      frame('right', '右侧功能区', 890, 77, 366, 617, 'MAX', 'STRETCH', [
        // 中奖动态：MIN/STRETCH，纵向跟着右侧功能区拉伸
        frame('win', '中奖动态', 0, 0, 366, 349, 'MIN', 'STRETCH', [
          // 公屏底板：STRETCH/STRETCH，纵向跟着中奖动态拉伸
          frame('board', '公屏底板', 0, 10, 366, 339, 'STRETCH', 'STRETCH')
        ]),
        // 开启礼盒：MAX/MAX，纵向跟着右侧功能区到底
        frame('open', '开启礼盒', 0, 383, 366, 234, 'MAX', 'MAX')
      ]),
      frame('nav', '左侧活动导航', 0, 0, 182, 720, 'MIN', 'STRETCH'),
      frame('hud', '顶部 HUD', 0, 0, 1280, 76, 'STRETCH', 'MIN')
    ]
  };
}

let exportUrl = null;

test.beforeAll(async () => {
  const html = generateExport({ root: fixture(), meta: META }).html;
  const directory = await mkdtemp(path.join(tmpdir(), 'selection-real-constraints-'));
  const file = path.join(directory, '真实约束-导出稿.html');
  await writeFile(file, html, 'utf8');
  exportUrl = pathToFileURL(file).href;
});

function geo(page, id) {
  return page.locator(`[data-node-id="${id}"]`).evaluate(node => ({
    x: node.offsetLeft, y: node.offsetTop, w: node.offsetWidth, h: node.offsetHeight
  }));
}

test('切到 4:3（1280×960）：嵌套 STRETCH 链逐层递归，与 Figma 真实结果一致', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1100 });
  await page.goto(exportUrl);

  await page.locator('[data-ratio="4:3"]').click();
  await expect(page.locator('[data-ratio="4:3"]')).toHaveAttribute('aria-pressed', 'true');

  // 根直接子层（Figma 真实值）
  expect(await geo(page, 'bg')).toEqual({ x: 0, y: 0, w: 1280, h: 960 });        // STRETCH/STRETCH
  expect(await geo(page, 'tree')).toEqual({ x: 192, y: 159, w: 736, h: 604 });  // CENTER/CENTER（y 39→159）
  expect(await geo(page, 'bottom')).toEqual({ x: 0, y: 791, w: 1280, h: 169 }); // STRETCH/MAX（y 551→791）
  expect(await geo(page, 'right')).toEqual({ x: 890, y: 77, w: 366, h: 857 });  // MAX/STRETCH（617→857）
  expect(await geo(page, 'nav')).toEqual({ x: 0, y: 0, w: 182, h: 960 });       // MIN/STRETCH（720→960）
  expect(await geo(page, 'hud')).toEqual({ x: 0, y: 0, w: 1280, h: 76 });       // STRETCH/MIN（高不变）

  // 实际生成的脚本必须保留翻转矩阵首项 -1，不能因模板转义错误解析成 0。
  const flip = await page.locator('[data-node-id="flipped"]').evaluate(node => {
    const matrix = new DOMMatrix(getComputedStyle(node).transform);
    return { a: matrix.a, d: matrix.d };
  });
  expect(flip).toEqual({ a: -1, d: 1 });

  // 祖先画布变高、CENTER 父层仅平移，深层 SCALE 图片必须保持原尺寸。
  expect(await geo(page, 'gift-image')).toEqual({ x: 0, y: 0, w: 100, h: 97 });

  // 右侧功能区里嵌套的 STRETCH 链（这是之前 bug 的重灾区）
  expect(await geo(page, 'win')).toEqual({ x: 0, y: 0, w: 366, h: 589 });       // MIN/STRETCH（349→589）
  expect(await geo(page, 'board')).toEqual({ x: 0, y: 10, w: 366, h: 579 });    // STRETCH/STRETCH（339→579）
  expect(await geo(page, 'open')).toEqual({ x: 0, y: 623, w: 366, h: 234 });    // MAX/MAX（y 383→623）
});

test('切回 16:9：所有图层几何完全还原', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1100 });
  await page.goto(exportUrl);

  const before = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-node-id]')).map(n => [
      n.getAttribute('data-node-id'), n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight,
      getComputedStyle(n).transform
    ].join('|'))
  );

  await page.locator('[data-ratio="4:3"]').click();
  await page.waitForTimeout(120);
  await page.locator('[data-ratio="4:3"]').click();
  await page.waitForTimeout(120);

  const after = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-node-id]')).map(n => [
      n.getAttribute('data-node-id'), n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight,
      getComputedStyle(n).transform
    ].join('|'))
  );

  expect(after).toEqual(before);
});
