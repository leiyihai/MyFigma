// #66 导出报告：完整性判定、缺项清单、跳过图层与复制提示词的一致来源。
// 仍是生成器接缝：给定快照 + 素材 + 字体 + 消息汇总，断言 HTML 与报告本身。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  META,
  PIXEL_PNG,
  solid,
  layer,
  flatLayer,
  textLayer,
  pngAsset,
  exportWith,
  promptFromHtml
} = require('./fixtures.cjs');
const {
  promptText,
  PROMPT_SECTIONS,
  PROMPT_VERSION
} = require('../dist/generator.cjs');

const PROMPT_TITLES = [
  '1. 这是什么',
  '2. 硬约束（不许做什么）',
  '3. 结构怎么读',
  '4. 加交互与动画的约定',
  '5. 怎么自查',
  '6. 变更记录',
  '7. 元数据指引',
  '8. 右侧工具区'
];

test('完整导出：complete 为 true，所有缺项与清单为空', () => {
  const { html, report } = exportWith({ children: [layer({ id: '1:3', fill: solid(1, 0, 0) })] });

  assert.equal(report.complete, true);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.issueCounts, { asset: 0, node: 0, paint: 0, font: 0, compat: 0, model: 0 });
  assert.equal(report.screens, 1);
  assert.equal(report.layers, 2);
  assert.equal(report.assets, 0);
  assert.equal(report.bytes, Buffer.byteLength(html, 'utf8'));
  assert.deepEqual(report.flatLayers, []);
  assert.deepEqual(report.downscaled, []);
  assert.deepEqual(report.missingFonts, []);
  assert.deepEqual(report.missingAssets, []);
  assert.deepEqual(report.nodeExportFailures, []);
  assert.deepEqual(report.degradedPaints, []);
  assert.deepEqual(report.hiddenLayers, []);
  assert.deepEqual(report.skippedLayers, []);
});

test('素材取字节失败只记一项缺项：导出照常产出，报告标为有缺项', () => {
  const image = layer({
    id: '1:4',
    name: '背景图',
    kind: 'IMAGE',
    imageHash: 'img-a',
    imageScaleMode: 'FILL'
  });
  const { html, report } = exportWith({
    children: [image, layer({ id: '1:5', name: '正常块', fill: solid(0, 1, 0) })],
    missingAssets: [
      { hash: 'img-a', name: '背景图', reason: '取图片字节失败：boom', kind: 'asset' }
    ]
  });

  assert.equal(report.complete, false);
  assert.deepEqual(report.issues, [{ kind: 'asset', name: '背景图', reason: '取图片字节失败：boom' }]);
  assert.deepEqual(report.issueCounts, { asset: 1, node: 0, paint: 0, font: 0, compat: 0, model: 0 });
  assert.deepEqual(report.missingAssets, [{ name: '背景图', reason: '取图片字节失败：boom' }]);
  assert.deepEqual(report.nodeExportFailures, []);

  // 其余图层照常产出，素材数与图层数如实反映这次导出。
  assert.match(html, /data-layer="正常块"/);
  assert.match(html, /data-layer="背景图"/, '缺图的图层仍保留结构，只是没有图片背景');
  assert.doesNotMatch(html, /--asset-/);
  assert.equal(report.assets, 0);
  assert.equal(report.layers, 3);
});

test('节点导出失败记为节点缺项，不混进素材缺项', () => {
  const flat = flatLayer();
  const { html, report } = exportWith({
    children: [flat],
    missingAssets: [
      { hash: 'flat:1:5', name: '叠加面板', reason: '整块贴图导出失败：boom', kind: 'node' }
    ]
  });

  assert.equal(report.complete, false);
  assert.deepEqual(report.issues, [
    { kind: 'node', name: '叠加面板', reason: '整块贴图导出失败：boom' }
  ]);
  assert.deepEqual(report.issueCounts, { asset: 0, node: 1, paint: 0, font: 0, compat: 0, model: 0 });
  assert.deepEqual(report.missingAssets, []);
  assert.deepEqual(report.nodeExportFailures, [
    { name: '叠加面板', reason: '整块贴图导出失败：boom' }
  ]);
  // 位图没导出成功，但位图层与触发原因仍保留，接手的人能看出这里缺了什么。
  assert.match(html, /data-flat="1"/);
  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason: '图层混合模式「MULTIPLY」' }]);
});

test('未匹配字族只在报告里列出，不算缺项：只有它时仍是完整导出', () => {
  const { html, report } = exportWith({ children: [textLayer()] });

  // #59 口径：未匹配字族进面板「未匹配字族」清单，不构成「有缺项导出」。
  assert.deepEqual(report.missingFonts, [{ family: 'Microsoft YaHei', usedBy: '标题文本' }]);
  assert.equal(report.complete, true);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.issueCounts, { asset: 0, node: 0, paint: 0, font: 0, compat: 0, model: 0 });
  assert.match(html, /data-font-missing="Microsoft YaHei"/);
});

test('有兜底字体时，未匹配字族同样不算缺项', () => {
  const fallback = {
    family: 'Fallback Sans',
    style: 'Regular',
    fallback: true,
    base64: PIXEL_PNG,
    weight: 400,
    italic: false
  };
  const { report } = exportWith({ children: [textLayer()], fonts: [fallback] });

  assert.deepEqual(report.missingFonts, [{ family: 'Microsoft YaHei', usedBy: '标题文本' }]);
  assert.equal(report.complete, true, '用兜底字体渲染不是缺项，只是需要在报告里知道');
  assert.deepEqual(report.issues, []);
});

test('字体子集化失败或字体文件不可用才算字体缺项', () => {
  const { report } = exportWith({
    children: [textLayer()],
    fontFailures: [{ family: 'SimHei', style: 'Regular', reason: '坏字体' }]
  });

  assert.equal(report.complete, false);
  assert.deepEqual(report.issues, [
    { kind: 'font', name: 'SimHei', reason: '字体子集化失败，已降级为系统字体：坏字体' }
  ]);
  assert.deepEqual(report.issueCounts, { asset: 0, node: 0, paint: 0, font: 1, compat: 0, model: 0 });
});

test('同一字族同时未匹配与子集化失败时，只记一条更具体的字体缺项', () => {
  const { report } = exportWith({
    children: [textLayer()],
    fontFailures: [{ family: 'Microsoft YaHei', style: 'Regular', reason: '坏字体' }]
  });

  assert.equal(report.missingFonts.length, 1, '未匹配清单仍保留字族与使用它的图层');
  assert.equal(report.issues.length, 1, '同一字族不重复记「未匹配」与「子集化失败」两条');
  assert.match(report.issues[0].reason, /字体子集化失败/);
});

test('填充降级（#dom 覆盖导致角度／菱形渐变被近似）记为 paint 缺项', () => {
  const degraded = layer({
    id: '1:4',
    name: '角度渐变',
    fill: solid(1, 0, 0),
    fillDegraded: '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色'
  });
  const { html, report } = exportWith({ children: [degraded] });

  assert.equal(report.complete, false);
  assert.deepEqual(report.degradedPaints, [
    { name: '角度渐变', reason: '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色' }
  ]);
  assert.deepEqual(report.issues, [
    {
      kind: 'paint',
      name: '角度渐变',
      reason: '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色'
    }
  ]);
  assert.deepEqual(report.issueCounts, { asset: 0, node: 0, paint: 1, font: 0, compat: 0, model: 0 });
  assert.match(html, /data-layer="角度渐变"/, '降级不等于整层丢弃，图层仍照常产出');
});

test('隐藏图层的填充降级不记缺项：它本来就不显示', () => {
  const hidden = layer({
    id: '1:8',
    name: '隐藏渐变',
    visible: false,
    fill: solid(1, 0, 0),
    fillDegraded: '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色'
  });
  const { report } = exportWith({ children: [hidden] });

  assert.deepEqual(report.degradedPaints, []);
  assert.equal(report.complete, true);
});

test('四类缺项同时存在时，issueCounts 与 issues 由同一批清单一致派生', () => {
  const { report } = exportWith({
    children: [
      layer({ id: '1:4', name: '背景图', kind: 'IMAGE', imageHash: 'img-a' }),
      flatLayer({ id: '1:5', name: '叠加面板' }),
      layer({ id: '1:6', name: '角度渐变', fill: solid(1, 0, 0), fillDegraded: '角度／菱形渐变已近似' }),
      textLayer()
    ],
    missingAssets: [
      { hash: 'img-a', name: '背景图', reason: '取图片字节失败：boom', kind: 'asset' },
      { hash: 'flat:1:5', name: '叠加面板', reason: '整块贴图导出失败：boom', kind: 'node' }
    ],
    fontFailures: [{ family: 'SimHei', style: 'Regular', reason: '坏字体' }]
  });

  assert.deepEqual(report.issueCounts, { asset: 1, node: 1, paint: 1, font: 1, compat: 0, model: 0 });
  assert.deepEqual(report.issues.map(issue => issue.kind), ['asset', 'node', 'paint', 'font']);
  const counted = { asset: 0, node: 0, paint: 0, font: 0, compat: 0, model: 0 };
  for (const issue of report.issues) counted[issue.kind] += 1;
  assert.deepEqual(counted, report.issueCounts, 'issueCounts 必须与 issues 完全一致');
  assert.equal(report.complete, false);
});

test('报告各清单真实反映输入：整块贴图、降采样、未匹配字族、降级填充、隐藏层与跳过层', () => {
  const hidden = layer({ id: '1:8', name: '隐藏角标', visible: false, fill: solid(1, 0, 0) });
  const empty = layer({ id: '1:9', name: '空占位帧', kind: 'FRAME', fill: null });
  const image = layer({ id: '1:10', name: '大图', kind: 'IMAGE', imageHash: 'img-big' });
  const degraded = layer({
    id: '1:11',
    name: '渐变层',
    fill: solid(0, 1, 0),
    fillDegraded: '角度／菱形渐变无法用 CSS 还原，已按首个色标近似为纯色'
  });

  const { html, report } = exportWith({
    children: [flatLayer({ id: '1:6' }), image, hidden, empty, textLayer(), degraded],
    assets: [
      pngAsset('flat:1:6'),
      pngAsset('img-big', { width: 4096, height: 2048, sourceWidth: 8192, sourceHeight: 4096 })
    ]
  });

  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason: '图层混合模式「MULTIPLY」' }]);
  assert.deepEqual(report.downscaled, [{ name: '大图', from: '8192×4096', to: '4096×2048' }]);
  assert.deepEqual(report.missingFonts, [{ family: 'Microsoft YaHei', usedBy: '标题文本' }]);
  assert.deepEqual(report.degradedPaints.map(entry => entry.name), ['渐变层']);
  assert.deepEqual(report.hiddenLayers, ['隐藏角标']);
  assert.deepEqual(report.skippedLayers, ['空占位帧']);
  // 跳过层不写进 DOM、也不计入图层数；隐藏层保留结构并计入。
  assert.doesNotMatch(html, /data-layer="空占位帧"/);
  assert.match(html, /data-layer="隐藏角标"/);
  assert.equal(report.layers, 6, 'stage + 位图层 + 大图 + 隐藏层 + 文本 + 降级层');
  assert.equal(report.assets, 2);
  assert.equal(report.screens, 1);
});

test('空容器图层被跳过并点名；隐藏的空容器仍保留结构', () => {
  const empty = layer({ id: '1:9', name: '空占位帧', kind: 'FRAME', fill: null });
  const filled = layer({ id: '1:10', name: '有底帧', kind: 'FRAME', fill: solid(0, 0, 1) });
  const container = layer({
    id: '1:11',
    name: '容器',
    kind: 'GROUP',
    fill: null,
    children: [layer({ id: '1:12', name: '子层', fill: solid(1, 1, 0) })]
  });
  const hiddenEmpty = layer({
    id: '1:13',
    name: '隐藏空帧',
    kind: 'FRAME',
    visible: false,
    fill: null
  });

  const { html, report } = exportWith({ children: [empty, filled, container, hiddenEmpty] });

  assert.deepEqual(report.skippedLayers, ['空占位帧']);
  assert.deepEqual(report.hiddenLayers, ['隐藏空帧']);
  assert.doesNotMatch(html, /data-layer="空占位帧"/);
  assert.match(html, /data-layer="有底帧"/);
  assert.match(html, /data-layer="子层"/);
  // 隐藏层即使为空也保留结构，留给之后做交互时打开。
  assert.match(html, /data-layer="隐藏空帧"/);
  assert.equal(report.layers, 5, 'stage + 有底帧 + 容器 + 子层 + 隐藏空帧');
});

test('跳过图层不算缺项：完整导出仍为 true', () => {
  const { report } = exportWith({
    children: [layer({ id: '1:9', name: '空占位帧', kind: 'FRAME', fill: null })]
  });

  assert.deepEqual(report.skippedLayers, ['空占位帧']);
  assert.equal(report.complete, true, '空图层没有丢内容，不构成缺项');
  assert.deepEqual(report.issues, []);
});

test('复制用提示词与 HTML 内固化提示词逐字一致，且来自同一份八段文案并含动效图层约定', () => {
  const { html } = exportWith({ children: [layer({ fill: solid(1, 0, 0) })] });
  const body = promptFromHtml(html);

  // 面板「复制提示词」复用的就是这个函数，而 HTML 注释也是它的原样输出。
  assert.equal(body, promptText('v1'));
  assert.equal(PROMPT_VERSION, 'v8');
  assert.equal(promptText(), promptText(PROMPT_VERSION));
  for (const title of PROMPT_TITLES) {
    assert.ok(body.includes(`【${title}】`), `提示词正文缺少「${title}」`);
    // 提示词只出现在顶部注释里，页面上不再有浮层。
    assert.equal(html.split(title).length - 1, 2, `「${title}」应在注释与工具区说明里各出现一次`);
  }
  // #105 动效图层约定：data-blend、.layer-mask / data-mask-*、data-model-* 与 data-node-id 保护。
  assert.match(body, /data-blend/);
  assert.match(body, /\.layer-mask/);
  assert.match(body, /data-mask-id/);
  assert.match(body, /data-model-state/);
  assert.match(body, /data-node-id/);
  // ADR-0004 / ADR-0005 v8 特效、独立交互屏、组件库复用、混合模式防黑块与动态光感层规范。
  assert.match(body, /window\.PIXI/);
  assert.match(body, /window\.__EXPORT_VFX__/);
  assert.match(body, /window\.__EXPORT_VFX__\.light/);
  assert.match(body, /VFX_LIGHT_CONFIG/);
  assert.match(body, /VFX_EMITTERS/);
  assert.match(body, /vfx-layer-light/);
  assert.match(body, /createInteractiveScreen/);
  assert.match(body, /export-components/);
  assert.match(body, /listComponents/);
  assert.match(body, /cloneComponent/);
  assert.match(body, /assetIndex/);
  assert.match(body, /backdrop-filter/);
  assert.match(body, /will-change/);
  assert.match(body, /background:none;border:0;box-shadow:none/);
  assert.match(body, /AdvancedBloomFilter/);
  assert.match(body, /RGBSplitFilter/);
  assert.match(body, /ShockwaveFilter/);
  assert.match(body, /Filter\.from/);
  assert.match(body, /app\.init/);
  assert.match(body, /vTextureCoord \* uInputSize\.xy \/ uOutputFrame\.zw/);
  assert.match(body, /filterArea/);
  assert.match(body, /vfx-layer-bg/);
  assert.match(body, /vfx-layer-fg/);
  assert.match(body, /onStageChange/);
  // 文案里不能出现连续连字符，否则顶部注释会被提前截断。
  assert.doesNotMatch(body, /--/);
  assert.equal(PROMPT_SECTIONS.length, PROMPT_TITLES.length);
});

test('关联主组件与变体写入惰性 template 与元数据目录，共享素材去重且不污染展示屏图层数', () => {
  const screenCard = layer({
    id: '1:4',
    name: 'C 牌',
    kind: 'IMAGE',
    imageHash: 'img-c',
    imageScaleMode: 'FILL'
  });
  const components = [
    {
      setName: '品质底图',
      setId: '90:0',
      variantName: '品质=S',
      nodeId: '90:1',
      source: 'set-variant',
      snapshot: layer({ id: '90:1', name: '品质=S', kind: 'IMAGE', w: 112, h: 80, imageHash: 'img-s', imageScaleMode: 'FILL' })
    },
    {
      setName: '品质底图',
      setId: '90:0',
      variantName: '品质=C',
      nodeId: '90:2',
      source: 'set-variant',
      snapshot: layer({ id: '90:2', name: '品质=C', kind: 'IMAGE', w: 112, h: 80, imageHash: 'img-c', imageScaleMode: 'FILL' })
    }
  ];
  const { html, report } = exportWith({
    children: [screenCard],
    components,
    componentSkipped: ['测试跳过提示'],
    assets: [pngAsset('img-c', { width: 112, height: 80 }), pngAsset('img-s', { width: 112, height: 80 })]
  });

  assert.equal(report.layers, 2, '组件库不计入展示屏图层数');
  assert.equal(report.assets, 2, 'img-c 与组件库的 img-c 去重，补进 img-s 共 2 张');
  assert.deepEqual(report.componentLibrary, { sets: 1, variants: 2, skipped: ['测试跳过提示'] });
  assert.match(html, /<template id="export-components">/);
  assert.match(html, /data-component-set="品质底图"/);
  assert.match(html, /data-component-variant="品质=S"/);
  const meta = JSON.parse(html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]);
  assert.equal(meta.assetIndex.length, 2);
  assert.equal(meta.components.length, 2);
  assert.deepEqual(meta.componentLibrary, { sets: 1, variants: 2, skipped: ['测试跳过提示'] });
});

test('离线 PixiJS v8 特效运行时按开关内嵌，关闭后产出纯静态小体积 HTML', () => {
  const withVfx = exportWith({ children: [layer({ fill: solid(1, 0, 0) })], embedVfxRuntime: true });
  assert.equal(withVfx.report.vfxRuntime, 'pixi-v8');
  assert.match(withVfx.html, /<script id="pixi-vfx-runtime">/);
  assert.match(withVfx.html, /data-vfx-layer="bg"/);
  assert.match(withVfx.html, /data-vfx-layer="fg"/);
  const metaWith = JSON.parse(
    withVfx.html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]
  );
  assert.equal(metaWith.vfxRuntime, 'pixi-v8');
  assert.deepEqual(metaWith.vfxFilters, [
    'AdvancedBloomFilter',
    'GlowFilter',
    'KawaseBlurFilter',
    'RGBSplitFilter',
    'ShockwaveFilter',
    'DropShadowFilter'
  ]);

  const withoutVfx = exportWith({
    children: [layer({ fill: solid(1, 0, 0) })],
    embedVfxRuntime: false
  });
  assert.equal(withoutVfx.report.vfxRuntime, null);
  assert.doesNotMatch(withoutVfx.html, /<script id="pixi-vfx-runtime">/);
  assert.match(withoutVfx.html, /data-vfx-layer="bg"/);
  assert.match(withoutVfx.html, /data-vfx-layer="fg"/);
  const metaWithout = JSON.parse(
    withoutVfx.html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]
  );
  assert.equal(metaWithout.vfxRuntime, null);
  assert.deepEqual(metaWithout.vfxFilters, []);
  assert.ok(withVfx.report.bytes > withoutVfx.report.bytes + 200_000, '关闭特效运行时应明显减小单文件体积');
});

test('末尾元数据带上完整性、隐藏层与跳过层，接手的人不用回 Figma 判断', () => {
  const hidden = layer({ id: '1:8', name: '隐藏角标', visible: false, fill: solid(1, 0, 0) });
  const empty = layer({ id: '1:9', name: '空占位帧', kind: 'FRAME', fill: null });
  const { html } = exportWith({ children: [hidden, empty] });

  const metadata = JSON.parse(
    html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]
  );
  assert.equal(metadata.complete, true);
  assert.deepEqual(metadata.hiddenLayers, ['隐藏角标']);
  assert.deepEqual(metadata.skippedLayers, ['空占位帧']);
});

test('有缺项时末尾元数据也标 complete:false，报告与文件口径一致', () => {
  const { html, report } = exportWith({
    children: [layer({ id: '1:4', name: '背景图', kind: 'IMAGE', imageHash: 'img-a' })],
    missingAssets: [{ hash: 'img-a', name: '背景图', reason: '取图片字节失败：boom' }]
  });

  assert.equal(report.complete, false);
  const metadata = JSON.parse(
    html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]
  );
  assert.equal(metadata.complete, false);
});

// META 由共享夹具提供；这里只做一次形状校验，避免夹具被改坏时报告时间字段失真。
test('共享夹具的导出上下文保持固定，报告可复现', () => {
  assert.equal(META.promptVersion, 'v1');
  const { report } = exportWith({ children: [layer({ fill: solid(1, 0, 0) })] });
  assert.equal(report.screens, 1);
});

test('多屏 generateExport 输出多屏结构、屏切换器、screens 元数据，并在报告清单加屏名前缀', () => {
  const { generateExport } = require('../dist/generator.cjs');
  const { root } = require('./fixtures.cjs');
  const screen1 = root([
    layer({ id: '1:3', name: '隐藏角标', visible: false, fill: solid(1, 0, 0) }),
    layer({ id: '1:4', name: '空占位', kind: 'FRAME', fill: null })
  ], { id: '1:0', name: '开池前', w: 800, h: 600 });
  const screen2 = root([
    flatLayer({ id: '2:5', name: '特效面板' }),
    layer({ id: '2:6', name: '降级层', fill: solid(0, 1, 0), fillDegraded: '角度／菱形渐变已近似' })
  ], { id: '2:0', name: '开池后', w: 600, h: 800 });

  const { html, report } = generateExport({
    root: screen1,
    roots: [screen1, screen2],
    meta: META,
    assets: [pngAsset('flat:2:5')]
  });

  assert.equal(report.screens, 2);
  assert.match(html, /<section class="screen" data-screen-name="开池前" data-screen-index="1" data-design-width="800" data-design-height="600">/);
  assert.match(html, /<section class="screen" data-screen-name="开池后" data-screen-index="2" data-design-width="600" data-design-height="800" hidden>/);
  assert.match(html, /class="screen-tab" data-screen-target="1" aria-pressed="true"/);
  assert.match(html, /class="screen-tab" data-screen-target="2" aria-pressed="false"/);
  assert.match(html, /屏切换（2 屏）/);

  const metadata = JSON.parse(
    html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]
  );
  assert.deepEqual(metadata.screens, [
    { index: 1, id: '1:0', name: '开池前', width: 800, height: 600 },
    { index: 2, id: '2:0', name: '开池后', width: 600, height: 800 }
  ]);

  assert.deepEqual(report.hiddenLayers, ['开池前 / 隐藏角标']);
  assert.deepEqual(report.skippedLayers, ['开池前 / 空占位']);
  assert.deepEqual(report.flatLayers, [{ name: '开池后 / 特效面板', reason: '图层混合模式「MULTIPLY」' }]);
  assert.deepEqual(report.degradedPaints, [{ name: '开池后 / 降级层', reason: '角度／菱形渐变已近似' }]);
  assert.deepEqual(report.issues, [{ kind: 'paint', name: '开池后 / 降级层', reason: '角度／菱形渐变已近似' }]);
  assert.equal(report.complete, false);
});
