// #105 自动购买边框（布尔 SUBTRACT Alpha 蒙版 + COLOR_DODGE 径向高光）与联合回归 Chromium 像素测试。
// 验证：
// 1. 初始边框高光在蒙版环内按外部底图 color-dodge 混合，环内镂空与环外均零漏光；
// 2. 旋转 215:765「旋转点」后，高光沿边框移动且持续与外部底图混合、环外与孔内仍零漏光；
// 3. 更换外部边框底色后，蒙版内 color-dodge 动态重算；
// 4. UNION / INTERSECT / EXCLUDE 布尔蒙版均在 Chromium 像素级生效；
// 5. 同屏联合回归：宝箱光效（#103）+ 开奖门蒙版（#104）+ 自动购买边框（#105）+ 兼容缺项上报 + 零外链请求。
const { test, expect } = require('@playwright/test');
const { mkdtemp, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { generateExport } = require('../../dist/generator.cjs');
const { MASK_PATH } = require('../mask-fixture.cjs');

const META = {
  sourceName: '召唤秘阵',
  pageName: '主界面',
  exportedAt: '2026-04-20T00:00:00.000Z',
  promptVersion: 'v4'
};

function solid(r, g, b, opacity = 1) {
  return { type: 'SOLID', color: { r: r / 255, g: g / 255, b: b / 255 }, opacity };
}

function radialHighlight(r, g, b) {
  return {
    type: 'GRADIENT_RADIAL',
    gradientTransform: [[1, 0, 0], [0, 1, 0]],
    stops: [
      { position: 0, color: { r: r / 255, g: g / 255, b: b / 255, a: 1 } },
      { position: 1, color: { r: r / 255, g: g / 255, b: b / 255, a: 0 } }
    ],
    opacity: 1
  };
}

/** 按 stage 设计坐标从真实 Chromium 截图采样 RGB 像素。 */
async function sampleStagePixels(page, points) {
  const screenshot = await page.screenshot({ type: 'png' });
  const base64 = screenshot.toString('base64');
  return page.evaluate(async ({ data, coords }) => {
    const stage = document.querySelector('.stage');
    const rect = stage.getBoundingClientRect();
    const designW = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--design-width')) || 1280;
    const designH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--design-height')) || 720;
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

function expectRgbClose(actual, expected, label, tolerance = 5) {
  for (let i = 0; i < 3; i += 1) {
    expect(Math.abs(actual[i] - expected[i]), `${label} channel ${i}: got ${actual}, expected ${expected}`).toBeLessThanOrEqual(tolerance);
  }
}

/**
 * 构造真实几何比例的自动购买边框组（参考 probe2.json）：
 * - 外部底框 `176:9443` 位于 (660, 120)，581×465，底色 (90, 75, 55)；
 * - 布尔 SUBTRACT 蒙版 `216:11987`：外框 581×465 减去内孔 541×425 at (20, 20)，留出 20px 宽边框环；
 * - 旋转点 `215:765` 位于 (103, 45) 376×376（中心刚好与 581×465 边框中心 (291, 233) 对齐）；
 * - 两层径向渐变高光 `215:746` (-250, -180) 与 `215:766` (280, 220)，均为 COLOR_DODGE。
 */
function buildAutoBuyGroup(offsetX = 60, offsetY = 40) {
  const outerPath = 'M 0 0 L 581 0 L 581 465 L 0 465 Z';
  const innerPath = 'M 0 0 L 541 0 L 541 425 L 0 425 Z';
  return {
    id: '176:9443',
    name: '自动购买边框区',
    kind: 'FRAME',
    x: offsetX,
    y: offsetY,
    w: 581,
    h: 465,
    visible: true,
    fill: solid(90, 75, 55),
    children: [
      {
        id: '176:9444',
        name: '自动购买按钮',
        kind: 'VECTOR',
        x: 200,
        y: 380,
        w: 180,
        h: 44,
        visible: true,
        fill: solid(45, 130, 90),
        children: []
      },
      {
        id: '215:763',
        name: '自动购买边框特效遮罩',
        kind: 'GROUP',
        x: 0,
        y: 0,
        w: 581,
        h: 465,
        visible: true,
        fill: null,
        children: [
          {
            id: '216:11987',
            name: '范围',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 581,
            h: 465,
            visible: true,
            isMask: true,
            maskType: 'ALPHA',
            maskShape: {
              kind: 'boolean',
              operation: 'SUBTRACT',
              children: [
                { x: 0, y: 0, w: 581, h: 465, shape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: outerPath }] } },
                { x: 20, y: 20, w: 541, h: 425, shape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: innerPath }] } }
              ]
            },
            children: []
          },
          {
            id: '215:765',
            name: '旋转点',
            kind: 'FRAME',
            x: 102.5,
            y: 44.5,
            w: 376,
            h: 376,
            visible: true,
            fill: null,
            children: [
              {
                id: '215:746',
                name: 'Rectangle 5',
                kind: 'VECTOR',
                x: -250,
                y: -180,
                w: 376,
                h: 376,
                visible: true,
                blendMode: 'COLOR_DODGE',
                fill: radialHighlight(180, 160, 120),
                children: []
              },
              {
                id: '215:766',
                name: 'Rectangle 6',
                kind: 'VECTOR',
                x: 250,
                y: 180,
                w: 376,
                h: 376,
                visible: true,
                blendMode: 'COLOR_DODGE',
                fill: radialHighlight(180, 160, 120),
                children: []
              }
            ]
          }
        ]
      }
    ]
  };
}

let tmpDir = null;

test.beforeAll(async () => {
  tmpDir = await mkdtemp(path.join(tmpdir(), 'selection-html-autobuy-'));
});

test('自动购买边框：布尔 SUBTRACT 蒙版与 COLOR_DODGE 同时生效，转动旋转点零漏光且随底图重算', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const root = {
    id: '157:7632',
    name: '自动购买边框验收',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 720,
    h: 560,
    visible: true,
    fill: solid(25, 30, 45),
    children: [buildAutoBuyGroup(60, 40)]
  };
  const { html, report } = generateExport({ root, meta: META });
  expect(report.complete).toBe(true);
  const filePath = path.join(tmpDir, 'auto-buy.html');
  await writeFile(filePath, html, 'utf8');

  const externalRequests = [];
  page.on('request', req => {
    if (/^https?:/i.test(req.url())) externalRequests.push(req.url());
  });

  await page.goto(pathToFileURL(filePath).href);

  // 旋转点、两层光效、按钮均可独立定位，布尔蒙版自身不作为前景 DOM 出现。
  await expect(page.locator('[data-node-id="216:11987"]')).toHaveCount(0);
  await expect(page.locator('.layer-mask[data-mask-id="216:11987"][data-mask-op="SUBTRACT"][data-mask-blend="color-dodge"]')).toHaveCount(1);
  await expect(page.locator('[data-node-id="215:765"]')).toHaveCount(1);
  await expect(page.locator('[data-node-id="215:746"]')).toHaveCount(1);
  await expect(page.locator('[data-node-id="215:766"]')).toHaveCount(1);
  await expect(page.locator('[data-node-id="176:9444"]')).toHaveCount(1);

  // 坐标说明（边框区在 (60, 40)，外框 581×465，环宽 20px）：
  // - topLeftRing (70, 50)：左上边框环内，正好在 215:746 径向渐变中心附近 -> 必须明显被 color-dodge 提亮！
  // - topRightRing (630, 50)：右上边框环内，远离两层光效 -> 应为纯边框底色 (90, 75, 55)。
  // - innerHoleNearGlow (100, 80)：内孔区域（虽在 215:746 矩形内但被 SUBTRACT 挖空）-> 必须零漏光，纯边框底色 (90, 75, 55)。
  // - outerNearGlow (40, 30)：外框之外（虽在 215:746 矩形内但在外框外）-> 必须零漏光，纯 stage 底色 (25, 30, 45)。
  const initial = await sampleStagePixels(page, {
    topLeftRing: [70, 50],
    topRightRing: [630, 50],
    innerHoleNearGlow: [100, 80],
    outerNearGlow: [40, 30]
  });

  // color-dodge 提亮验证：R/G/B 均显著高于底色 (90, 75, 55)，且保持暖色比例（R > G > B）
  expect(initial.topLeftRing[0], `初始左上环应被 color-dodge 显著提亮，实际 ${initial.topLeftRing}`).toBeGreaterThan(170);
  expect(initial.topLeftRing[1]).toBeGreaterThan(130);
  expect(initial.topLeftRing[2]).toBeGreaterThan(80);
  expectRgbClose(initial.topRightRing, [90, 75, 55], '初始右上环无高光覆盖，应为纯底色');
  expectRgbClose(initial.innerHoleNearGlow, [90, 75, 55], '初始内孔被 SUBTRACT 挖空，不得漏光');
  expectRgbClose(initial.outerNearGlow, [25, 30, 45], '初始外框之外不得漏光');

  // 转动旋转点 90°：高光扫到右上与左下，左上恢复底色，内孔与外框外依然零漏光！
  await page.locator('[data-node-id="215:765"]').evaluate(el => {
    el.style.transform = 'rotate(90deg)';
  });
  const rotated = await sampleStagePixels(page, {
    topLeftRing: [70, 50],
    topRightRing: [630, 50],
    innerHoleNearRightGlow: [580, 90],
    outerNearRightGlow: [655, 50]
  });
  expectRgbClose(rotated.topLeftRing, [90, 75, 55], '旋转 90° 后左上环高光移走，应恢复纯底色');
  expect(rotated.topRightRing[0], `旋转 90° 后右上环应被 color-dodge 显著提亮，实际 ${rotated.topRightRing}`).toBeGreaterThan(150);
  expectRgbClose(rotated.innerHoleNearRightGlow, [90, 75, 55], '旋转后内孔仍不得漏光');
  expectRgbClose(rotated.outerNearRightGlow, [25, 30, 45], '旋转后外框之外仍不得漏光');

  // 更换外部边框底色为青蓝色 (30, 90, 120)：蒙版内 color-dodge 动态按新底图重算（蓝色通道反超红色通道）！
  await page.locator('[data-node-id="176:9443"]').evaluate(el => {
    el.style.backgroundColor = 'rgb(30, 90, 120)';
  });
  const recolored = await sampleStagePixels(page, {
    topRightRing: [630, 50],
    topLeftRing: [70, 50]
  });
  expectRgbClose(recolored.topLeftRing, [30, 90, 120], '无高光处直接变为新底色');
  // 新底色 B=120、高光自身 B=120：普通 alpha 混合绝不可能超过 120，只有 color-dodge 才会把 B 显著推高到 155+！
  expect(recolored.topRightRing[2], `换底后高光处 B 通道应被 color-dodge 推高超过底色与高光自身，实际 ${recolored.topRightRing}`).toBeGreaterThan(155);
  expect(recolored.topRightRing[2]).toBeGreaterThan(recolored.topRightRing[0] + 60);

  expect(externalRequests).toEqual([]);
});

test('UNION / INTERSECT / EXCLUDE 布尔 Alpha 蒙版在 Chromium 像素级准确裁切', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 400 });
  const rectA = 'M 0 0 L 80 0 L 80 80 L 0 80 Z';
  const rectB = 'M 0 0 L 80 0 L 80 80 L 0 80 Z';
  const makeBoolCase = (id, op, x) => ({
    id: `g:${id}`,
    name: op,
    kind: 'GROUP',
    x,
    y: 40,
    w: 120,
    h: 120,
    visible: true,
    fill: null,
    children: [
      {
        id: `m:${id}`,
        name: `${op}蒙版`,
        kind: 'VECTOR',
        x: 0,
        y: 0,
        w: 120,
        h: 120,
        visible: true,
        isMask: true,
        maskType: 'ALPHA',
        maskShape: {
          kind: 'boolean',
          operation: op,
          children: [
            { x: 0, y: 0, w: 80, h: 80, shape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: rectA }] } },
            { x: 40, y: 40, w: 80, h: 80, shape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: rectB }] } }
          ]
        },
        children: []
      },
      {
        id: `c:${id}`,
        name: `${op}内容`,
        kind: 'VECTOR',
        x: 0,
        y: 0,
        w: 120,
        h: 120,
        visible: true,
        fill: solid(0, 210, 120),
        children: []
      }
    ]
  });

  const root = {
    id: 'b:0',
    name: '布尔运算像素核对',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 500,
    h: 200,
    visible: true,
    fill: solid(20, 20, 30),
    children: [
      makeBoolCase('1', 'UNION', 20),
      makeBoolCase('2', 'INTERSECT', 180),
      makeBoolCase('3', 'EXCLUDE', 340)
    ]
  };
  const filePath = path.join(tmpDir, 'bool-ops.html');
  await writeFile(filePath, generateExport({ root, meta: META }).html, 'utf8');
  await page.goto(pathToFileURL(filePath).href);

  // 每组内：(20,20) 仅在 A 内，(60,60) 在 A∩B 内，(100,100) 仅在 B 内，(100,20) 在 A∪B 外。
  const px = await sampleStagePixels(page, {
    unionA: [20 + 20, 40 + 20],
    unionAB: [20 + 60, 40 + 60],
    unionB: [20 + 100, 40 + 100],
    unionOut: [20 + 100, 40 + 20],
    interA: [180 + 20, 40 + 20],
    interAB: [180 + 60, 40 + 60],
    interB: [180 + 100, 40 + 100],
    exclA: [340 + 20, 40 + 20],
    exclAB: [340 + 60, 40 + 60],
    exclB: [340 + 100, 40 + 100]
  });
  const fg = [0, 210, 120];
  const bg = [20, 20, 30];
  expectRgbClose(px.unionA, fg, 'UNION A');
  expectRgbClose(px.unionAB, fg, 'UNION A∩B');
  expectRgbClose(px.unionB, fg, 'UNION B');
  expectRgbClose(px.unionOut, bg, 'UNION 外');
  expectRgbClose(px.interA, bg, 'INTERSECT 仅 A 应裁掉');
  expectRgbClose(px.interAB, fg, 'INTERSECT A∩B 应保留');
  expectRgbClose(px.interB, bg, 'INTERSECT 仅 B 应裁掉');
  expectRgbClose(px.exclA, fg, 'EXCLUDE 仅 A 应保留');
  expectRgbClose(px.exclAB, bg, 'EXCLUDE A∩B 应挖空');
  expectRgbClose(px.exclB, fg, 'EXCLUDE 仅 B 应保留');
});

test('同屏联合回归：宝箱光效 + 开奖门 Alpha 蒙版 + 自动购买边框布尔蒙版与颜色减淡 + 兼容缺项上报', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  const root = {
    id: '157:7632',
    name: '召唤秘阵／开池前',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 1280,
    h: 720,
    visible: true,
    fill: solid(25, 30, 45),
    children: [
      // 1. 宝箱可领取（#103 COLOR_DODGE）
      {
        id: '157:7705',
        name: '可领取宝箱',
        kind: 'FRAME',
        x: 40,
        y: 40,
        w: 160,
        h: 160,
        visible: true,
        fill: null,
        children: [
          { id: 'I157:7705;200:4161', name: '箱体', kind: 'VECTOR', x: 0, y: 0, w: 160, h: 160, visible: true, fill: solid(102, 77, 51), children: [] },
          { id: 'I157:7705;200:4162;192:5417', name: '特效1', kind: 'VECTOR', x: 20, y: 20, w: 120, h: 120, visible: true, fill: solid(128, 128, 128), blendMode: 'COLOR_DODGE', children: [] }
        ]
      },
      // 2. 开奖动画门组（#104 矢量 Alpha 蒙版）
      {
        id: '218:12010',
        name: '开奖动画',
        kind: 'GROUP',
        x: 40,
        y: 240,
        w: 565.5,
        h: 448,
        visible: true,
        fill: null,
        children: [
          {
            id: '218:11990',
            name: 'Vector 2',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 565.5,
            h: 448,
            visible: true,
            isMask: true,
            maskType: 'ALPHA',
            maskShape: { kind: 'paths', paths: [{ windingRule: 'NONE', data: MASK_PATH }] },
            children: []
          },
          {
            id: '218:12009',
            name: '开启动画素材',
            kind: 'FRAME',
            x: 0,
            y: 0,
            w: 565.5,
            h: 448,
            visible: true,
            fill: null,
            children: [
              { id: '218:12636', name: '门左', kind: 'VECTOR', x: 0, y: 0, w: 280, h: 448, visible: true, fill: solid(30, 120, 220), children: [] },
              { id: '218:12634', name: '门右', kind: 'VECTOR', x: 285, y: 0, w: 280, h: 448, visible: true, fill: solid(220, 60, 60), children: [] }
            ]
          }
        ]
      },
      // 3. 自动购买边框（#105 布尔 SUBTRACT 蒙版 + COLOR_DODGE 旋转高光）
      buildAutoBuyGroup(660, 120),
      // 4. 带不兼容效果混合的普通层（如床币 DROP_SHADOW LINEAR_DODGE）
      {
        id: 'I157:7984;12:244',
        name: '床币',
        kind: 'VECTOR',
        x: 240,
        y: 40,
        w: 36,
        h: 36,
        visible: true,
        fill: solid(170, 150, 100),
        compatIssues: [{
          reason: '效果「DROP_SHADOW」的混合模式「LINEAR_DODGE」无法用 CSS 单独还原，已按普通混合渲染',
          feature: 'blend'
        }],
        children: []
      }
    ]
  };

  const { html, report } = generateExport({ root, meta: META });
  expect(report.complete).toBe(false);
  expect(report.issueCounts.compat).toBe(1);
  expect(report.compatIssues.map(i => i.id)).toEqual(['I157:7984;12:244']);
  expect(report.maskLayers.map(m => m.id)).toEqual(['218:11990', '216:11987']);
  expect(report.blendLayers.map(b => b.id)).toEqual(['I157:7705;200:4162;192:5417', '215:746', '215:766']);
  expect(report.flatLayers).toEqual([]);

  const filePath = path.join(tmpDir, 'combined-157-7632.html');
  await writeFile(filePath, html, 'utf8');

  const externalRequests = [];
  page.on('request', req => {
    if (/^https?:/i.test(req.url())) externalRequests.push(req.url());
  });
  await page.goto(pathToFileURL(filePath).href);

  // 元数据与报告口径一致。
  const metadata = await page.locator('#export-metadata').evaluate(el => JSON.parse(el.textContent));
  expect(metadata.complete).toBe(false);
  expect(metadata.maskLayers).toEqual(report.maskLayers);
  expect(metadata.blendLayers).toEqual(report.blendLayers);
  expect(metadata.compatIssues.length).toBe(1);

  // 1) 宝箱初始 color-dodge 生效，关掉透明度后回落到底色。
  const initPixels = await sampleStagePixels(page, {
    chestCenter: [120, 120],
    doorLeftInside: [160, 420],
    doorChamferOutside: [48, 248],
    borderTopLeft: [670, 130],
    borderInnerHole: [700, 160]
  });
  expectRgbClose(initPixels.chestCenter, [205, 155, 102], '宝箱初始 color-dodge');
  expectRgbClose(initPixels.doorLeftInside, [30, 120, 220], '左门蒙版内可见');
  expectRgbClose(initPixels.doorChamferOutside, [25, 30, 45], '门蒙版左上切角外裁掉');
  expect(initPixels.borderTopLeft[0], '自动购买边框左上环高光').toBeGreaterThan(170);
  expectRgbClose(initPixels.borderInnerHole, [90, 75, 55], '自动购买边框内孔零漏光');

  // 2) 同时操作三个动态层：宝箱光效透明、左门左移、边框旋转点旋转 90°。
  await page.locator('[data-node-id="I157:7705;200:4162;192:5417"]').evaluate(el => { el.style.opacity = '0'; });
  await page.locator('[data-node-id="218:12636"]').evaluate(el => { el.style.transform = 'translateX(-120px)'; });
  await page.locator('[data-node-id="215:765"]').evaluate(el => { el.style.transform = 'rotate(90deg)'; });

  const afterPixels = await sampleStagePixels(page, {
    chestCenter: [120, 120],
    doorLeftOutside: [20, 420],
    borderTopLeft: [670, 130],
    borderTopRight: [1230, 130]
  });
  expectRgbClose(afterPixels.chestCenter, [102, 77, 51], '宝箱光效透明后露出箱体');
  expectRgbClose(afterPixels.doorLeftOutside, [25, 30, 45], '左门移出蒙版外零像素');
  expectRgbClose(afterPixels.borderTopLeft, [90, 75, 55], '旋转后边框左上恢复底色');
  expect(afterPixels.borderTopRight[0], '旋转后边框右上被 color-dodge 提亮').toBeGreaterThan(150);

  expect(externalRequests).toEqual([]);
});
