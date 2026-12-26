// 生成器接缝的共享夹具：报告用例（#66）与整块贴图用例（#65）原本各有一份
// 近乎逐字相同的 root／flatLayer／pngAsset／exportWith，统一放在这里。
const { generateExport } = require('../dist/generator.cjs');

const META = {
  sourceName: '导出文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

// 生成器只拼 data URI，不解码图片，字节内容不必真实。
const PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3P9wAAAABJRU5ErkJggg==';

function solid(r, g, b) {
  return { type: 'SOLID', color: { r, g, b } };
}

/** 400 × 300 的选区帧；子层坐标相对它。 */
function root(children = [], overrides = {}) {
  return {
    id: '1:2',
    name: '导出界面',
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

/** 普通图层；默认没有任何填充。 */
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

/** 已经被主线程判定为整块贴图的快照：位图以 flat:<id> 的素材注入。 */
function flatLayer(overrides = {}) {
  const id = overrides.id ?? '1:5';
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
  fontFailures = [],
  embedVfxRuntime = false,
  components = [],
  componentSkipped = []
} = {}) {
  return generateExport({
    root: root(children, rootOverrides),
    meta: META,
    assets,
    missingAssets,
    fonts,
    fontFailures,
    embedVfxRuntime,
    components,
    componentSkipped
  });
}

/** 某个节点自己的图层元素（`class="layer"` 或 `class="stage"`）标签原文。 */
function tagOf(html, nodeId) {
  const match = html.match(new RegExp(`<div class="(?:layer|stage)[^"]*"[^>]*data-node-id="${nodeId}"[^>]*>`));
  if (!match) throw new Error(`找不到节点 ${nodeId} 的图层元素`);
  return match[0];
}

/** 从导出稿顶部注释里取出固化提示词正文，用于证明「复制」与文件内容同源。 */
function promptFromHtml(html) {
  const match = html.match(
    /固化提示词 v\d+ 开始 =+ -->\s*<!--\n([\s\S]*?)\n-->\s*<!-- =+ 固化提示词 v\d+ 结束/
  );
  if (!match) throw new Error('导出稿顶部必须有固化提示词注释块');
  return match[1];
}

module.exports = {
  META,
  PIXEL_PNG,
  solid,
  root,
  layer,
  flatLayer,
  textLayer,
  pngAsset,
  exportWith,
  tagOf,
  promptFromHtml
};
