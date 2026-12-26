const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateExport } = require('../dist/generator.cjs');

// 文本接缝的公共夹具：一个 640 × 360 的选区帧，里面只有一个文本节点。
const META = {
  sourceName: '示例文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

function textNode(overrides = {}) {
  return {
    id: '2:2',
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
      characters: '你好，世界',
      fontFamily: 'Microsoft YaHei',
      fontStyle: 'Bold',
      fontWeight: 700,
      fontSize: 24,
      lineHeight: { unit: 'PIXELS', value: 32 },
      letterSpacing: { unit: 'PIXELS', value: 2 },
      align: 'CENTER',
      verticalAlign: 'TOP',
      color: { r: 1, g: 1, b: 1, a: 1 }
    },
    ...overrides
  };
}

function textRoot(node = textNode(), extraChildren = []) {
  return {
    id: '2:1',
    name: '文本页',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 640,
    h: 360,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.12 } },
    children: [node, ...extraChildren]
  };
}

function tagOf(html, nodeId) {
  const match = html.match(new RegExp(`<div [^>]*data-node-id="${nodeId}"[^>]*>`));
  assert.ok(match, `找不到节点 ${nodeId} 的图层元素`);
  return match[0];
}

function generate(root, extra = {}) {
  return generateExport({ root, meta: META, ...extra });
}

test('文本节点导出为真实文本：原文、字号、行高、字重、字距、对齐、字色与 data-text', () => {
  const { html, report } = generate(textRoot());
  const tag = tagOf(html, '2:2');

  // 文字是真实文本节点，可以直接选中、复制。
  assert.match(html, /data-node-id="2:2"[^>]*>你好，世界</);
  assert.match(tag, /data-text="你好，世界"/);
  assert.match(tag, /font-size:24px/);
  assert.match(tag, /line-height:32px/);
  assert.match(tag, /font-weight:700/);
  assert.match(tag, /letter-spacing:2px/);
  assert.match(tag, /text-align:center/);
  // 字色走颜色变量，和 #62 的约定一致。
  const declaration = html.match(/--color-\d{2}:\s*rgb\(255, 255, 255\)/);
  assert.ok(declaration, '文本颜色要登记成颜色变量');
  const colorName = declaration[0].slice(0, declaration[0].indexOf(':')).trim();
  assert.match(tag, new RegExp(`color:var\\(${colorName}\\)`));
  // 没有字体包时用系统字体名渲染，并如实报告未匹配字族。
  assert.match(tag, /font-family:'Microsoft YaHei', sans-serif/);
  assert.match(tag, /data-font-missing="Microsoft YaHei"/);
  assert.deepEqual(report.missingFonts, [{ family: 'Microsoft YaHei', usedBy: '标题文本' }]);
});

test('文本原文与 data-text 都走 HTML 转义，换行保留且不改写原文', () => {
  const characters = '按钮 <img src=x onerror="alert(1)"> & \'引号\'\n第二行';
  const { html } = generate(textRoot(textNode({ text: { ...textNode().text, characters } })));

  // 原文一字不改地进入 data-text 与文本节点正文，但都经过转义，不会变成标签。
  assert.match(html, /data-text="按钮 &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &#39;引号&#39;\n第二行"/);
  assert.match(html, /data-node-id="2:2"[^>]*>按钮 &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &#39;引号&#39;\n第二行</);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /onerror="alert/);
  // 换行交给 white-space: pre-wrap 保留，不把原文换成 <br>。
  assert.match(html, /white-space:pre-wrap/);
  assert.doesNotMatch(html, /<br/);
});

test('行高百分比／AUTO、百分比字距、垂直对齐与大小写按 Figma 语义换算', () => {
  const percent = textNode({
    id: '2:2',
    text: {
      ...textNode().text,
      lineHeight: { unit: 'PERCENT', value: 150 },
      letterSpacing: { unit: 'PERCENT', value: 5 },
      fontSize: 20,
      verticalAlign: 'CENTER',
      textCase: 'UPPER',
      align: 'RIGHT'
    }
  });
  const auto = textNode({
    id: '2:3',
    name: '第二行',
    text: {
      ...textNode().text,
      lineHeight: { unit: 'AUTO' },
      letterSpacing: { unit: 'PIXELS', value: 0 },
      verticalAlign: 'BOTTOM',
      textCase: 'TITLE',
      align: 'JUSTIFIED'
    }
  });
  const { html } = generate(textRoot(percent, [auto]));
  const first = tagOf(html, '2:2');
  assert.match(first, /line-height:150%/);
  // 5% × 20px = 1px。
  assert.match(first, /letter-spacing:1px/);
  assert.match(first, /display:flex;flex-direction:column;justify-content:center/);
  assert.match(first, /text-transform:uppercase/);
  assert.match(first, /text-align:right/);

  const second = tagOf(html, '2:3');
  assert.match(second, /line-height:normal/);
  assert.doesNotMatch(second, /letter-spacing/, '0 字距不写多余声明');
  assert.match(second, /justify-content:flex-end/);
  assert.match(second, /text-transform:capitalize/);
  assert.match(second, /text-align:justify/);
});

function fontFace(overrides = {}) {
  return {
    family: '微软雅黑',
    style: 'Regular',
    weight: 400,
    italic: false,
    base64: 'AAAA',
    fallback: false,
    ...overrides
  };
}

test('family 匹配上时用内嵌字体变量与 @font-face，不打未匹配标记', () => {
  const node = textNode({ text: { ...textNode().text, fontFamily: '微软雅黑', fontStyle: 'Regular' } });
  const { html, report } = generate(textRoot(node), { fonts: [fontFace()] });
  const tag = tagOf(html, '2:2');

  // 字体走 CSS 变量，@font-face 内联子集字节。
  assert.match(tag, /font-family:var\(--font-01\)/);
  assert.doesNotMatch(tag, /data-font-missing/);
  assert.match(html, /--font-01:\s*"微软雅黑";/);
  assert.match(html, /@font-face \{\s*font-family: "微软雅黑";\s*src: url\(data:font\/ttf;base64,AAAA\) format\("truetype"\);\s*font-weight: 400;\s*font-style: normal;\s*\}/);
  assert.deepEqual(report.missingFonts, []);

  // 元数据记录字体清单，方便事后排查。
  const metadata = JSON.parse(html.match(/<script type="application\/json" id="export-metadata">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(metadata.fonts, [{ family: '微软雅黑', style: 'Regular', fallback: false }]);
});

test('family 匹配不上时用兜底字体渲染，并在节点与报告里保留原字族名', () => {
  const matched = textNode({ text: { ...textNode().text, fontFamily: '微软雅黑', fontStyle: 'Regular' } });
  const missing = textNode({
    id: '2:3',
    name: '副标题',
    text: { ...textNode().text, fontFamily: 'PingFang SC', fontStyle: 'Regular' }
  });
  const fonts = [fontFace(), fontFace({ family: 'FallbackSans', base64: 'BBBB', fallback: true })];
  const { html, report } = generate(textRoot(matched, [missing]), { fonts });

  const fallbackTag = tagOf(html, '2:3');
  assert.match(fallbackTag, /font-family:var\(--font-02\)/);
  assert.match(fallbackTag, /data-font-missing="PingFang SC"/);
  assert.match(html, /--font-02:\s*"FallbackSans";/);
  assert.match(html, /font-family: "FallbackSans";/);
  assert.deepEqual(report.missingFonts, [{ family: 'PingFang SC', usedBy: '副标题' }]);
});

test('只内嵌这一屏真正用到的字面，未被引用的字体不进产物', () => {
  const node = textNode({ text: { ...textNode().text, fontFamily: '微软雅黑', fontStyle: 'Regular' } });
  const { html } = generate(textRoot(node), {
    fonts: [fontFace(), fontFace({ family: '未被引用', base64: 'CCCC' })]
  });

  assert.match(html, /base64,AAAA/);
  assert.doesNotMatch(html, /base64,CCCC/, '没用到的字体不写进 @font-face');
  assert.doesNotMatch(html, /--font-02/);
});

test('字体包里只有 Regular 时，Bold 文本仍按设计稿字重渲染（浏览器合成粗体）', () => {
  const node = textNode({ text: { ...textNode().text, fontFamily: '微软雅黑', fontStyle: 'Bold' } });
  const { html } = generate(textRoot(node), { fonts: [fontFace({ style: 'Regular', weight: 400 })] });

  assert.match(tagOf(html, '2:2'), /font-weight:700/);
  // 嵌入的字面本身仍是 Regular，@font-face 用真实字重描述，避免误标成 700。
  assert.match(html, /--font-01:\s*"微软雅黑";/);
  assert.match(html, /font-weight: 400;/);
});

test('宽度随文字走的文本节点不换行：字体比设计稿宽时溢出而不是折行', () => {
  const auto = textNode({
    id: '2:3',
    name: '页签',
    w: 42,
    h: 19,
    text: {
      characters: '赫拉克勒斯',
      fontFamily: 'Noto Sans SC',
      fontStyle: 'Bold',
      fontWeight: 700,
      fontSize: 14,
      lineHeight: { unit: 'PIXELS', value: 19 },
      align: 'LEFT',
      verticalAlign: 'TOP',
      color: { r: 1, g: 1, b: 1, a: 1 },
      autoResize: 'WIDTH_AND_HEIGHT'
    }
  });
  const { html } = generate(textRoot(auto));
  const tag = tagOf(html, '2:3');

  // 不折行：white-space:pre，并且宽度不再写死。
  assert.match(tag, /white-space:pre(?![-\w])/);
  assert.doesNotMatch(tag, /white-space:pre-wrap/);
  assert.match(tag, /width:auto/);
});

test('文本描边（OUTSIDE／CENTER／INSIDE）与投影正确输出为 -webkit-text-stroke + paint-order 与 text-shadow', () => {
  const outside = textNode({
    id: '2:10',
    name: '数量外描边',
    text: { ...textNode().text, characters: '100' },
    stroke: {
      paint: { type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1 },
      weight: 2,
      align: 'OUTSIDE'
    },
    effects: [
      { type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.6 }, offsetX: 0, offsetY: 2, radius: 4, spread: 0 }
    ]
  });
  const center = textNode({
    id: '2:11',
    name: '居中描边',
    text: { ...textNode().text, characters: '50' },
    stroke: {
      paint: { type: 'SOLID', color: { r: 0.2, g: 0.1, b: 0 }, opacity: 1 },
      weight: 1.5,
      align: 'CENTER'
    }
  });
  const { html } = generate(textRoot(outside, [center]));
  const outTag = tagOf(html, '2:10');
  assert.match(outTag, /-webkit-text-stroke:4px var\(--color-\d{2}\)/, 'OUTSIDE 描边配合 paint-order 用 2× 线宽保住外露粗细');
  assert.match(outTag, /paint-order:stroke fill/);
  assert.match(outTag, /text-shadow:0px 2px 4px var\(--color-\d{2}\)/);

  const centerTag = tagOf(html, '2:11');
  assert.match(centerTag, /-webkit-text-stroke:1\.5px var\(--color-\d{2}\)/);
  assert.doesNotMatch(centerTag, /paint-order:stroke fill/);
});

test('定宽文本仍然换行，且不写 width:auto', () => {
  const fixed = textNode({
    id: '2:4',
    text: {
      characters: '这是一段需要按容器宽度折行的长文本',
      fontFamily: 'Microsoft YaHei',
      fontStyle: 'Regular',
      fontWeight: 400,
      fontSize: 14,
      lineHeight: { unit: 'PIXELS', value: 20 },
      align: 'LEFT',
      verticalAlign: 'TOP',
      color: { r: 1, g: 1, b: 1, a: 1 },
      autoResize: 'HEIGHT'
    }
  });
  const { html } = generate(textRoot(fixed));
  const tag = tagOf(html, '2:4');
  assert.match(tag, /white-space:pre-wrap/);
  assert.doesNotMatch(tag, /width:auto/);
});
