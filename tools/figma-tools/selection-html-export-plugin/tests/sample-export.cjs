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

/**
 * 保真样式夹具：渐变底色、裁剪容器、旋转卡片、虚线框、隐藏层与径向光。
 * 浏览器测试用它验证「生成出来的样式在 Chromium 里真的生效」。
 */
function featureRoot() {
  const solid = (r, g, b, opacity) => ({ type: 'SOLID', color: { r, g, b }, opacity });
  return {
    id: '2:1',
    name: '样式演示',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    visible: true,
    fill: {
      type: 'GRADIENT_LINEAR',
      gradientTransform: [[0, 1, 0.25], [0, 1, 0]],
      stops: [
        { position: 0.5, color: { r: 0.1, g: 0.2, b: 0.4, a: 1 } },
        { position: 1, color: { r: 0.4, g: 0.2, b: 0.6, a: 1 } }
      ]
    },
    children: [
      {
        id: '2:2',
        name: '裁剪容器',
        kind: 'FRAME',
        x: 20,
        y: 20,
        w: 160,
        h: 100,
        visible: true,
        clipsContent: true,
        cornerRadii: [10, 0, 10, 0],
        fill: solid(1, 1, 1),
        children: [
          { id: '2:3', name: '溢出块', kind: 'VECTOR', x: 120, y: 60, w: 120, h: 80, visible: true, fill: solid(1, 0, 0), children: [] },
          {
            id: '2:8',
            name: '嵌套帧',
            kind: 'FRAME',
            x: 10,
            y: 10,
            w: 60,
            h: 40,
            visible: true,
            fill: null,
            children: [
              { id: '2:9', name: '嵌套子层', kind: 'VECTOR', x: 5, y: 6, w: 20, h: 10, visible: true, fill: solid(0, 0, 1), children: [] }
            ]
          }
        ]
      },
      {
        id: '2:4',
        name: '旋转卡片',
        kind: 'VECTOR',
        x: 220,
        y: 40,
        w: 100,
        h: 60,
        visible: true,
        rotation: -30,
        cornerRadius: 8,
        fill: solid(0.2, 0.5, 0.9),
        effects: [{
          type: 'DROP_SHADOW',
          color: { r: 0, g: 0, b: 0, a: 0.25 },
          offsetX: 0,
          offsetY: 4,
          radius: 8,
          spread: 0
        }],
        children: []
      },
      {
        id: '2:5',
        name: '虚线框',
        kind: 'FRAME',
        x: 220,
        y: 160,
        w: 140,
        h: 80,
        visible: true,
        fill: null,
        cornerRadius: 8,
        stroke: {
          paint: { type: 'SOLID', color: { r: 0, g: 0, b: 0 } },
          weight: 2,
          align: 'INSIDE',
          dashPattern: [6, 4]
        },
        children: []
      },
      {
        id: '2:6',
        name: '隐藏层',
        kind: 'VECTOR',
        x: 20,
        y: 220,
        w: 80,
        h: 40,
        visible: false,
        fill: solid(0, 0.6, 0.2),
        children: []
      },
      {
        id: '2:7',
        name: '径向光',
        kind: 'VECTOR',
        x: 20,
        y: 150,
        w: 160,
        h: 120,
        visible: true,
        fill: {
          type: 'GRADIENT_RADIAL',
          gradientTransform: [[1, 0, 0], [0, 1, 0]],
          stops: [
            { position: 0, color: { r: 1, g: 1, b: 1, a: 1 } },
            { position: 1, color: { r: 0.4, g: 0.2, b: 0.6, a: 1 } }
          ]
        },
        children: []
      }
    ]
  };
}

/** 生成一份真实导出稿；返回 html 与 report，供断言与浏览器加载。 */
function sampleExport(overrides = {}) {
  const input = { root: sampleRoot(), meta: { ...META, ...(overrides.meta ?? {}) } };
  if (overrides.root) input.root = overrides.root(input.root);
  if (overrides.embedVfxRuntime !== undefined) input.embedVfxRuntime = overrides.embedVfxRuntime;
  return generateExport(input);
}

module.exports = { sampleRoot, sampleExport, featureRoot, META };
