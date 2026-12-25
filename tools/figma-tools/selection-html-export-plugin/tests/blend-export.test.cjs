// #103 混合模式在生成器接缝：支持的逐层写 mix-blend-mode，不支持的逐层记 compat 缺项。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  solid,
  layer,
  textLayer,
  exportWith,
  tagOf
} = require('./fixtures.cjs');

/** 导出稿末尾的元数据 JSON。 */
function metadataOf(html) {
  const match = html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/);
  assert.ok(match, '导出稿必须有末尾元数据');
  return JSON.parse(match[1]);
}

test('首批支持的混合模式在普通层与文本层写 mix-blend-mode，并进入 blendLayers 清单', () => {
  const dodge = layer({
    id: '10:1',
    name: '颜色减淡光效',
    blendMode: 'COLOR_DODGE',
    fill: solid(0.8, 0.5, 0.2)
  });
  const text = textLayer({
    id: '10:2',
    name: '屏幕标题',
    blendMode: 'SCREEN',
    fill: solid(0.1, 0.2, 0.3)
  });
  const linear = layer({ id: '10:3', name: '线性减淡', blendMode: 'LINEAR_DODGE', fill: solid(1, 1, 1) });
  const { html, report } = exportWith({ children: [dodge, text, linear] });

  assert.match(tagOf(html, '10:1'), /mix-blend-mode:color-dodge/);
  assert.match(tagOf(html, '10:1'), /data-blend="color-dodge"/);
  assert.match(tagOf(html, '10:2'), /mix-blend-mode:screen/);
  assert.match(tagOf(html, '10:2'), /data-blend="screen"/);
  assert.match(tagOf(html, '10:2'), /data-text="你好"/, '文本层仍是真实文本');
  assert.match(tagOf(html, '10:3'), /mix-blend-mode:plus-lighter/);
  assert.match(tagOf(html, '10:3'), /data-blend="plus-lighter"/);
  // 不因支持的混合模式整块贴图，也不往祖先或自己加 isolation。
  assert.doesNotMatch(html, /data-flat/);
  assert.doesNotMatch(html, /isolation\s*:/);

  assert.deepEqual(report.blendLayers, [
    { id: '10:1', name: '颜色减淡光效', mode: 'COLOR_DODGE', css: 'color-dodge' },
    { id: '10:2', name: '屏幕标题', mode: 'SCREEN', css: 'screen' },
    { id: '10:3', name: '线性减淡', mode: 'LINEAR_DODGE', css: 'plus-lighter' }
  ]);
  assert.deepEqual(report.compatIssues, []);
  assert.deepEqual(report.issues, []);
  assert.equal(report.complete, true);
  assert.equal(report.issueCounts.compat, 0);

  const metadata = metadataOf(html);
  assert.deepEqual(metadata.blendLayers, report.blendLayers);
  assert.deepEqual(metadata.compatIssues, []);
  assert.deepEqual(metadata.issues, []);
  assert.equal(metadata.complete, true);
});

test('不支持的图层混合模式保持 DOM 普通渲染，并按层记 compat 缺项（不自动整块贴图）', () => {
  const child = layer({ id: '11:2', name: '仍可独立定位的子层', fill: solid(0, 1, 0) });
  const leaf = layer({
    id: '11:1',
    name: '正片叠底',
    blendMode: 'MULTIPLY',
    fill: solid(1, 0, 0),
    children: [child]
  });
  const reason = '图层混合模式「MULTIPLY」暂不支持，已按普通混合渲染';
  const { html, report } = exportWith({ children: [leaf] });
  const tag = tagOf(html, '11:1');

  assert.doesNotMatch(tag, /mix-blend-mode/);
  assert.doesNotMatch(tag, /data-blend=/);
  assert.doesNotMatch(html, /data-flat/);
  assert.match(html, /data-node-id="11:2"/, '整块贴图不能吞掉原来的子层');

  assert.deepEqual(report.blendLayers, []);
  assert.deepEqual(report.compatIssues, [{ id: '11:1', name: '正片叠底', reason, kind: 'compat' }]);
  assert.deepEqual(report.issues, [{ kind: 'compat', name: '正片叠底', reason }]);
  assert.deepEqual(report.issueCounts, { asset: 0, node: 0, paint: 0, font: 0, compat: 1, model: 0 });
  assert.equal(report.complete, false);

  const metadata = metadataOf(html);
  assert.deepEqual(metadata.blendLayers, []);
  assert.deepEqual(metadata.compatIssues, report.compatIssues);
  assert.deepEqual(metadata.issues, report.issues);
  assert.deepEqual(metadata.issueCounts, report.issueCounts);
  assert.equal(metadata.complete, false);
});

test('隐藏层保留支持的混合样式，但不把它计入兼容缺项；隐藏祖先下的子层也算隐藏', () => {
  const hiddenGroup = layer({
    id: '12:1',
    name: '隐藏组',
    kind: 'GROUP',
    visible: false,
    children: [
      layer({ id: '12:2', name: '隐藏的不支持混合', blendMode: 'MULTIPLY', fill: solid(1, 0, 0) }),
      layer({ id: '12:3', name: '隐藏的屏幕光效', blendMode: 'SCREEN', fill: solid(0, 1, 1) }),
      layer({
        id: '12:4',
        name: '隐藏的效果兼容缺项',
        fill: solid(0, 0, 1),
        compatIssues: [{ reason: '效果「DROP_SHADOW」的混合模式「LINEAR_DODGE」无法用 CSS 单独还原，已按普通混合渲染', feature: 'blend' }]
      })
    ]
  });
  const visibleUnsupported = layer({ id: '12:5', name: '隐藏的直接不支持混合', blendMode: 'DARKEN', visible: false });

  const { html, report } = exportWith({ children: [hiddenGroup, visibleUnsupported] });

  assert.match(tagOf(html, '12:3'), /mix-blend-mode:screen/);
  assert.match(tagOf(html, '12:1'), /data-hidden="1"/);
  assert.doesNotMatch(tagOf(html, '12:2'), /mix-blend-mode/);
  assert.deepEqual(report.blendLayers, [
    { id: '12:3', name: '隐藏的屏幕光效', mode: 'SCREEN', css: 'screen' }
  ]);
  assert.deepEqual(report.compatIssues, [], '隐藏层（含隐藏祖先）不记缺项');
  assert.equal(report.complete, true);
  assert.deepEqual(report.issues, []);
});

test('主线程发现的每层兼容缺项（如效果 blendMode）经生成器逐层进入 compatIssues、issues 与元数据', () => {
  const reason = '效果「DROP_SHADOW」的混合模式「LINEAR_DODGE」无法用 CSS 单独还原，已按普通混合渲染';
  const coin = layer({
    id: '13:1',
    name: '床币',
    fill: solid(0.6, 0.6, 0.6),
    compatIssues: [{ reason, feature: 'blend' }]
  });
  const normal = layer({ id: '13:2', name: '普通底', fill: solid(0.1, 0.2, 0.3) });
  const { html, report } = exportWith({ children: [coin, normal] });

  assert.match(tagOf(html, '13:1'), /data-layer="床币"/, '不兼容的效果混合仍保留该层 DOM');
  assert.doesNotMatch(html, /data-flat/);
  assert.deepEqual(report.compatIssues, [{ id: '13:1', name: '床币', reason, kind: 'compat' }]);
  assert.deepEqual(report.issues, [{ kind: 'compat', name: '床币', reason }]);
  assert.equal(report.issueCounts.compat, 1);
  assert.equal(report.complete, false);
  assert.deepEqual(metadataOf(html).compatIssues, report.compatIssues);
});

test('同一个图层同时有可支持混合模式与其它兼容缺项时，两件事分别记录', () => {
  const reason = '效果「DROP_SHADOW」的混合模式「LINEAR_DODGE」无法用 CSS 单独还原，已按普通混合渲染';
  const light = layer({
    id: '14:1',
    name: '光效带投影',
    blendMode: 'COLOR_DODGE',
    fill: solid(0.8, 0.8, 0.8),
    compatIssues: [{ reason }]
  });
  const { html, report } = exportWith({ children: [light] });

  assert.match(tagOf(html, '14:1'), /mix-blend-mode:color-dodge/);
  assert.deepEqual(report.blendLayers, [
    { id: '14:1', name: '光效带投影', mode: 'COLOR_DODGE', css: 'color-dodge' }
  ]);
  assert.deepEqual(report.compatIssues, [{ id: '14:1', name: '光效带投影', reason, kind: 'compat' }]);
  assert.equal(report.complete, false);
});

test('兼容缺项不会顶替或改变旧的 issueCounts 分类，旧四类仍照常派生', () => {
  const bad = layer({
    id: '15:1',
    name: '旧式不支持混合',
    blendMode: 'OVERLAY',
    fill: solid(1, 0, 0),
    fillDegraded: '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色'
  });
  const { report } = exportWith({ children: [bad] });

  assert.equal(report.issueCounts.paint, 1);
  assert.equal(report.issueCounts.compat, 1);
  assert.deepEqual(report.issues.map(issue => issue.kind), ['paint', 'compat']);
  const counted = { asset: 0, node: 0, paint: 0, font: 0, compat: 0, model: 0 };
  for (const issue of report.issues) counted[issue.kind] += 1;
  assert.deepEqual(counted, report.issueCounts);
});

test('节点级 opacity（<1）写入普通层与文本层；NORMAL 容器写 isolation:isolate 而 PASS_THROUGH 不写', () => {
  const isoContainer = layer({
    id: '16:1',
    name: '隔离容器',
    kind: 'FRAME',
    blendMode: 'NORMAL',
    opacity: 0.75,
    children: [
      layer({ id: '16:2', name: '内部光效', blendMode: 'COLOR_DODGE', fill: solid(1, 0.8, 0.4) })
    ]
  });
  const passContainer = layer({
    id: '16:3',
    name: '穿透容器',
    kind: 'GROUP',
    blendMode: 'PASS_THROUGH',
    children: [
      layer({ id: '16:4', name: '穿透光效', blendMode: 'SCREEN', opacity: 0.5, fill: solid(0.5, 0.5, 1) })
    ]
  });
  const translucentText = textLayer({
    id: '16:5',
    name: '半透明文字',
    opacity: 0.4,
    fill: solid(1, 1, 1)
  });
  const opaqueLeaf = layer({
    id: '16:6',
    name: '普通叶子',
    blendMode: 'NORMAL',
    opacity: 1,
    fill: solid(0.2, 0.2, 0.2)
  });

  const { html, report } = exportWith({ children: [isoContainer, passContainer, translucentText, opaqueLeaf] });

  assert.match(tagOf(html, '16:1'), /isolation:isolate/);
  assert.match(tagOf(html, '16:1'), /opacity:0\.75/);
  assert.doesNotMatch(tagOf(html, '16:1'), /mix-blend-mode/);

  assert.doesNotMatch(tagOf(html, '16:3'), /isolation:isolate/);
  assert.doesNotMatch(tagOf(html, '16:3'), /opacity:/);
  assert.match(tagOf(html, '16:4'), /opacity:0\.5/);

  assert.match(tagOf(html, '16:5'), /opacity:0\.4/);

  assert.doesNotMatch(tagOf(html, '16:6'), /isolation:isolate/, '无子层的叶子节点不写 isolation');
  assert.doesNotMatch(tagOf(html, '16:6'), /opacity:/, 'opacity=1 不写');

  assert.equal(report.complete, true);
  assert.deepEqual(report.blendLayers.map(b => b.id), ['16:2', '16:4']);
  assert.deepEqual(report.compatIssues, []);
});
