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

test('#105 布尔 SUBTRACT Alpha 蒙版生成 SVG 蒙版，并将同模式 COLOR_DODGE 提升到 .layer-mask 突破隔离', () => {
  const outerPath = 'M 0 0 L 581 0 L 581 465 L 0 465 Z';
  const innerPath = 'M 0 0 L 565.5 0 L 565.5 448 L 0 448 Z';
  const root = {
    id: '157:7632',
    name: '召唤秘阵／开池前',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 700,
    h: 560,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.15 } },
    children: [
      {
        id: '215:763',
        name: '自动购买边框特效遮罩',
        kind: 'GROUP',
        x: 40,
        y: 40,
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
                { x: 7.5, y: 9.5, w: 565.5, h: 448, shape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: innerPath }] } }
              ]
            },
            children: []
          },
          {
            id: '215:765',
            name: '旋转点',
            kind: 'FRAME',
            x: 103,
            y: 45,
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
                fill: {
                  type: 'GRADIENT_RADIAL',
                  gradientTransform: [[1, 0, 0], [0, 1, 0]],
                  stops: [
                    { position: 0, color: { r: 1, g: 0.9, b: 0.5, a: 1 } },
                    { position: 1, color: { r: 1, g: 0.9, b: 0.5, a: 0 } }
                  ]
                },
                children: []
              },
              {
                id: '215:766',
                name: 'Rectangle 6',
                kind: 'VECTOR',
                x: 280,
                y: 220,
                w: 376,
                h: 376,
                visible: true,
                blendMode: 'COLOR_DODGE',
                fill: {
                  type: 'GRADIENT_RADIAL',
                  gradientTransform: [[1, 0, 0], [0, 1, 0]],
                  stops: [
                    { position: 0, color: { r: 1, g: 0.9, b: 0.5, a: 1 } },
                    { position: 1, color: { r: 1, g: 0.9, b: 0.5, a: 0 } }
                  ]
                },
                children: []
              }
            ]
          }
        ]
      }
    ]
  };

  const { html, report } = generateExport({ root, meta: maskMeta() });

  // 布尔蒙版自身不画成前景；静态容器带上 data-mask-op 与提升后的 mix-blend-mode。
  assert.doesNotMatch(html, /data-node-id="216:11987"/);
  assert.match(html, /class="layer-mask"[^>]*data-mask-id="216:11987"/);
  assert.match(html, /data-mask-op="SUBTRACT"/);
  assert.match(html, /data-mask-blend="color-dodge"/);
  assert.match(html, /class="layer-mask"[^>]*style="[^"]*mix-blend-mode:color-dodge/);

  // 内层高光保留 data-blend 便于定位，但不再重复写 mix-blend-mode（已提升到蒙版容器）。
  const glow1Tag = html.match(/<div[^>]*data-node-id="215:746"[^>]*>/);
  assert.ok(glow1Tag);
  assert.match(glow1Tag[0], /data-blend="color-dodge"/);
  assert.doesNotMatch(glow1Tag[0], /mix-blend-mode/);

  // SVG data URI 包含外框路径、内框平移与 SVG <mask> 挖空。
  const decl = html.match(/--mask-01:\s*url\("data:image\/svg\+xml,([^"]+)"\)/);
  assert.ok(decl);
  const svg = decodeURIComponent(decl[1]);
  assert.ok(svg.includes(outerPath));
  assert.ok(svg.includes(innerPath));
  assert.match(svg, /<mask\b/);
  assert.match(svg, /translate\(7\.5 9\.5\)/);

  // 报告与元数据记录完整：无缺项，同时列出 maskLayers 与 blendLayers。
  assert.equal(report.complete, true);
  assert.deepEqual(report.maskLayers, [
    { id: '216:11987', name: '范围', maskType: 'ALPHA', booleanOperation: 'SUBTRACT', blendMode: 'color-dodge' }
  ]);
  assert.deepEqual(report.blendLayers.map(b => b.id), ['215:746', '215:766']);
  const metadata = JSON.parse(html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(metadata.maskLayers, report.maskLayers);
});

test('#105 同一蒙版子树内混用普通层与混合层无法统一提升时，按层记 compatIssues 不静默', () => {
  const root = {
    id: '1:0',
    name: '混合冲突测试',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 300,
    h: 200,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.2 } },
    children: [
      {
        id: '1:1',
        name: '蒙版',
        kind: 'VECTOR',
        x: 0,
        y: 0,
        w: 200,
        h: 200,
        visible: true,
        isMask: true,
        maskType: 'ALPHA',
        maskShape: { kind: 'paths', paths: [{ windingRule: 'NONZERO', data: 'M 0 0 L 200 0 L 200 200 L 0 200 Z' }] },
        children: []
      },
      {
        id: '1:2',
        name: '混合容器',
        kind: 'FRAME',
        x: 0,
        y: 0,
        w: 200,
        h: 200,
        visible: true,
        fill: null,
        children: [
          {
            id: '1:3',
            name: '普通底板',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 100,
            h: 100,
            visible: true,
            fill: { type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5 } },
            children: []
          },
          {
            id: '1:4',
            name: '颜色减淡光',
            kind: 'VECTOR',
            x: 20,
            y: 20,
            w: 80,
            h: 80,
            visible: true,
            blendMode: 'COLOR_DODGE',
            fill: { type: 'SOLID', color: { r: 1, g: 0.8, b: 0.4 } },
            children: []
          }
        ]
      }
    ]
  };

  const { html, report } = generateExport({ root, meta: maskMeta() });
  assert.doesNotMatch(html, /data-mask-blend=/, '混用不同混合模式时不能盲目把 COLOR_DODGE 提升到整块蒙版');
  assert.equal(report.complete, false);
  assert.equal(report.issueCounts.compat, 1);
  assert.ok(report.compatIssues.some(i => i.id === '1:4' && /蒙版/.test(i.reason)));
});

test('隐藏祖先或已整块节点上的蒙版 compatIssues 不进入 issues，且 input.compatIssues 保留 kind', () => {
  const root = {
    id: '1:0',
    name: '可见性过滤',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 300,
    h: 200,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } },
    children: [
      {
        id: '1:1',
        name: '隐藏组',
        kind: 'GROUP',
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        visible: false,
        fill: null,
        children: [
          {
            id: '1:2',
            name: '隐藏组里的亮度蒙版',
            kind: 'VECTOR',
            x: 0,
            y: 0,
            w: 100,
            h: 100,
            visible: true,
            isMask: true,
            maskType: 'LUMINANCE',
            compatIssues: [{ reason: '蒙版类型「LUMINANCE」暂不支持', feature: 'mask' }],
            children: []
          }
        ]
      }
    ]
  };
  const clean = generateExport({ root, meta: maskMeta() });
  assert.equal(clean.report.complete, true);
  assert.deepEqual(clean.report.issues, []);
  assert.deepEqual(clean.report.compatIssues, []);

  // 向后兼容 input.compatIssues 时，kind:'model' 应计入 model 而不是硬编码 compat。
  const withModelCompat = generateExport({
    root,
    meta: maskMeta(),
    compatIssues: [{ id: '9:1', name: '模型层', reason: '模型兼容提示', kind: 'model' }]
  });
  assert.equal(withModelCompat.report.issueCounts.model, 1);
  assert.equal(withModelCompat.report.issueCounts.compat, 0);
  assert.equal(withModelCompat.report.issues[0].kind, 'model');
});
