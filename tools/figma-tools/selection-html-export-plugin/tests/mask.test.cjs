// #104 矢量 Alpha 蒙版：生成器接缝测试。
// 验证快照里的矢量 Alpha 蒙版如何生成静态 mask wrapper、SVG data URI、兄弟作用域与报告元数据。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateExport } = require('../dist/generator.cjs');
const { MASK_PATH, GEOMETRY, maskRoot, maskMeta } = require('./mask-fixture.cjs');

test('矢量 Alpha 蒙版包住后续同级：SVG data URI 放进 :root，蒙版自身不画成前景', () => {
  const { html, report } = generateExport({ root: maskRoot(), meta: maskMeta() });

  // 蒙版自身不能作为前景图层渲染（避免白色轮廓把门盖住）。
  assert.doesNotMatch(html, /data-node-id="218:11990"/, '蒙版节点不应以普通 data-node-id 前景图层出现');
  assert.match(html, /class="layer-mask"[^>]*data-mask-id="218:11990"/, '静态蒙版容器应带 data-mask-id');
  assert.match(html, /data-mask-layer="Vector 2"/);
  assert.match(html, /data-mask-type="ALPHA"/);

  // SVG 蒙版变量声明在 :root 里，行内样式只引用变量且含 -webkit- 前缀与 alpha 模式。
  assert.match(html, /--mask-01:\s*url\("data:image\/svg\+xml,/);
  assert.match(html, /mask-image:var\(--mask-01\)/);
  assert.match(html, /-webkit-mask-image:var\(--mask-01\)/);
  assert.match(html, /mask-mode:alpha/);
  assert.match(html, /mask-repeat:no-repeat/);
  assert.doesNotMatch(html, /style="[^"]*base64/);

  // SVG 内容包含原路径并把 windingRule: NONE 映射为合法 SVG fill-rule="nonzero"。
  const decl = html.match(/--mask-01:\s*url\("data:image\/svg\+xml,([^"]+)"\)/);
  assert.ok(decl, '应在样式表找到 --mask-01 声明');
  const svg = decodeURIComponent(decl[1]);
  assert.ok(svg.includes(MASK_PATH), 'SVG 应包含原矢量路径');
  assert.match(svg, /fill="#fff"/);
  assert.match(svg, /fill-rule="nonzero"/);

  // 左右门与开启动画素材保持独立 DOM 与源节点 ID，不整块贴图，也不自动编排动画。
  assert.match(html, /data-node-id="218:12009"[^>]*left:-10\.8px;top:-13\.02px/);
  assert.match(html, /data-node-id="218:12636"/);
  assert.match(html, /data-node-id="218:12634"/);
  assert.match(html, /data-node-id="218:12011"/);
  assert.doesNotMatch(html, /data-flat="1"/);
  assert.doesNotMatch(html, /@keyframes/);

  // 报告与末尾元数据记录已保留的蒙版。
  assert.equal(report.complete, true);
  assert.deepEqual(report.maskLayers, [{ id: '218:11990', name: 'Vector 2', maskType: 'ALPHA' }]);
  const metaMatch = html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/);
  assert.ok(metaMatch);
  const metadata = JSON.parse(metaMatch[1]);
  assert.deepEqual(metadata.maskLayers, [{ id: '218:11990', name: 'Vector 2', maskType: 'ALPHA' }]);
});

test('蒙版只作用于同一父级内的后续同级：前序兄弟与第二蒙版各自隔离，隐藏蒙版不生效', () => {
  const root = {
    id: '1:0',
    name: '作用域测试',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } },
    children: [
      { id: '1:1', name: '前序背景', kind: 'VECTOR', x: 0, y: 0, w: 400, h: 300, visible: true, fill: { type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.2 } }, children: [] },
      {
        id: '1:2', name: '蒙版一', kind: 'VECTOR', x: 10, y: 20, w: 100, h: 80, visible: true,
        isMask: true, maskType: 'ALPHA',
        maskShape: { kind: 'paths', paths: [{ windingRule: 'EVENODD', data: 'M 0 0 L 100 0 L 100 80 L 0 80 Z' }] },
        children: []
      },
      { id: '1:3', name: '受蒙版一裁切', kind: 'VECTOR', x: 0, y: 0, w: 120, h: 120, visible: true, fill: { type: 'SOLID', color: { r: 1, g: 0, b: 0 } }, children: [] },
      {
        id: '1:4', name: '隐藏蒙版', kind: 'VECTOR', x: 0, y: 0, w: 50, h: 50, visible: false,
        isMask: true, maskType: 'ALPHA',
        maskShape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 50 0 L 50 50 L 0 50 Z' }] },
        children: []
      },
      {
        id: '1:5', name: '蒙版二', kind: 'VECTOR', x: 200, y: 20, w: 80, h: 80, visible: true,
        isMask: true, maskType: 'ALPHA',
        maskShape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 80 0 L 80 80 L 0 80 Z' }] },
        children: []
      },
      { id: '1:6', name: '受蒙版二裁切', kind: 'VECTOR', x: 180, y: 10, w: 120, h: 120, visible: true, fill: { type: 'SOLID', color: { r: 0, g: 1, b: 0 } }, children: [] }
    ]
  };

  const { html, report } = generateExport({ root, meta: maskMeta() });

  // 前序背景在任何 layer-mask 之前。
  const preIndex = html.indexOf('data-node-id="1:1"');
  const mask1Index = html.indexOf('data-mask-id="1:2"');
  const masked1Index = html.indexOf('data-node-id="1:3"');
  const mask2Index = html.indexOf('data-mask-id="1:5"');
  const masked2Index = html.indexOf('data-node-id="1:6"');
  assert.ok(preIndex > 0 && preIndex < mask1Index, '前序兄弟必须在蒙版容器之前');
  assert.ok(mask1Index < masked1Index && masked1Index < mask2Index, '受蒙版一裁切的兄弟应在蒙版一容器内、蒙版二之前');
  assert.ok(mask2Index < masked2Index, '受蒙版二裁切的兄弟应在蒙版二容器内');

  // 蒙版一偏移 (10, 20) 写入 mask-position，且 EVENODD 保留 fill-rule="evenodd"。
  assert.match(html, /data-mask-id="1:2"[^>]*mask-position:10px 20px/);
  assert.match(html, /data-mask-id="1:2"[^>]*mask-size:100px 80px/);
  const decl1 = html.match(/--mask-01:\s*url\("data:image\/svg\+xml,([^"]+)"\)/);
  assert.ok(decl1);
  assert.match(decodeURIComponent(decl1[1]), /fill-rule="evenodd"/);

  // 隐藏蒙版不生效、不计入 maskLayers，但保留在 hiddenLayers。
  assert.deepEqual(report.maskLayers.map(entry => entry.id), ['1:2', '1:5']);
  assert.deepEqual(report.hiddenLayers, ['隐藏蒙版']);
});

test('compatIssues 传入生成器后记入报告与末尾元数据，complete 变为 false', () => {
  const { html, report } = generateExport({
    root: maskRoot(),
    meta: maskMeta(),
    compatIssues: [
      { id: '216:11987', name: '范围', reason: '布尔组合蒙版（SUBTRACT）暂不支持，已降级处理', kind: 'compat', feature: 'mask' }
    ]
  });

  assert.equal(report.complete, false);
  assert.equal(report.issueCounts.compat, 1);
  assert.deepEqual(report.compatIssues, [
    { id: '216:11987', name: '范围', reason: '布尔组合蒙版（SUBTRACT）暂不支持，已降级处理', kind: 'compat' }
  ]);
  assert.ok(report.issues.some(issue => issue.kind === 'compat' && issue.name === '范围'));
  const metaMatch = html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/);
  const metadata = JSON.parse(metaMatch[1]);
  assert.equal(metadata.complete, false);
  assert.equal(metadata.compatIssues.length, 1);
});
