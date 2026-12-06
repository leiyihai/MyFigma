// #63 图片素材内嵌：生成器接缝（纯函数，素材以 hash → base64 注入）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  generateExport,
  bytesToBase64,
  mimeTypeOf,
  planDownscale,
  MAX_IMAGE_DIMENSION
} = require('../dist/generator.cjs');

const META = {
  sourceName: '素材文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

// 一段可识别的假 PNG base64：生成器只拼字符串，不解码图片，因此内容不必真实。
const PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAAXNSR0IArs4c6QAAABZJREFUeJxjZGBgYGRgYGBkYGBgAAAJAAH/1kAAAAAASUVORK5CYII=';

function pngAsset(overrides = {}) {
  return {
    hash: 'img-a',
    mime: 'image/png',
    base64: PIXEL_PNG,
    width: 2,
    height: 1,
    sourceWidth: 2,
    sourceHeight: 1,
    ...overrides
  };
}

function imageRoot(children) {
  return {
    id: '1:2',
    name: '素材界面',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: null,
    children
  };
}

function imageNode(overrides = {}) {
  return {
    id: '1:3',
    name: '背景图',
    kind: 'IMAGE',
    x: 0,
    y: 0,
    w: 200,
    h: 100,
    visible: true,
    fill: null,
    imageHash: 'img-a',
    imageScaleMode: 'FILL',
    children: [],
    ...overrides
  };
}

function exportWith({ children, assets, missingAssets }) {
  return generateExport({ root: imageRoot(children), meta: META, assets, missingAssets });
}

/** 某个节点自己的元素（`class="layer"` 或 `class="stage"`）标签原文。 */
function layerTag(html, nodeId) {
  const match = html.match(new RegExp(`<div class="(?:layer|stage)"[^>]*data-node-id="${nodeId}"[^>]*>`));
  assert.ok(match, `找不到节点 ${nodeId} 的图层元素`);
  return match[0];
}

/** 某个节点下的全部填充元素（图片填充单独成层）。 */
function fillMarkupOf(html, nodeId) {
  const start = html.indexOf(layerTag(html, nodeId));
  assert.ok(start >= 0, `找不到节点 ${nodeId}`);
  const nextLayer = html.indexOf('<div class="layer"', start + 1);
  const chunk = html.slice(start, nextLayer === -1 ? undefined : nextLayer);
  return [...chunk.matchAll(/<div class="fill-image[^"]*"[^>]*>/g)].map(match => match[0]);
}

test('同一张图被多处引用时只声明一次，元素只引用变量', () => {
  const { html, report } = exportWith({
    children: [
      imageNode({ id: '1:3', name: '背景图', x: 0, y: 0, w: 200, h: 100 }),
      imageNode({ id: '1:4', name: '缩略图', x: 210, y: 0, w: 100, h: 100 })
    ],
    assets: [pngAsset()]
  });

  const declarations = [...html.matchAll(/--asset-\d{2}:\s*url\("data:image\/png;base64,[^"]+"\)/g)].map(match => match[0]);
  assert.equal(declarations.length, 1, '同一张图只能内嵌一次');
  assert.match(declarations[0], /^--asset-01:/);
  assert.equal(report.assets, 1, '素材数按真正内嵌的图片计');

  // 两个图层都通过变量引用同一张图，行内样式里不出现 base64。
  assert.equal([...html.matchAll(/var\(--asset-01\)/g)].length, 2);
  for (const id of ['1:3', '1:4']) {
    const fills = fillMarkupOf(html, id);
    assert.equal(fills.length, 1, `${id} 应该有一个图片填充层`);
    assert.match(fills[0], /background-image:var\(--asset-01\)/);
    assert.doesNotMatch(fills[0], /base64/);
  }
});

test('没有图片的界面不产生空的素材声明', () => {
  const { html, report } = exportWith({
    children: [
      { id: '1:3', name: '标题', kind: 'TEXT', x: 0, y: 0, w: 100, h: 40, visible: true, fill: null, children: [] }
    ]
  });

  assert.doesNotMatch(html, /--asset-/, '没有图片就不能出现素材变量');
  assert.doesNotMatch(html, /data:image/);
  assert.equal(report.assets, 0);
  assert.deepEqual(report.downscaled, []);
  assert.deepEqual(report.missingAssets, []);
});

test('FILL 与 FIT 分别换算成 cover／contain 居中，不写死图片像素', () => {
  const { html } = exportWith({
    children: [
      imageNode({ id: '1:3', name: '铺满', x: 0, y: 0, w: 200, h: 100, imageScaleMode: 'FILL' }),
      imageNode({ id: '1:4', name: '适应', x: 0, y: 120, w: 200, h: 100, imageScaleMode: 'FIT' })
    ],
    assets: [pngAsset()]
  });

  const fill = fillMarkupOf(html, '1:3')[0];
  assert.match(fill, /background-size:cover/);
  assert.match(fill, /background-position:center/);
  assert.match(fill, /background-repeat:no-repeat/);

  const fit = fillMarkupOf(html, '1:4')[0];
  assert.match(fit, /background-size:contain/);
  assert.match(fit, /background-position:center/);
  // 只有一张素材，FILL 与 FIT 共用同一个变量。
  assert.match(fill, /var\(--asset-01\)/);
  assert.match(fit, /var\(--asset-01\)/);
});

test('CROP 按 imageTransform 反算背景尺寸与偏移，只裁不拉伸', () => {
  const { html } = exportWith({
    children: [
      imageNode({
        id: '1:3',
        name: '裁切图',
        x: 0,
        y: 0,
        w: 400,
        h: 200,
        imageScaleMode: 'CROP',
        // 图层归一化坐标 → 图片归一化坐标：图片横向占 1/0.5 = 2 倍图层宽，从 25%／10% 处开始显示。
        imageTransform: [[0.5, 0, 0.25], [0, 0.5, 0.1]]
      })
    ],
    assets: [pngAsset({ width: 800, height: 400, sourceWidth: 800, sourceHeight: 400 })]
  });

  const fill = fillMarkupOf(html, '1:3')[0];
  // 普通图片填充用 px：拉伸时只改裁剪窗口，不拉伸图片本身。
  assert.match(fill, /background-size:800px 400px/, '图片按 1:1 原始像素显示，不做二次缩放');
  assert.match(fill, /background-position:-200px -40px/, '平移量 = -transform 平移 × 显示尺寸');
  assert.match(fill, /background-repeat:no-repeat/);
  // 背景尺寸与图片原始宽高比一致（800:400），说明没有被拉伸。
  const [, sizeWidth, sizeHeight] = fill.match(/background-size:(-?[\d.]+)px (-?[\d.]+)px/).map(Number);
  assert.equal(sizeWidth / sizeHeight, 800 / 400);
});

test('九宫格切片的图片用百分比，跟着切片一起缩放', () => {
  const { html } = exportWith({
    children: [
      imageNode({
        id: '1:3',
        name: '切片 2-2',
        x: 0,
        y: 0,
        w: 400,
        h: 200,
        imageScaleMode: 'CROP',
        nineSlice: true,
        imageTransform: [[0.5, 0, 0.25], [0, 0.5, 0.1]]
      })
    ],
    assets: [pngAsset({ width: 800, height: 400, sourceWidth: 800, sourceHeight: 400 })]
  });

  const fill = fillMarkupOf(html, '1:3')[0];
  // 400 宽的切片上图片占 200%（= 800px）；写成百分比后随切片同比缩放。
  assert.match(fill, /background-size:200% 200%/);
  assert.match(fill, /background-position:50% 20%/);
  const [, percentX, percentY] = fill.match(/background-size:(-?[\d.]+)% (-?[\d.]+)%/).map(Number);
  assert.equal((400 * percentX) / 100, 800);
  assert.equal((200 * percentY) / 100, 400);
});

test('CROP 的 imageTransform 带旋转时用矩阵内层还原，不靠背景尺寸硬拼', () => {
  const { html } = exportWith({
    children: [
      imageNode({
        id: '1:3',
        name: '旋转裁切',
        x: 0,
        y: 0,
        w: 200,
        h: 200,
        imageScaleMode: 'CROP',
        // 归一化空间里旋转 90°（图片 400×400、图层 200×200 时，像素空间是等比旋转、不拉伸）。
        imageTransform: [[0, -0.5, 0.5], [0.5, 0, 0.5]]
      })
    ],
    assets: [pngAsset({ width: 400, height: 400, sourceWidth: 400, sourceHeight: 400 })]
  });

  const wrapper = fillMarkupOf(html, '1:3')[0];
  assert.match(wrapper, /overflow:hidden/);
  const inner = html.match(/<div class="fill-image-source"[^>]*style="([^"]*)"/);
  assert.ok(inner, '旋转要用被裁切的内层图片元素');
  assert.match(inner[1], /transform:matrix\(0, -1, 1, 0, -200, 200\)/);
  assert.match(inner[1], /background-size:100% 100%/);
  // 矩阵两列长度相等 = 等比缩放，没有拉伸。
  const values = inner[1].match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
  assert.equal(Math.hypot(values[0], values[1]), Math.hypot(values[2], values[3]));
});

test('FILL 带 90° 旋转时内层等比、绕中心旋转后仍铺满画布', () => {
  const { html } = exportWith({
    children: [
      imageNode({
        id: '1:3',
        name: '旋转铺满',
        x: 0,
        y: 0,
        w: 200,
        h: 100,
        imageScaleMode: 'FILL',
        imageRotation: 90
      })
    ],
    assets: [pngAsset({ width: 4, height: 2, sourceWidth: 4, sourceHeight: 2 })]
  });

  const wrapper = fillMarkupOf(html, '1:3')[0];
  assert.match(wrapper, /overflow:hidden/);
  const inner = html.match(/<div class="fill-image-source"[^>]*style="([^"]*)"/);
  assert.ok(inner, '旋转要用内层元素');
  // 旋转后的图片是 2:4，铺满 200×100 需要放大 100 倍；内层保持 400×200（图片原始宽高比）。
  assert.match(inner[1], /left:-100px;top:-50px;width:400px;height:200px/);
  assert.match(inner[1], /transform:rotate\(-90deg\)/);
  assert.match(inner[1], /transform-origin:50% 50%/);
  assert.match(inner[1], /background-size:100% 100%/);
});

test('TILE 按原始像素 × scalingFactor 平铺，不随降采样缩小', () => {
  const { html } = exportWith({
    children: [
      imageNode({
        id: '1:3',
        name: '平铺图',
        x: 0,
        y: 0,
        w: 300,
        h: 200,
        imageScaleMode: 'TILE',
        imageScalingFactor: 0.5
      })
    ],
    // 内嵌的是 64×32，但原始像素是 128×64（模拟降采样过），平铺尺寸要按原始像素算。
    assets: [pngAsset({ width: 64, height: 32, sourceWidth: 128, sourceHeight: 64 })]
  });

  const fill = fillMarkupOf(html, '1:3')[0];
  assert.match(fill, /background-size:64px 32px/);
  assert.match(fill, /background-repeat:repeat/);
  assert.match(fill, /background-position:0 0/);
});

test('超过 4096 像素的图片在报告里记录降采样前后的尺寸', () => {
  const { html, report } = exportWith({
    children: [imageNode({ id: '1:3', name: '超大背景', w: 400, h: 200 })],
    assets: [
      pngAsset({
        hash: 'img-a',
        base64: 'AAAA',
        width: 4096,
        height: 2048,
        sourceWidth: 8192,
        sourceHeight: 4096
      })
    ]
  });

  assert.deepEqual(report.downscaled, [{ name: '超大背景', from: '8192×4096', to: '4096×2048' }]);
  // 内嵌的是降采样后的字节，不是原图。
  assert.match(html, /--asset-01: url\("data:image\/png;base64,AAAA"\)/);
  assert.equal(report.assets, 1);
});

test('单张素材缺失只记缺项，其余图片照常内嵌', () => {
  const { html, report } = exportWith({
    children: [
      imageNode({ id: '1:3', name: '缺图', x: 0, y: 0, w: 100, h: 100, imageHash: 'img-missing' }),
      imageNode({ id: '1:4', name: '正常图', x: 110, y: 0, w: 100, h: 100, imageHash: 'img-a' })
    ],
    assets: [pngAsset()],
    missingAssets: [{ hash: 'img-missing', name: '缺图', reason: '取图片字节失败：boom' }]
  });

  assert.equal(report.assets, 1);
  assert.deepEqual(report.missingAssets, [{ name: '缺图', reason: '取图片字节失败：boom' }]);
  assert.deepEqual(fillMarkupOf(html, '1:3'), [], '缺图的图层不写空背景');
  assert.equal(fillMarkupOf(html, '1:4').length, 1);
  assert.match(html, /var\(--asset-01\)/);
  // 缺项不占变量编号，也不产生空声明。
  assert.doesNotMatch(html, /--asset-02/);
});

test('行内样式只引用素材变量，长 base64 只出现在样式表顶部', () => {
  const longBase64 = 'A'.repeat(4096);
  const { html } = exportWith({
    children: [
      imageNode({ id: '1:3', name: '长图', w: 100, h: 100, imageScaleMode: 'FILL' }),
      imageNode({ id: '1:4', name: '长图 2', x: 120, w: 100, h: 100, imageScaleMode: 'CROP', imageTransform: [[0.5, 0, 0], [0, 0.5, 0]] })
    ],
    assets: [pngAsset({ base64: longBase64, width: 200, height: 200, sourceWidth: 200, sourceHeight: 200 })]
  });

  const styleSheetStart = html.indexOf('<style>');
  const styleSheetEnd = html.indexOf('</style>');
  const inlineStyles = [...html.matchAll(/<div [^>]*style="([^"]*)"/g)].map(match => match[1]);
  assert.ok(inlineStyles.length > 0);
  for (const style of inlineStyles) {
    assert.doesNotMatch(style, /base64/, '行内样式不能写 base64');
    assert.doesNotMatch(style, /data:image/, '行内样式不能写 data URI');
    assert.ok(style.length < 4096, '行内样式不该被长 base64 撑大');
  }
  // data URI 只在样式表里出现一次。
  const occurrences = [...html.matchAll(/data:image\/png;base64,/g)].map(match => match.index);
  assert.equal(occurrences.length, 1);
  assert.ok(occurrences[0] > styleSheetStart && occurrences[0] < styleSheetEnd);
});

test('同一张图在任何图层都不重复声明，报告素材数等于内嵌张数', () => {
  const { html, report } = exportWith({
    children: [
      imageNode({ id: '1:3', name: 'A', w: 100, h: 100, imageHash: 'img-a' }),
      imageNode({ id: '1:4', name: 'B', w: 100, h: 100, imageHash: 'img-b' }),
      imageNode({ id: '1:5', name: 'A 再用', w: 100, h: 100, imageHash: 'img-a' })
    ],
    assets: [
      pngAsset({ hash: 'img-a' }),
      pngAsset({ hash: 'img-b', base64: 'BBBB' })
    ]
  });

  assert.equal(report.assets, 2);
  assert.equal([...html.matchAll(/--asset-\d{2}:\s*url\(/g)].length, 2);
  // 变量按首次出现顺序编号：A → --asset-01，B → --asset-02。
  assert.match(html, /--asset-01: url\("data:image\/png;base64,iVBOR/);
  assert.match(html, /--asset-02: url\("data:image\/png;base64,BBBB"\)/);
  assert.match(fillMarkupOf(html, '1:5')[0], /var\(--asset-01\)/);
});

test('素材助手：降采样目标尺寸、MIME 嗅探与 base64 编码', () => {
  assert.equal(MAX_IMAGE_DIMENSION, 4096);
  assert.equal(planDownscale(1000, 800), null, '没超上限不需要降采样');
  assert.equal(planDownscale(0, 0), null, '尺寸未知时不做决定');
  assert.deepEqual(planDownscale(8192, 4096), { width: 4096, height: 2048 });
  assert.deepEqual(planDownscale(5000, 2500), { width: 4096, height: 2048 });
  assert.deepEqual(planDownscale(4096, 8192), { width: 2048, height: 4096 });
  assert.ok(planDownscale(4200, 8).width === 4096);

  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
  const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  assert.equal(mimeTypeOf(png), 'image/png');
  assert.equal(mimeTypeOf(jpeg), 'image/jpeg');
  assert.equal(mimeTypeOf(gif), 'image/gif');
  assert.equal(mimeTypeOf(webp), 'image/webp');
  assert.equal(mimeTypeOf(Uint8Array.from([1, 2, 3])), 'image/png');

  assert.equal(bytesToBase64(Uint8Array.from([])), '');
  assert.equal(bytesToBase64(Uint8Array.from([0x66])), 'Zg==');
  assert.equal(bytesToBase64(Uint8Array.from([0x66, 0x6f])), 'Zm8=');
  assert.equal(bytesToBase64(Uint8Array.from([0x66, 0x6f, 0x6f])), 'Zm9v');
  assert.equal(bytesToBase64(Uint8Array.from([0x66, 0x6f, 0x6f, 0x62])), 'Zm9vYg==');
  assert.equal(bytesToBase64(Uint8Array.from([0x66, 0x6f, 0x6f, 0x62, 0x61])), 'Zm9vYmE=');
  assert.equal(bytesToBase64(Uint8Array.from([0x66, 0x6f, 0x6f, 0x62, 0x61, 0x72])), 'Zm9vYmFy');
  assert.equal(bytesToBase64(png), Buffer.from(png).toString('base64'), '与 Node 的 base64 编码一致');
});


test('超过 CSS 声明上限的素材改走 JSON + Blob 运行时，样式表里不留会被浏览器丢弃的声明', () => {
  // Chromium 在 2MB 与 3MB 之间丢弃整个声明；这里用 1.6MB base64 触发分道。
  const huge = 'A'.repeat(1_600_000);
  const { html, report } = exportWith({
    children: [imageNode({ id: '1:3', name: '大背景', x: 0, y: 0, w: 400, h: 300 })],
    assets: [pngAsset({ hash: 'img-a', base64: huge })]
  });

  // 变量不再写进样式表，但元素仍然引用它。
  assert.doesNotMatch(html, /--asset-01: url\("data:image\/png;base64,A{100}/);
  assert.match(html, /var\(--asset-01\)/);

  // 改由 JSON 载荷 + 运行时拼 Blob URL 注入。
  assert.match(html, /<script type="application\/json" id="asset-payload">/);
  assert.match(html, /createObjectURL/);
  assert.match(html, /setProperty\(item\.variable/);

  // 素材照样算内嵌成功，报告计数不受影响。
  assert.equal(report.assets, 1);
  assert.equal(report.complete, true);
});

test('小于 CSS 声明上限的素材仍走样式表变量，不产生运行时载荷', () => {
  const { html } = exportWith({
    children: [imageNode({ id: '1:3', name: '小图', x: 0, y: 0, w: 200, h: 100 })],
    assets: [pngAsset()]
  });
  assert.match(html, /--asset-01: url\("data:image\/png;base64,/);
  assert.doesNotMatch(html, /id="asset-payload"/);
});