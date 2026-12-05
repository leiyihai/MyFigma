/**
 * 字体子集化（只在插件 UI 线程运行，不进生成器）。
 *
 * fontkit 3 的 `font.createSubset()` 输出是给 PDF 内嵌用的裸 sfnt：只有 glyf/loca/hmtx 等
 * 字形表，没有 cmap/name/OS2/post，浏览器无法据此把字符映射到字形。因此这里在 fontkit
 * 子集化结果上补回这四张表并重新计算校验和，得到可直接写进 @font-face 的 TrueType 字体。
 *
 * 字体来源只支持 TrueType 轮廓（glyf）；CFF/OTF 在构建期就会被跳过。
 */
import { create, type Font } from 'fontkit';

export type SubsetResult = {
  /** 子集字体的 base64，直接用于 `src: url(data:font/ttf;base64,…)`。 */
  base64: string;
  /** 子集字体字节数，用于报告与调试。 */
  bytes: number;
  /** 字体里确实没有字形、被跳过的字符。 */
  missingCharacters: string;
  format: 'truetype';
};

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 纯 JS base64 编码：不依赖 atob/btoa，主线程与 UI 都能用。 */
export function encodeBase64(bytes: Uint8Array): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;
    output += BASE64_ALPHABET[first >> 2];
    output += BASE64_ALPHABET[((first & 3) << 4) | (second >> 4)];
    output += index + 1 < bytes.length ? BASE64_ALPHABET[((second & 15) << 2) | (third >> 6)] : '=';
    output += index + 2 < bytes.length ? BASE64_ALPHABET[third & 63] : '=';
  }
  return output;
}

/** 纯 JS base64 解码。 */
export function decodeBase64(text: string): Uint8Array {
  const clean = String(text || '').replace(/[^A-Za-z0-9+/]/g, '');
  const length = Math.floor((clean.length * 3) / 4);
  const bytes = new Uint8Array(length);
  let byteIndex = 0;
  for (let index = 0; index < clean.length; index += 4) {
    const a = BASE64_ALPHABET.indexOf(clean[index]);
    const b = BASE64_ALPHABET.indexOf(clean[index + 1]);
    const c = index + 2 < clean.length ? BASE64_ALPHABET.indexOf(clean[index + 2]) : -1;
    const d = index + 3 < clean.length ? BASE64_ALPHABET.indexOf(clean[index + 3]) : -1;
    if (byteIndex < length) bytes[byteIndex++] = (a << 2) | (b >> 4);
    if (c >= 0 && byteIndex < length) bytes[byteIndex++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0 && byteIndex < length) bytes[byteIndex++] = ((c & 3) << 6) | d;
  }
  return bytes;
}

/** 选中字体文件里的一个字面；.ttc 集合按 postscriptName 取，取不到时用第一张。 */
function openFont(bytes: Uint8Array, postscriptName?: string): Font {
  const parsed = create(bytes) as Font;
  if (!parsed.fonts || parsed.fonts.length === 0) return parsed;
  if (postscriptName) {
    const matched = parsed.getFont?.(postscriptName);
    if (matched) return matched;
  }
  return parsed.fonts[0];
}

/* ---------------- sfnt 读写 ---------------- */

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function tableTag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/** 读 sfnt 表目录：字体字节 → 表 tag 到表字节的映射。 */
function parseSfnt(bytes: Uint8Array): { version: number; tables: Map<string, Uint8Array> } {
  const view = viewOf(bytes);
  const version = view.getUint32(0);
  const count = view.getUint16(4);
  const tables = new Map<string, Uint8Array>();
  for (let index = 0; index < count; index += 1) {
    const record = 12 + index * 16;
    const tag = tableTag(bytes, record);
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    tables.set(tag, bytes.subarray(offset, offset + length));
  }
  return { version, tables };
}

/** 表校验和：按 4 字节大端累加，末尾补 0。 */
function sum32(bytes: Uint8Array): number {
  let sum = 0;
  const padded = Math.ceil(bytes.length / 4) * 4;
  for (let index = 0; index < padded; index += 4) {
    let word = 0;
    for (let byte = 0; byte < 4; byte += 1) {
      word = ((word << 8) | (index + byte < bytes.length ? bytes[index + byte] : 0)) >>> 0;
    }
    sum = (sum + word) >>> 0;
  }
  return sum >>> 0;
}

function tableChecksum(tag: string, data: Uint8Array): number {
  if (tag !== 'head') return sum32(data);
  const copy = Uint8Array.from(data);
  viewOf(copy).setUint32(8, 0);
  return sum32(copy);
}

/** 把若干表组装成非法校验和的 sfnt，再回填 head.checkSumAdjustment。 */
function writeSfnt(version: number, tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort();
  const count = tags.length;
  const headerSize = 12 + count * 16;
  let offset = headerSize;
  const records = tags.map(tag => {
    const data = tables.get(tag) as Uint8Array;
    const record = { tag, data, offset };
    offset += (data.length + 3) & ~3;
    return record;
  });
  const output = new Uint8Array(offset);
  const view = viewOf(output);
  view.setUint32(0, version);
  view.setUint16(4, count);
  const power = Math.floor(Math.log2(count));
  const searchRange = 16 * 2 ** power;
  view.setUint16(6, searchRange);
  view.setUint16(8, power);
  view.setUint16(10, count * 16 - searchRange);

  let recordOffset = 12;
  for (const record of records) {
    for (let index = 0; index < 4; index += 1) output[recordOffset + index] = record.tag.charCodeAt(index);
    view.setUint32(recordOffset + 4, tableChecksum(record.tag, record.data));
    view.setUint32(recordOffset + 8, record.offset);
    view.setUint32(recordOffset + 12, record.data.length);
    output.set(record.data, record.offset);
    recordOffset += 16;
  }

  const head = records.find(record => record.tag === 'head');
  if (head) {
    const adjustment = (0xb1b0afba - sum32(output)) >>> 0;
    viewOf(output).setUint32(head.offset + 8, adjustment);
  }
  return output;
}

/* ---------------- cmap ---------------- */

type CmapPair = { cp: number; gid: number };

/** 把排序后的码点合并成「码点连续且字形 id 也连续」的段，避免每个字一条记录。 */
function groupPairs(pairs: CmapPair[]): { start: number; end: number; startGid: number }[] {
  const groups: { start: number; end: number; startGid: number }[] = [];
  for (const pair of pairs) {
    const last = groups[groups.length - 1];
    if (last && pair.cp === last.end + 1 && pair.gid === last.startGid + (last.end - last.start) + 1) {
      last.end = pair.cp;
    } else {
      groups.push({ start: pair.cp, end: pair.cp, startGid: pair.gid });
    }
  }
  return groups;
}

/** format 4：BMP 字符的码点 → 字形映射。 */
function cmapFormat4(pairs: CmapPair[]): Uint8Array {
  const segments = groupPairs(pairs).map(group => ({
    start: group.start,
    end: group.end,
    delta: (group.startGid - group.start) & 0xffff
  }));
  // 末段 0xFFFF → 0xFFFF 是规范要求的哨兵。
  segments.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const segmentCount = segments.length;
  const length = 16 + segmentCount * 8;
  const table = new Uint8Array(length);
  const view = viewOf(table);
  view.setUint16(0, 4);
  view.setUint16(2, length);
  view.setUint16(4, 0);
  view.setUint16(6, segmentCount * 2);
  const power = Math.floor(Math.log2(segmentCount));
  const searchRange = 2 * 2 ** power;
  view.setUint16(8, searchRange);
  view.setUint16(10, power);
  view.setUint16(12, segmentCount * 2 - searchRange);

  let offset = 14;
  for (const segment of segments) {
    view.setUint16(offset, segment.end);
    offset += 2;
  }
  view.setUint16(offset, 0);
  offset += 2;
  for (const segment of segments) {
    view.setUint16(offset, segment.start);
    offset += 2;
  }
  for (const segment of segments) {
    view.setUint16(offset, segment.delta);
    offset += 2;
  }
  for (let index = 0; index < segmentCount; index += 1) {
    view.setUint16(offset, 0);
    offset += 2;
  }
  return table;
}

/** format 12：补充平面（> 0xFFFF）字符。 */
function cmapFormat12(pairs: CmapPair[]): Uint8Array {
  const groups = groupPairs(pairs);
  const length = 16 + groups.length * 12;
  const table = new Uint8Array(length);
  const view = viewOf(table);
  view.setUint16(0, 12);
  view.setUint16(2, 0);
  view.setUint32(4, length);
  view.setUint32(8, 0);
  view.setUint32(12, groups.length);
  let offset = 16;
  for (const group of groups) {
    view.setUint32(offset, group.start);
    view.setUint32(offset + 4, group.end);
    view.setUint32(offset + 8, group.startGid);
    offset += 12;
  }
  return table;
}

/** 组合成 cmap 表：BMP 用 format 4，补充平面用 format 12。 */
function buildCmap(pairs: CmapPair[]): Uint8Array {
  const sorted = [...pairs].filter(pair => Number.isFinite(pair.cp) && pair.cp >= 0).sort((left, right) => left.cp - right.cp);
  const bmp = sorted.filter(pair => pair.cp <= 0xffff && pair.cp !== 0xffff);
  const supplementary = sorted.filter(pair => pair.cp > 0xffff);
  const sub4 = bmp.length > 0 ? cmapFormat4(bmp) : null;
  const sub12 = supplementary.length > 0 ? cmapFormat12(supplementary) : null;

  const records: { platformID: number; encodingID: number; sub: Uint8Array }[] = [];
  if (sub4) records.push({ platformID: 3, encodingID: 1, sub: sub4 });
  if (sub12) records.push({ platformID: 3, encodingID: 10, sub: sub12 });

  const headerSize = 4 + records.length * 8;
  let offset = headerSize;
  for (const record of records) {
    offset += (record.sub.length + 3) & ~3;
  }
  const table = new Uint8Array(offset);
  const view = viewOf(table);
  view.setUint16(0, 0);
  view.setUint16(2, records.length);
  let header = 4;
  let dataOffset = headerSize;
  for (const record of records) {
    view.setUint16(header, record.platformID);
    view.setUint16(header + 2, record.encodingID);
    view.setUint32(header + 4, dataOffset);
    table.set(record.sub, dataOffset);
    dataOffset += (record.sub.length + 3) & ~3;
    header += 8;
  }
  return table;
}

/* ---------------- name / OS2 / post ---------------- */

function utf16be(value: string): Uint8Array {
  const points = [...value];
  const bytes = new Uint8Array(points.length * 2);
  let offset = 0;
  for (const character of points) {
    const code = character.codePointAt(0) as number;
    bytes[offset++] = (code >> 8) & 0xff;
    bytes[offset++] = code & 0xff;
  }
  return bytes;
}

function asciiBytes(value: string, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = index < value.length ? value.charCodeAt(index) & 0x7f : 0;
  return bytes;
}

/** 最小 name 表：family / subfamily / full / postscript 四条记录。 */
function buildName(font: Font): Uint8Array {
  const family = font.familyName || 'Subset Font';
  const style = font.subfamilyName || 'Regular';
  const full = font.fullName || `${family} ${style}`;
  const postscript = (font.postscriptName || family.replace(/[^A-Za-z0-9-]/g, '')).slice(0, 63) || 'SubsetFont';
  const records = [
    { nameID: 1, value: family },
    { nameID: 2, value: style },
    { nameID: 4, value: full },
    { nameID: 6, value: postscript }
  ];
  const encoded = records.map(record => ({ nameID: record.nameID, bytes: utf16be(record.value) }));
  const stringOffset = 6 + encoded.length * 12;
  let total = stringOffset;
  for (const record of encoded) total += record.bytes.length;
  const table = new Uint8Array(total);
  const view = viewOf(table);
  view.setUint16(0, 0);
  view.setUint16(2, encoded.length);
  view.setUint16(4, stringOffset);
  let recordOffset = 6;
  let dataOffset = stringOffset;
  for (const record of encoded) {
    view.setUint16(recordOffset, 3);
    view.setUint16(recordOffset + 2, 1);
    view.setUint16(recordOffset + 4, 0x0409);
    view.setUint16(recordOffset + 6, record.nameID);
    view.setUint16(recordOffset + 8, record.bytes.length);
    // name 表的字符串偏移是相对字符串存储区起点，不是相对表头。
    view.setUint16(recordOffset + 10, dataOffset - stringOffset);
    table.set(record.bytes, dataOffset);
    dataOffset += record.bytes.length;
    recordOffset += 12;
  }
  return table;
}

function fsTypeBits(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const flags = (value ?? {}) as Record<string, boolean>;
  let bits = 0;
  if (flags.noEmbedding) bits |= 0x0002;
  if (flags.viewOnly) bits |= 0x0004;
  if (flags.editable) bits |= 0x0008;
  if (flags.noSubsetting) bits |= 0x0100;
  if (flags.bitmapOnly) bits |= 0x0200;
  return bits;
}

function fsSelectionBits(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const flags = (value ?? {}) as Record<string, boolean>;
  let bits = 0;
  for (const [name, mask] of [
    ['italic', 0x0001],
    ['underscore', 0x0002],
    ['negative', 0x0004],
    ['outlined', 0x0008],
    ['strikeout', 0x0010],
    ['bold', 0x0020],
    ['regular', 0x0040],
    ['useTypoMetrics', 0x0080],
    ['wws', 0x0100],
    ['oblique', 0x0200]
  ] as const) {
    if (flags[name]) bits |= mask;
  }
  return bits;
}

function integer(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
}

/**
 * OS/2 表：从原字体解析出的量取度量，缺字段时用保守默认值。
 * 只改 usFirstCharIndex / usLastCharIndex，其余保持原字体的度量与嵌入限制。
 */
function buildOs2(font: Font, pairs: CmapPair[]): Uint8Array {
  const table = new Uint8Array(96);
  const view = viewOf(table);
  const os2 = (font['OS/2'] ?? {}) as Record<string, unknown>;
  const bmpCodes = pairs.map(pair => pair.cp).filter(code => code <= 0xffff);
  const first = bmpCodes.length > 0 ? Math.min(...bmpCodes) : 0xffff;
  const last = bmpCodes.length > 0 ? Math.max(...bmpCodes) : 0xffff;
  const panose = Array.isArray(os2.panose) ? (os2.panose as number[]) : [];
  const unicodeRange = Array.isArray(os2.ulCharRange) ? (os2.ulCharRange as number[]) : [];
  const codePageRange = Array.isArray(os2.codePageRange) ? (os2.codePageRange as number[]) : [];

  view.setUint16(0, 4);
  view.setInt16(2, integer(os2.xAvgCharWidth, 500));
  view.setUint16(4, integer(os2.usWeightClass, 400));
  view.setUint16(6, integer(os2.usWidthClass, 5));
  view.setUint16(8, fsTypeBits(os2.fsType));
  view.setInt16(10, integer(os2.ySubscriptXSize, 0));
  view.setInt16(12, integer(os2.ySubscriptYSize, 0));
  view.setInt16(14, integer(os2.ySubscriptXOffset, 0));
  view.setInt16(16, integer(os2.ySubscriptYOffset, 0));
  view.setInt16(18, integer(os2.ySuperscriptXSize, 0));
  view.setInt16(20, integer(os2.ySuperscriptYSize, 0));
  view.setInt16(22, integer(os2.ySuperscriptXOffset, 0));
  view.setInt16(24, integer(os2.ySuperscriptYOffset, 0));
  view.setInt16(26, integer(os2.yStrikeoutSize, 0));
  view.setInt16(28, integer(os2.yStrikeoutPosition, 0));
  view.setInt16(30, integer(os2.sFamilyClass, 0));
  for (let index = 0; index < 10; index += 1) table[32 + index] = panose[index] ?? 0;
  for (let index = 0; index < 4; index += 1) view.setUint32(42 + index * 4, unicodeRange[index] ?? 0);
  table.set(asciiBytes(typeof os2.vendorID === 'string' ? os2.vendorID : 'NONE', 4), 58);
  view.setUint16(62, fsSelectionBits(os2.fsSelection));
  view.setUint16(64, first);
  view.setUint16(66, last);
  const ascent = integer(os2.typoAscender, font.ascent ?? 0);
  const descent = integer(os2.typoDescender, font.descent ?? 0);
  view.setInt16(68, ascent);
  view.setInt16(70, descent);
  view.setInt16(72, integer(os2.typoLineGap, font.lineGap ?? 0));
  view.setUint16(74, integer(os2.winAscent, Math.max(0, ascent)));
  view.setUint16(76, integer(os2.winDescent, Math.max(0, -descent)));
  view.setUint32(78, codePageRange[0] ?? 0);
  view.setUint32(82, codePageRange[1] ?? 0);
  view.setInt16(86, integer(os2.xHeight, Math.max(0, ascent)));
  view.setInt16(88, integer(os2.capHeight, Math.max(0, ascent)));
  view.setUint16(90, integer(os2.defaultChar, 0));
  view.setUint16(92, integer(os2.breakChar, 32));
  view.setUint16(94, integer(os2.maxContent, 1));
  return table;
}

/** post 3.0：不含字形名，浏览器与 OTS 都接受。 */
function buildPost(font: Font): Uint8Array {
  const table = new Uint8Array(32);
  const view = viewOf(table);
  const post = (font.post ?? {}) as Record<string, unknown>;
  view.setUint32(0, 0x00030000);
  view.setInt32(4, Math.round(integer(post.italicAngle, 0) * 65536));
  view.setInt16(8, integer(post.underlinePosition, -100));
  view.setInt16(10, integer(post.underlineThickness, 50));
  return table;
}

/* ---------------- 对外入口 ---------------- */

/**
 * 把字体文件按 `characters` 子集化成可直接内嵌的 TrueType 字节。
 * characters 里字体不支持的字符会被跳过，并在 missingCharacters 里返回。
 */
export function subsetFont(bytes: Uint8Array, characters: string, options: { postscriptName?: string } = {}): SubsetResult {
  const font = openFont(bytes, options.postscriptName);
  const tables = font.directory.tables;
  if (tables['CFF ']) throw new Error('暂不支持 CFF/OTF 字体子集化');
  if (!tables.glyf) throw new Error('字体没有 TrueType 轮廓（glyf），无法子集化');

  const subset = font.createSubset();
  const included: { cp: number; glyphId: number }[] = [];
  const missing: string[] = [];
  for (const character of new Set([...String(characters || '')])) {
    const cp = character.codePointAt(0) as number;
    const glyph = font.glyphForCodePoint(cp);
    if (!glyph || !glyph.id) {
      missing.push(character);
      continue;
    }
    subset.includeGlyph(glyph);
    included.push({ cp, glyphId: glyph.id });
  }

  const raw = subset.encode();
  const parsed = parseSfnt(raw);
  // 复合字形可能引入额外字形，映射要在 encode 之后再读。
  const pairs: CmapPair[] = included
    .map(item => ({ cp: item.cp, gid: subset.mapping[item.glyphId] }))
    .filter(pair => typeof pair.gid === 'number' && pair.gid >= 0);

  parsed.tables.set('cmap', buildCmap(pairs));
  parsed.tables.set('name', buildName(font));
  parsed.tables.set('OS/2', buildOs2(font, pairs));
  parsed.tables.set('post', buildPost(font));
  const output = writeSfnt(parsed.version || 0x00010000, parsed.tables);

  return { base64: encodeBase64(output), bytes: output.length, missingCharacters: missing.join(''), format: 'truetype' };
}
