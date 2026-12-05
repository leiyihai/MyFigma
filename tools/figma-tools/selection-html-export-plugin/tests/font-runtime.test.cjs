const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { prepareExportFonts, parseFontPack, emptyFontPack } = require('../dist/font-runtime.cjs');
const { decodeBase64 } = require('../dist/subset.cjs');

const SIMHEI = 'C:\\Windows\\Fonts\\simhei.ttf';

function skipReason() {
  return fs.existsSync(SIMHEI) ? false : `本机没有 ${SIMHEI}，跳过真实字体用例`;
}

function textNode(id, name, characters, fontFamily, fontStyle = 'Regular') {
  return {
    id,
    name,
    visible: true,
    text: { characters, fontFamily, fontStyle },
    children: []
  };
}

function pack(overrides = {}) {
  return {
    faces: [{ family: 'SimHei', style: 'Regular', file: 'simhei.ttf', postscriptName: 'SimHei' }],
    blobs: { 'simhei.ttf': fs.readFileSync(SIMHEI).toString('base64') },
    ...overrides
  };
}

test('损坏或缺失的字体包 JSON 退化为空包，不抛错', () => {
  assert.deepEqual(parseFontPack(''), emptyFontPack());
  assert.deepEqual(parseFontPack('{ 不是 json'), emptyFontPack());
  assert.deepEqual(parseFontPack('{"faces":[],"blobs":[]}'), emptyFontPack());
  assert.deepEqual(prepareExportFonts({ id: '1', name: '根', children: [] }, emptyFontPack()), {
    fonts: [],
    failures: []
  });
});

test('按本屏字符分组子集化：只把用到的字打进注入结果', { skip: skipReason() }, async () => {
  const root = {
    id: '1:1',
    name: '画布',
    visible: true,
    children: [textNode('1:2', '标题', '你好', 'SimHei'), textNode('1:3', '正文', '你好世界', 'SimHei')]
  };
  const { fonts, failures } = prepareExportFonts(root, pack());

  assert.deepEqual(failures, []);
  assert.equal(fonts.length, 1, '同一字面只子集化一次');
  const font = fonts[0];
  assert.equal(font.family, 'SimHei');
  assert.equal(font.style, 'Regular');
  assert.equal(font.fallback, false);
  assert.equal(font.weight, 400);
  assert.equal(font.italic, false);
  assert.ok(font.base64.length > 0);

  // 子集里只有 你/好/世/界 + .notdef。
  const fontkit = await import('fontkit');
  const subset = fontkit.create(decodeBase64(font.base64));
  assert.ok(subset.numGlyphs <= 5, `字形数应约等于用到的字符数，实际 ${subset.numGlyphs}`);
  assert.equal(subset.glyphForCodePoint('界'.codePointAt(0)).id > 0, true);
  assert.equal(subset.glyphForCodePoint('字'.codePointAt(0)).id, 0, '本屏没用到的字不进子集');
});

test('未匹配字族归到兜底字体一起子集化', { skip: skipReason() }, async () => {
  const root = {
    id: '1:1',
    name: '画布',
    visible: true,
    children: [textNode('1:2', '标题', '你好', '不存在的字族')]
  };
  const { fonts } = prepareExportFonts(root, {
    faces: [{ family: 'SimHei', style: 'Regular', file: 'simhei.ttf', postscriptName: 'SimHei', fallback: true }],
    blobs: { 'simhei.ttf': fs.readFileSync(SIMHEI).toString('base64') }
  });
  assert.equal(fonts.length, 1);
  assert.equal(fonts[0].family, 'SimHei');
  assert.equal(fonts[0].fallback, true);
});

test('单个字面失败只记入 failures，不影响其它字面', { skip: skipReason() }, () => {
  const root = {
    id: '1:1',
    name: '画布',
    visible: true,
    children: [textNode('1:2', '标题', '你好', 'SimHei'), textNode('1:3', '正文', '正文', 'Broken')]
  };
  const { fonts, failures } = prepareExportFonts(root, {
    faces: [
      { family: 'SimHei', style: 'Regular', file: 'simhei.ttf' },
      { family: 'Broken', style: 'Regular', file: 'missing.ttf' }
    ],
    blobs: { 'simhei.ttf': fs.readFileSync(SIMHEI).toString('base64') }
  });

  assert.equal(fonts.length, 1);
  assert.equal(fonts[0].family, 'SimHei');
  assert.equal(failures.length, 1);
  assert.equal(failures[0].family, 'Broken');
  // 字体运行时与生成器共用 FontFailure 类型：字段是 reason，不再靠面板手工改名。
  assert.match(failures[0].reason, /缺少字体文件/);
});
