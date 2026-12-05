const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchFace, planFonts, collectFontGroups, styleWeight, styleItalic } = require('../dist/fonts.cjs');

const REGULAR = { family: 'Source Han Sans', style: 'Regular' };
const BOLD = { family: 'Source Han Sans', style: 'Bold' };
const FALLBACK = { family: 'FallbackSans', style: 'Regular', fallback: true };

function text(id, name, characters, overrides = {}) {
  return {
    id,
    name,
    visible: true,
    text: {
      characters,
      fontFamily: 'Source Han Sans',
      fontStyle: 'Regular',
      ...overrides
    },
    children: []
  };
}

function root(children) {
  return { id: '1:1', name: '画布', visible: true, children };
}

test('family 匹配忽略大小写与首尾空白；style 优先精确匹配，其次 Regular', () => {
  const faces = [BOLD, REGULAR];
  assert.equal(matchFace(faces, '  source han sans ', 'Bold'), faces[0]);
  assert.equal(matchFace(faces, 'SOURCE HAN SANS', 'bold'), faces[0]);
  assert.equal(matchFace(faces, 'Source Han Sans', 'Medium'), faces[1], '没有 Medium 时退到 Regular');
  assert.equal(matchFace(faces, 'Other Font', 'Regular'), null);
  assert.equal(matchFace([], 'Source Han Sans', 'Regular'), null);
});

test('planFonts：匹配上走字体包，匹配不上用兜底并保留原字族，同族只报一条', () => {
  const nodes = [
    text('1:2', '标题', '标题', { fontFamily: 'Source Han Sans', fontStyle: 'Bold' }),
    text('1:3', '正文一', '正文', { fontFamily: 'Missing Sans' }),
    text('1:4', '正文二', '更多', { fontFamily: 'Missing Sans' })
  ];
  const plan = planFonts(root(nodes), [REGULAR, BOLD, FALLBACK]);

  assert.deepEqual(plan.assignments['1:2'], {
    family: 'Source Han Sans',
    style: 'Bold',
    weight: 700,
    italic: false,
    embedded: true
  });
  // 未匹配的节点换成兜底字体，但保留原字族名给 data-font-missing。
  assert.equal(plan.assignments['1:3'].family, 'FallbackSans');
  assert.equal(plan.assignments['1:3'].missingFamily, 'Missing Sans');
  assert.equal(plan.assignments['1:3'].embedded, true);
  assert.deepEqual(plan.missingFonts, [{ family: 'Missing Sans', usedBy: '正文一、正文二' }]);
});

test('planFonts：没有兜底字体时仍完成分配，用系统字体名并标记未匹配', () => {
  const plan = planFonts(root([text('1:2', '标题', '标题', { fontFamily: 'PingFang SC' })]), [REGULAR]);

  assert.deepEqual(plan.assignments['1:2'], {
    family: 'PingFang SC',
    style: 'Regular',
    weight: 400,
    italic: false,
    embedded: false,
    missingFamily: 'PingFang SC'
  });
  assert.deepEqual(plan.missingFonts, [{ family: 'PingFang SC', usedBy: '标题' }]);
});

test('planFonts：字体目录为空时每个字族都进 missingFonts', () => {
  const plan = planFonts(
    root([
      text('1:2', '标题', '标题', { fontFamily: 'Font A' }),
      text('1:3', '正文', '正文', { fontFamily: 'Font B' })
    ]),
    []
  );
  assert.equal(plan.missingFonts.length, 2);
  assert.deepEqual(plan.missingFonts.map(entry => entry.family).sort(), ['Font A', 'Font B']);
});

test('collectFontGroups：只收集这一屏实际用到的字符，同字面去重，隐藏层也算', () => {
  const nodes = [
    text('1:2', '标题', '你好你好'),
    text('1:3', '隐藏层', '世界', { fontFamily: 'Missing Sans' }),
    { id: '1:4', name: '空文本', visible: true, text: { characters: '', fontFamily: 'Missing Sans' }, children: [] },
    text('1:5', '粗体', '粗体', { fontStyle: 'Bold' })
  ];
  const groups = collectFontGroups(root(nodes), [REGULAR, BOLD, FALLBACK]);
  const regular = groups.find(group => group.style === 'Regular' && group.family === 'Source Han Sans');
  const bold = groups.find(group => group.style === 'Bold');
  const fallback = groups.find(group => group.family === 'FallbackSans');

  assert.equal(regular.text, '你好', '同一字符只出现一次');
  assert.equal(bold.text, '粗体');
  assert.equal(fallback.text, '世界', '未匹配的字符归到兜底字面');
  assert.equal(groups.length, 3);
});

test('collectFontGroups：没有字体包时不产生分组，导出仍能完成', () => {
  assert.deepEqual(collectFontGroups(root([text('1:2', '标题', '标题')]), []), []);
});

test('样式名映射到 CSS 字重与斜体', () => {
  assert.equal(styleWeight('Thin'), 100);
  assert.equal(styleWeight('SemiBold Italic'), 600);
  assert.equal(styleWeight('Black'), 900);
  assert.equal(styleWeight('未知样式'), 400);
  assert.equal(styleItalic('Bold Italic'), true);
  assert.equal(styleItalic('Oblique'), true);
  assert.equal(styleItalic('Bold'), false);
});
