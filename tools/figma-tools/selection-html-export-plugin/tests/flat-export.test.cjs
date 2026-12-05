// #65 整块贴图层：生成器接缝（位图以素材注入，生成器仍是纯函数）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateExport } = require('../dist/generator.cjs');

const META = {
  sourceName: '贴图文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

// 生成器只拼 data URI，不解码图片，字节内容不必真实。
const PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3P9wAAAABJRU5ErkJggg==';

function pngAsset(hash, overrides = {}) {
  return {
    hash,
    mime: 'image/png',
    base64: PIXEL_PNG,
    width: 200,
    height: 100,
    sourceWidth: 200,
    sourceHeight: 100,
    ...overrides
  };
}

function root(children = [], overrides = {}) {
  return {
    id: '1:2',
    name: '贴图界面',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.12 } },
    children,
    ...overrides
  };
}

/** 一个已经被主线程判定为整块贴图的快照：默认对应一张 `flat:*` 的素材。 */
function flatNode(overrides = {}) {
  const id = overrides.id ?? '1:5';
  return {
    id,
    name: '叠加面板',
    kind: 'FLAT',
    x: 20,
    y: 20,
    w: 200,
    h: 100,
    visible: true,
    fill: null,
    fills: [],
    isFlat: true,
    flatReason: '图层混合模式「MULTIPLY」',
    imageHash: `flat:${id}`,
    imageScaleMode: 'FILL',
    children: [],
    ...overrides
  };
}

function normalNode(overrides = {}) {
  return {
    id: '1:3',
    name: '普通块',
    kind: 'VECTOR',
    x: 0,
    y: 0,
    w: 100,
    h: 40,
    visible: true,
    fill: null,
    children: [],
    ...overrides
  };
}

function exportWith({ children = [], rootOverrides = {}, assets = [], missingAssets = [] } = {}) {
  return generateExport({
    root: root(children, rootOverrides),
    meta: META,
    assets,
    missingAssets
  });
}

function flatTag(html, nodeId) {
  const match = html.match(new RegExp(`<div class="(?:layer|stage)[^"]*"[^>]*data-node-id="${nodeId}"[^>]*>`));
  assert.ok(match, `找不到节点 ${nodeId} 的图层元素`);
  return match[0];
}

test('整块贴图层渲染成位图层：data-flat 保留触发原因，子节点不再展开', () => {
  const child = normalNode({ id: '9:9', name: '不应出现在 DOM 里的子层' });
  const flat = flatNode({ children: [child] });
  const { html, report } = exportWith({
    children: [flat],
    assets: [pngAsset('flat:1:5')]
  });

  const tag = flatTag(html, '1:5');
  assert.match(tag, /class="layer layer-flat"/);
  assert.match(tag, /data-flat="1"/);
  assert.match(tag, /data-flat-reason="图层混合模式「MULTIPLY」"/);
  assert.match(tag, /left:20px;top:20px;width:200px;height:100px/);
  // 位图走 #63 的素材变量，行内不写 base64。
  assert.match(html, /--asset-01: url\("data:image\/png;base64,/);
  assert.match(html, /<div class="fill-image" aria-hidden="true"[^>]*background-image:var\(--asset-01\)/);
  assert.doesNotMatch(html, /9:9/, '整块贴图后子树不再展开成 DOM');

  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason: '图层混合模式「MULTIPLY」' }]);
  assert.equal(report.assets, 1);
  assert.equal(report.layers, 2, 'stage + 一个位图层');
});

test('没有触发整块贴图时不多出位图、不写 data-flat', () => {
  const { html, report } = exportWith({ children: [normalNode()] });

  assert.doesNotMatch(html, /data-flat/);
  assert.doesNotMatch(html, /--asset-/);
  assert.doesNotMatch(html, /data:image/);
  assert.deepEqual(report.flatLayers, []);
  assert.equal(report.assets, 0);
  assert.equal(report.layers, 2);
});

test('同一张整块位图被多处引用时只内嵌一次', () => {
  const first = flatNode({ id: '1:5', name: '面板 A', imageHash: 'flat:shared' });
  const second = flatNode({ id: '1:6', name: '面板 B', imageHash: 'flat:shared', y: 140 });
  const { html, report } = exportWith({
    children: [first, second],
    assets: [pngAsset('flat:shared')]
  });

  assert.equal([...html.matchAll(/--asset-\d{2}:\s*url\(/g)].length, 1);
  assert.equal([...html.matchAll(/var\(--asset-01\)/g)].length, 2);
  assert.equal(report.assets, 1);
  assert.deepEqual(report.flatLayers.map(layer => layer.name), ['面板 A', '面板 B']);
});

test('选区帧自身整块贴图时 stage 直接引用位图，不展开子层', () => {
  const { html, report } = exportWith({
    rootOverrides: {
      isFlat: true,
      flatReason: '实例子树 512 个节点超过 400 阈值',
      imageHash: 'flat:1:2',
      imageScaleMode: 'FILL'
    },
    assets: [pngAsset('flat:1:2', { width: 400, height: 300 })]
  });

  const stage = flatTag(html, '1:2');
  assert.match(stage, /class="stage stage-flat"/);
  assert.match(stage, /data-flat="1"/);
  assert.match(stage, /data-flat-reason="实例子树 512 个节点超过 400 阈值"/);
  assert.match(html, /background-image:var\(--asset-01\)/);
  assert.deepEqual(report.flatLayers, [{ name: '贴图界面', reason: '实例子树 512 个节点超过 400 阈值' }]);
  assert.equal(report.layers, 1);
});

test('整块贴图位图缺失时只记缺项，图层与报告原因仍保留', () => {
  const { html, report } = exportWith({
    children: [flatNode()],
    missingAssets: [{ hash: 'flat:1:5', name: '叠加面板', reason: '整块贴图导出失败：boom' }]
  });

  assert.match(flatTag(html, '1:5'), /data-flat="1"/);
  assert.doesNotMatch(html, /--asset-/);
  assert.doesNotMatch(html, /data:image/);
  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason: '图层混合模式「MULTIPLY」' }]);
  assert.deepEqual(report.missingAssets, [{ name: '叠加面板', reason: '整块贴图导出失败：boom' }]);
});

test('整块贴图的触发原因写进末尾元数据，图层名与原因都走转义', () => {
  const name = '叠加 <img src=x onerror="alert(1)">';
  const reason = '图层混合模式「MULTIPLY」 & <script>alert(2)</script>';
  const { html } = exportWith({
    children: [flatNode({ name, flatReason: reason })],
    assets: [pngAsset('flat:1:5')]
  });

  const tag = flatTag(html, '1:5');
  assert.match(tag, /data-layer="叠加 &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;"/);
  assert.match(tag, /data-flat-reason="图层混合模式「MULTIPLY」 &amp; &lt;script&gt;alert\(2\)&lt;\/script&gt;"/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert\(2\)<\/script>/);

  const metadata = JSON.parse(html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(metadata.flatLayers, [{ name, reason }]);
});
