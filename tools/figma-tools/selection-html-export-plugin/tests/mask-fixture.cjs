// #104 矢量 Alpha 蒙版夹具：几何取真实「开奖动画」组 / 蒙版 / 开启动画素材，
// 路径以 lead 只读探针 probe2.json 记录的真实前缀开头（探针只保存了前 179 个字符），
// 其余按同一轮廓闭合，作为可重复的回归夹具；不冒充完整真实路径。
// 快照里的坐标已经是 group-local（主线程会做归一），所以蒙版在 (0,0)，
// 开启动画素材在 (-10.8019, -13.0197)，尺寸 584.8 × 471.039。
const MASK_PATH = [
  'M 560 0 L 49 0 L 43.5 6.5 L 35 6.5 L 26.5 18.5 L 17 18.5 L 0 39.5',
  'L 0 439.5 L 7.5 448 L 516 448 L 524.5 437.5 L 532 437.5 L 542 427.5',
  'L 551.5 427.5 L 560 415.5 L 565.5 415.5 L 565.5 39.5 Z'
].join(' ');

const GEOMETRY = {
  group: { x: 60, y: 60, w: 565.5, h: 448 },
  mask: { x: 0, y: 0, w: 565.5, h: 448 },
  frame: {
    x: 1.6981201171875 - 12.5,
    y: -3.5196533203125 - 9.5,
    w: 584.7999877929688,
    h: 471.03948974609375
  }
};

// 夹具用纯色，方便在浏览器里按像素核对；与真实稿的主题色无关。
const PIXEL_COLORS = {
  background: [10, 20, 30],
  left: [0, 128, 255],
  right: [255, 64, 64],
  hive: [255, 200, 0],
  clipFrame: [50, 60, 70],
  clipChild: [0, 255, 0]
};

function color([r, g, b]) {
  return { r: r / 255, g: g / 255, b: b / 255 };
}

function solid(rgb) {
  return { type: 'SOLID', color: color(rgb) };
}

/** 生成器接缝的「开奖动画」根快照：800 × 600 的选区帧，坐标自洽。 */
function maskRoot() {
  return {
    id: '157:7632',
    name: '召唤秘阵／开池前',
    kind: 'FRAME',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    visible: true,
    fill: solid(PIXEL_COLORS.background),
    fills: [solid(PIXEL_COLORS.background)],
    children: [
      {
        id: '218:12010',
        name: '开奖动画',
        kind: 'GROUP',
        x: GEOMETRY.group.x,
        y: GEOMETRY.group.y,
        w: GEOMETRY.group.w,
        h: GEOMETRY.group.h,
        visible: true,
        fill: null,
        children: [
          {
            id: '218:11990',
            name: 'Vector 2',
            kind: 'VECTOR',
            x: GEOMETRY.mask.x,
            y: GEOMETRY.mask.y,
            w: GEOMETRY.mask.w,
            h: GEOMETRY.mask.h,
            visible: true,
            // 真实蒙版是实色 Vector；这里给白色，若被误画成前景会很明显。
            fill: solid([255, 255, 255]),
            fills: [solid([255, 255, 255])],
            isMask: true,
            maskType: 'ALPHA',
            maskShape: {
              kind: 'paths',
              paths: [{ windingRule: 'NONE', data: MASK_PATH }]
            },
            children: []
          },
          {
            id: '218:12009',
            name: '开启动画素材',
            kind: 'FRAME',
            x: GEOMETRY.frame.x,
            y: GEOMETRY.frame.y,
            w: GEOMETRY.frame.w,
            h: GEOMETRY.frame.h,
            visible: true,
            fill: null,
            children: [
              {
                id: '218:12011',
                name: '中心蜂巢',
                kind: 'VECTOR',
                x: 250,
                y: 190,
                w: 60,
                h: 60,
                visible: true,
                fill: solid(PIXEL_COLORS.hive),
                children: []
              },
              {
                id: '218:12636',
                name: '门左',
                kind: 'FRAME',
                x: 20,
                y: 20,
                w: 260,
                h: 430,
                visible: true,
                fill: null,
                children: [
                  {
                    id: '218:12636:leaf',
                    name: '左门扇',
                    kind: 'VECTOR',
                    x: 0,
                    y: 0,
                    w: 260,
                    h: 430,
                    visible: true,
                    fill: solid(PIXEL_COLORS.left),
                    children: []
                  }
                ]
              },
              {
                id: '218:12634',
                name: '门右',
                kind: 'FRAME',
                x: 300,
                y: 20,
                w: 260,
                h: 430,
                visible: true,
                fill: null,
                children: [
                  {
                    id: '218:12634:leaf',
                    name: '右门扇',
                    kind: 'VECTOR',
                    x: 0,
                    y: 0,
                    w: 260,
                    h: 430,
                    visible: true,
                    fill: solid(PIXEL_COLORS.right),
                    children: []
                  }
                ]
              }
            ]
          }
        ]
      },
      {
        id: '400:1',
        name: '普通裁剪容器',
        kind: 'FRAME',
        x: 640,
        y: 20,
        w: 120,
        h: 120,
        visible: true,
        clipsContent: true,
        fill: solid(PIXEL_COLORS.clipFrame),
        children: [
          {
            id: '400:2',
            name: '溢出子层',
            kind: 'VECTOR',
            x: 80,
            y: 20,
            w: 100,
            h: 60,
            visible: true,
            fill: solid(PIXEL_COLORS.clipChild),
            children: []
          }
        ]
      }
    ]
  };
}

function maskMeta() {
  return {
    sourceName: '召唤秘阵',
    pageName: '满月秘阵',
    exportedAt: '2026-12-25T08:00:00.000Z',
    promptVersion: 'v1'
  };
}

module.exports = { MASK_PATH, GEOMETRY, PIXEL_COLORS, maskRoot, maskMeta };
