// #66 导出报告：完整性判定、缺项清单、跳过图层与复制提示词的一致来源。
// 仍是生成器接缝：给定快照 + 素材 + 字体 + 消息汇总，断言 HTML 与报告本身。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  generateExport,
  promptText,
  PROMPT_SECTIONS,
  PROMPT_VERSION
} = require('../dist/generator.cjs');

const META = {
  sourceName: '报告文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

// 生成器只拼 data URI，不解码图片，字节内容不必真实。
const PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3P9wAAAABJRU5ErkJggg==';

const PROMPT_TITLES = [
  '1. 这是什么',
  '2. 硬约束（不许做什么）',
  '3. 结构怎么读',
  '4. 加交互与动画的约定',
  '5. 怎么自查',
  '6. 变更记录',
  '7. 元数据指引'
];

function solid(r, g, b) {
  return { type: 'SOLID', color: { r, g, b } };
}

function root(children = [], overrides = {}) {
  return {
    id: '1:2',
    name: '报告界面',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: solid(0.1, 0.1, 0.12),
    children,
    ...overrides
  };
}

function layer(overrides = {}) {
  return {
    id: '1:3',
    name: '普通层',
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

/** 一个已经被主线程判定为整块贴图的快照：位图以 flat:<id> 的素材注入。 */
function flatLayer(overrides = {}) {
  const id = overrides.id ?? '1:6';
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

function textLayer(overrides = {}) {
  return {
    id: '1:7',
    name: '标题文本',
    kind: 'TEXT',
    x: 24,
    y: 16,
    w: 320,
    h: 48,
    visible: true,
    fill: null,
    children: [],
    text: {
      characters: '你好',
      fontFamily: 'Microsoft YaHei',
      fontStyle: 'Regular',
      fontWeight: 400,
      fontSize: 24
    },
    ...overrides
  };
}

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

function exportWith({
  children = [],
  rootOverrides = {},
  assets = [],
  missingAssets = [],
  fonts = [],
  fontFailures = []
} = {}) {
  return generateExport({
    root: root(children, rootOverrides),
    meta: META,
    assets,
    missingAssets,
    fonts,
    fontFailures
  });
}

/** 从导出稿顶部注释里取出固化提示词正文，用于证明「复制」与文件内容同源。 */
function promptFromHtml(html) {
  const match = html.match(
    /固化提示词 v\d+ 开始 =+ -->\s*<!--\n([\s\S]*?)\n-->\s*<!-- =+ 固化提示词 v\d+ 结束/
  );
  assert.ok(match, '导出稿顶部必须有固化提示词注释块');
  return match[1];
}

test('完整导出：complete 为 true，所有缺项与清单为空', () => {
  const { html, report } = exportWith({ children: [layer({ id: '1:3', fill: solid(1, 0, 0) })] });

  assert.equal(report.complete, true);
  assert.deepEqual(report.issues, []);
  assert.equal(report.screens, 1);
  assert.equal(report.layers, 2);
  assert.equal(report.assets, 0);
  assert.equal(report.bytes, Buffer.byteLength(html, 'utf8'));
  assert.deepEqual(report.flatLayers, []);
  assert.deepEqual(report.downscaled, []);
  assert.deepEqual(report.missingFonts, []);
  assert.deepEqual(report.missingAssets, []);
  assert.deepEqual(report.nodeExportFailures, []);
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
  assert.equal(report.issues.length, 1);
  assert.deepEqual(report.issues[0], {
    kind: 'asset',
    name: '背景图',
    reason: '取图片字节失败：boom'
  });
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
      { hash: 'flat:1:6', name: '叠加面板', reason: '整块贴图导出失败：boom', kind: 'node' }
    ]
  });

  assert.equal(report.complete, false);
  assert.deepEqual(report.issues, [
    { kind: 'node', name: '叠加面板', reason: '整块贴图导出失败：boom' }
  ]);
  assert.deepEqual(report.missingAssets, []);
  assert.deepEqual(report.nodeExportFailures, [
    { name: '叠加面板', reason: '整块贴图导出失败：boom' }
  ]);
  // 位图没导出成功，但位图层与触发原因仍保留，接手的人能看出这里缺了什么。
  assert.match(html, /data-flat="1"/);
  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason: '图层混合模式「MULTIPLY」' }]);
});

test('字体缺项：未匹配字族与子集化失败都标为 font 缺项', () => {
  const { report } = exportWith({
    children: [textLayer()],
    fontFailures: [{ family: 'SimHei', style: 'Regular', reason: '坏字体' }]
  });

  assert.equal(report.complete, false);
  assert.deepEqual(report.issues.map(issue => issue.kind), ['font', 'font']);
  assert.equal(report.issues[0].name, 'Microsoft YaHei');
  assert.match(report.issues[0].reason, /系统字体/);
  assert.match(report.issues[0].reason, /标题文本/);
  assert.equal(report.issues[1].name, 'SimHei');
  assert.match(report.issues[1].reason, /字体子集化失败，已降级为系统字体：坏字体/);
});

test('同一字族的子集化失败只记一条更具体的字体缺项', () => {
  const { report } = exportWith({
    children: [textLayer()],
    fontFailures: [{ family: 'Microsoft YaHei', style: 'Regular', reason: '坏字体' }]
  });

  assert.equal(report.missingFonts.length, 1, '未匹配清单仍保留字族与使用它的图层');
  assert.equal(report.issues.length, 1, '同一字族不重复记「未匹配」与「子集化失败」两条');
  assert.match(report.issues[0].reason, /字体子集化失败/);
});

test('有兜底字体时，未匹配字族的缺项写明已用兜底字体', () => {
  const fallback = {
    family: 'Fallback Sans',
    style: 'Regular',
    fallback: true,
    base64: PIXEL_PNG,
    weight: 400,
    italic: false
  };
  const { report } = exportWith({ children: [textLayer()], fonts: [fallback] });

  assert.equal(report.complete, false);
  assert.deepEqual(report.missingFonts, [{ family: 'Microsoft YaHei', usedBy: '标题文本' }]);
  assert.equal(report.issues.length, 1);
  assert.equal(report.issues[0].kind, 'font');
  assert.match(report.issues[0].reason, /兜底字体/);
});

test('报告各清单真实反映输入：整块贴图、降采样、未匹配字族、隐藏层与跳过层', () => {
  const hidden = layer({ id: '1:8', name: '隐藏角标', visible: false, fill: solid(1, 0, 0) });
  const empty = layer({ id: '1:9', name: '空占位帧', kind: 'FRAME', fill: null });
  const image = layer({ id: '1:10', name: '大图', kind: 'IMAGE', imageHash: 'img-big' });

  const { html, report } = exportWith({
    children: [flatLayer(), image, hidden, empty, textLayer()],
    assets: [
      pngAsset('flat:1:6'),
      pngAsset('img-big', { width: 4096, height: 2048, sourceWidth: 8192, sourceHeight: 4096 })
    ]
  });

  assert.deepEqual(report.flatLayers, [{ name: '叠加面板', reason: '图层混合模式「MULTIPLY」' }]);
  assert.deepEqual(report.downscaled, [{ name: '大图', from: '8192×4096', to: '4096×2048' }]);
  assert.deepEqual(report.missingFonts, [{ family: 'Microsoft YaHei', usedBy: '标题文本' }]);
  assert.deepEqual(report.hiddenLayers, ['隐藏角标']);
  assert.deepEqual(report.skippedLayers, ['空占位帧']);
  // 跳过层不写进 DOM、也不计入图层数；隐藏层保留结构并计入。
  assert.doesNotMatch(html, /data-layer="空占位帧"/);
  assert.match(html, /data-layer="隐藏角标"/);
  assert.equal(report.layers, 5, 'stage + 位图层 + 大图 + 隐藏层 + 文本');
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

test('复制用提示词与 HTML 内固化提示词逐字一致，且来自同一份七段文案', () => {
  const { html } = exportWith({ children: [layer({ fill: solid(1, 0, 0) })] });
  const body = promptFromHtml(html);

  // 面板「复制提示词」复用的就是这个函数，而 HTML 注释也是它的原样输出。
  assert.equal(body, promptText('v1'));
  assert.equal(promptText(), promptText(PROMPT_VERSION));
  for (const title of PROMPT_TITLES) {
    assert.ok(body.includes(`【${title}】`), `提示词正文缺少「${title}」`);
    assert.equal(html.split(title).length - 1, 2, `「${title}」应同时出现在注释与浮层里`);
  }
  // 文案里不能出现连续连字符，否则顶部注释会被提前截断。
  assert.doesNotMatch(body, /--/);
  assert.equal(PROMPT_SECTIONS.length, PROMPT_TITLES.length);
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
