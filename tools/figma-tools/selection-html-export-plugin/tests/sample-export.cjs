// 生成器接缝的公共夹具：一份三层的选区帧快照 + 固定的导出上下文。
// 生成器与浏览器测试共用同一份夹具，避免两处各写一套期望。
const { generateExport } = require('../dist/generator.cjs');

const META = {
  sourceName: '示例文件',
  pageName: '主页面',
  exportedAt: '2026-12-05T08:00:00.000Z',
  promptVersion: 'v1'
};

/** 一个 800 × 600 的选区帧：标题文本、底板矩形、以及底板里的按钮。 */
function sampleRoot() {
  return {
    id: '1:2',
    name: '主界面',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    visible: true,
    fill: { type: 'SOLID', color: { r: 0.10196078431372549, g: 0.10196078431372549, b: 0.12156862745098039 } },
    children: [
      {
        id: '1:3',
        name: '标题文本',
        kind: 'TEXT',
        x: 24,
        y: 16,
        w: 320,
        h: 40,
        visible: true,
        fill: null,
        children: []
      },
      {
        id: '1:4',
        name: '底板',
        kind: 'VECTOR',
        x: 40,
        y: 80,
        w: 400,
        h: 240,
        visible: true,
        fill: { type: 'SOLID', color: { r: 1, g: 0.4, b: 0.2 }, opacity: 0.5 },
        children: [
          {
            id: '1:5',
            name: '按钮 底',
            kind: 'VECTOR',
            x: 16,
            y: 24,
            w: 120,
            h: 44,
            visible: true,
            fill: { type: 'SOLID', color: { r: 0, g: 0.5, b: 1 } },
            children: []
          }
        ]
      }
    ]
  };
}

/** 生成一份真实导出稿；返回 html 与 report，供断言与浏览器加载。 */
function sampleExport(overrides = {}) {
  const input = { root: sampleRoot(), meta: { ...META, ...(overrides.meta ?? {}) } };
  if (overrides.root) input.root = overrides.root(input.root);
  return generateExport(input);
}

module.exports = { sampleRoot, sampleExport, META };
