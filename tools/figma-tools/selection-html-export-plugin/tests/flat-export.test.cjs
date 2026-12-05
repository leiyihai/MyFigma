// #65 整块贴图层：生成器接缝（位图以素材注入，生成器仍是纯函数）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  flatLayer,
  layer,
  pngAsset,
  exportWith,
  tagOf
} = require('./fixtures.cjs');

test('整块贴图层渲染成位图层：data-flat 保留触发原因，子节点不再展开', () => {
  const child = layer({ id: '9:9', name: '不应出现在 DOM 里的子层' });
  const flat = flatLayer({ children: [child] });
  const { html, report } = exportWith({
    children: [flat],
    assets: [pngAsset('flat:1:5')]
  });

  const tag = tagOf(html, '1:5');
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
  const { html, report } = exportWith({ children: [layer()] });

  assert.doesNotMatch(html, /data-flat/);
  assert.doesNotMatch(html, /--asset-/);
  assert.doesNotMatch(html, /data:image/);
  assert.deepEqual(report.flatLayers, []);
  assert.equal(report.assets, 0);
  assert.equal(report.layers, 2);
});

test('同一张整块位图被多处引用时只内嵌一次', () => {
  const first = flatLayer({ id: '1:5', name: '面板 A', imageHash: 'flat:shared' });
  const second = flatLayer({ id: '1:6', name: '面板 B', imageHash: 'flat:shared', y: 140 });
  const { html, report } = exportWith({
    children: [first, second],
    assets: [pngAsset('flat:shared')]
  });

  assert.equal([...html.matchAll(/--asset-\d{2}:\s*url\(/g)].length, 1);
  assert.equal([...html.matchAll(/var\(--asset-01\)/g)].length, 2);
  assert.equal(report.assets, 1);
  assert.deepEqual(report.flatLayers.map(entry => entry.name), ['面板 A', '面板 B']);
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

  const stage = tagOf(html, '1:2');
  assert.match(stage, /class="stage stage-flat"/);
  assert.match(stage, /data-flat="1"/);
  assert.match(stage, /data-flat-reason="实例子树 512 个节点超过 400 阈值"/);
  assert.match(html, /background-image:var\(--asset-01\)/);
  assert.deepEqual(report.flatLayers, [{ name: '导出界面', reason: '实例子树 512 个节点超过 400 阈值' }]);
  assert.equal(report.layers, 1);
});

test('整块贴图位图缺失时只记缺项，图层与报告原因仍保留', () => {
  const { html, report } = exportWith({
    children: [flatLayer()],
    missingAssets: [{ hash: 'flat:1:5', name: '叠加面板', reason: '整块贴图导出失败：boom' }]
  });

  assert.match(tagOf(html, '1:5'), /data-flat="1"/);
  assert.doesNotMatch(html, /--asset-/);
  assert.doesNotMatch(html, /data:image/);
  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason: '图层混合模式「MULTIPLY」' }]);
  assert.deepEqual(report.missingAssets, [{ name: '叠加面板', reason: '整块贴图导出失败：boom' }]);
});

test('整块贴图的触发原因写进末尾元数据，图层名与原因都走转义', () => {
  const name = '叠加 <img src=x onerror="alert(1)">';
  const reason = '图层混合模式「MULTIPLY」 & <script>alert(2)</script>';
  const { html } = exportWith({
    children: [flatLayer({ name, flatReason: reason })],
    assets: [pngAsset('flat:1:5')]
  });

  const tag = tagOf(html, '1:5');
  assert.match(tag, /data-layer="叠加 &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;"/);
  assert.match(tag, /data-flat-reason="图层混合模式「MULTIPLY」 &amp; &lt;script&gt;alert\(2\)&lt;\/script&gt;"/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert\(2\)<\/script>/);

  const metadata = JSON.parse(html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(metadata.flatLayers, [{ name, reason }]);
});

test('整块贴图原因里的 #dom 粒度与近似底色说明原样写进报告与 data-flat-reason', () => {
  const reason =
    '图层混合模式「MULTIPLY」；#dom 祖先迫使以子树为单位贴图（面板 #dom 保持 DOM）；背景为近似色（图层自身不是不透明纯色，用 #336699 铺底）';
  const { html, report } = exportWith({
    children: [flatLayer({ id: '1:5', flatReason: reason })],
    assets: [pngAsset('flat:1:5')]
  });

  const tag = tagOf(html, '1:5');
  assert.ok(tag.includes(`data-flat-reason="${reason}"`), '原因要原样写进 data-flat-reason');
  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason }]);
});
