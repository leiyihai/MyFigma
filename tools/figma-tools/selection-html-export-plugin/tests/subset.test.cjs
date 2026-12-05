const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { subsetFont, encodeBase64, decodeBase64 } = require('../dist/subset.cjs');

const SIMHEI = 'C:\\Windows\\Fonts\\simhei.ttf';
const SIMSUN = 'C:\\Windows\\Fonts\\simsun.ttc';

function skipReason(file) {
  return fs.existsSync(file) ? false : `本机没有 ${file}，跳过真实字体用例`;
}

test('base64 编解码可往返，且不依赖 atob/btoa', () => {
  const bytes = Uint8Array.from([0, 1, 2, 253, 254, 255, 65, 66]);
  assert.deepEqual([...decodeBase64(encodeBase64(bytes))], [...bytes]);
  assert.equal(encodeBase64(Uint8Array.from([0])), 'AA==');
  assert.deepEqual([...decodeBase64('AA==')], [0]);
});

test('子集只含用到的字符，补回 cmap 后能重新解析出字形', { skip: skipReason(SIMHEI) }, async () => {
  const source = Uint8Array.from(fs.readFileSync(SIMHEI));
  const result = subsetFont(source, '你好ABC');
  const fontkit = await import('fontkit');
  const subset = fontkit.create(decodeBase64(result.base64));

  // 体积远小于整包字体：整包近 10MB，五个字符的子集只有几 KB。
  assert.ok(result.bytes > 0);
  assert.ok(result.bytes < 100 * 1024, `子集应远小于整包字体，实际 ${result.bytes} 字节`);
  assert.ok(result.bytes < source.length / 100);

  // 子集字体有 cmap/name，浏览器才能把字符映射到字形。
  assert.ok(subset.cmap, '子集字体必须有 cmap');
  assert.equal(subset.familyName, 'SimHei');
  assert.ok(subset.numGlyphs <= 6, `字形数应约等于用到的字符数，实际 ${subset.numGlyphs}`);
  for (const character of '你好ABC') {
    assert.notEqual(subset.glyphForCodePoint(character.codePointAt(0)).id, 0, `${character} 应有字形`);
  }
  // 没用到的字符不应在 cmap 里。
  assert.equal(subset.glyphForCodePoint('Z'.codePointAt(0)).id, 0, '未使用的字符不应进入子集');
});

test('子集结果比整包字体小两个数量级以上，且缺字不中断', { skip: skipReason(SIMHEI) }, () => {
  const source = Uint8Array.from(fs.readFileSync(SIMHEI));
  const many = subsetFont(source, '中文字体子集化测试，标点符号！');
  const few = subsetFont(source, '中');
  assert.ok(many.bytes > few.bytes, '字符越多子集越大');
  assert.ok(many.bytes < 200 * 1024);

  // 私用区里没有字形的字符会被跳过并如实返回，而不是抛错。
  const missing = subsetFont(source, '中\u{10FFFD}');
  assert.equal(missing.missingCharacters, '\u{10FFFD}');
  assert.ok(missing.base64.length > 0);
});

test('从 .ttc 里按 PostScript 名取出指定字面再子集化', { skip: skipReason(SIMSUN) }, async () => {
  const source = Uint8Array.from(fs.readFileSync(SIMSUN));
  const fontkit = await import('fontkit');
  const collection = fontkit.create(source);
  assert.ok(Array.isArray(collection.fonts) && collection.fonts.length > 0, 'simsun.ttc 应是字体集合');

  const target = collection.fonts[0];
  const result = subsetFont(source, '宋体测试', { postscriptName: target.postscriptName });
  const subset = fontkit.create(decodeBase64(result.base64));
  assert.equal(subset.postscriptName, target.postscriptName);
  assert.notEqual(subset.glyphForCodePoint('宋'.codePointAt(0)).id, 0);
});

test('空文本仍产出可解析的最小字体，不抛错', { skip: skipReason(SIMHEI) }, async () => {
  const source = Uint8Array.from(fs.readFileSync(SIMHEI));
  const result = subsetFont(source, '');
  const fontkit = await import('fontkit');
  const subset = fontkit.create(decodeBase64(result.base64));
  assert.equal(subset.numGlyphs, 1, '只保留 .notdef');
  assert.ok(result.bytes > 0);
});
