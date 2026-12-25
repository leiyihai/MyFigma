// #65 整块贴图判定：纯函数接缝（主线程只负责从 Figma 抽事实，判定规则都在这里）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  FLAT_INSTANCE_NODE_LIMIT,
  isForcedFlat,
  isForcedDom,
  planFlatten
} = require('../dist/flat.cjs');

let counter = 0;

/** 一个普通图层事实；默认不命中任何整块贴图条件。 */
function node(overrides = {}) {
  counter += 1;
  return {
    id: overrides.id ?? `1:${counter}`,
    name: overrides.name ?? `图层 ${counter}`,
    type: overrides.type ?? 'RECTANGLE',
    children: overrides.children ?? [],
    paints: overrides.paints ?? [],
    effects: overrides.effects ?? [],
    ...overrides
  };
}

/** 一个默认不透明、未旋转的 Frame 事实。 */
function frame(id, name, children = [], overrides = {}) {
  return node({ id, name, type: 'FRAME', opaque: true, children, ...overrides });
}

function plan(root) {
  return planFlatten(root);
}

function reasonsOf(result) {
  return result.targets.map(target => target.reason).join('|');
}

test('阈值常量可核验，覆盖后缀识别强制整块与强制拆 DOM', () => {
  assert.equal(FLAT_INSTANCE_NODE_LIMIT, 400);
  assert.equal(isForcedFlat('卡片 #flat'), true);
  assert.equal(isForcedFlat('卡片 #flat '), true);
  assert.equal(isForcedFlat('flatten 卡片'), false);
  assert.equal(isForcedDom('卡片 #dom'), true);
  assert.equal(isForcedDom('卡片#dom'), true);
  assert.equal(isForcedDom('卡片 #flat'), false);
});

test('没有命中任何条件时不产生整块贴图', () => {
  const plain = node({ id: '1:3', name: '普通块', fills: [] });
  const root = frame('1:0', '根', [plain]);
  const result = plan(root);
  assert.deepEqual(result.targets, []);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.nodeLimit, 400);
});

test('混合模式非普通时向上取最近的不透明 Frame，而不是只贴出问题层', () => {
  const leaf = node({ id: '1:3', name: '叠加层', blendMode: 'MULTIPLY' });
  const panel = frame('1:2', '面板', [leaf]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:2');
  assert.equal(result.targets[0].name, '面板');
  assert.match(result.targets[0].reason, /MULTIPLY/);
});

test('没有不透明 Frame 可当边界时退到根；不透明 Frame 才成为边界', () => {
  const leaf = node({ id: '1:3', name: '叠加层', blendMode: 'SCREEN' });
  const translucent = frame('1:2', '半透明面板', [leaf], { opaque: false });
  const root = frame('1:0', '根', [translucent]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:0');

  // 同一个图层，面板改成不透明后就近取面板。
  translucent.opaque = true;
  const nearer = plan(root);
  assert.equal(nearer.targets[0].id, '1:2');
});

test('旋转的 Frame 不作为整块边界，继续向上找', () => {
  const leaf = node({ id: '1:3', name: '叠加层', blendMode: 'DARKEN' });
  const rotated = frame('1:2', '旋转面板', [leaf], { rotation: -30 });
  const root = frame('1:0', '根', [rotated]);

  assert.equal(plan(root).targets[0].id, '1:0');
});

test('图层蒙版与布尔组合形状触发整块贴图', () => {
  const masked = node({ id: '1:3', name: '蒙版形状', isMask: true });
  const boolean = node({ id: '1:4', name: '布尔组合', type: 'BOOLEAN_OPERATION' });
  const panel = frame('1:2', '面板', [masked, boolean]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:2');
  assert.match(reasonsOf(result), /图层蒙版/);
  assert.match(reasonsOf(result), /布尔组合形状/);
});

test('噪点、纹理与玻璃效果触发整块贴图', () => {
  for (const type of ['NOISE', 'TEXTURE', 'GLASS']) {
    const effectNode = node({ id: '1:3', name: `${type} 层`, effects: [{ type }] });
    const panel = frame('1:2', '面板', [effectNode]);
    const root = frame('1:0', '根', [panel]);
    const result = plan(root);
    assert.equal(result.targets.length, 1, `${type} 应触发贴图`);
    assert.equal(result.targets[0].id, '1:2');
    assert.match(result.targets[0].reason, new RegExp(type === 'NOISE' ? '噪点' : type === 'TEXTURE' ? '纹理' : '玻璃'));
  }
});

test('普通模糊不触发；模糊与混合模式或蒙版叠加时才触发；渐进模糊单独触发', () => {
  // #62 已经把普通图层模糊与背景模糊还原成 filter／backdrop-filter，不要因为模糊本身贴图。
  const blurred = node({
    id: '1:3',
    name: '普通模糊',
    effects: [{ type: 'LAYER_BLUR', blurType: 'NORMAL' }, { type: 'BACKGROUND_BLUR', blurType: 'NORMAL' }]
  });
  const root = frame('1:0', '根', [frame('1:2', '面板', [blurred])]);
  assert.deepEqual(plan(root).targets, []);

  const blurWithBlend = node({
    id: '1:4',
    name: '模糊叠加',
    blendMode: 'MULTIPLY',
    effects: [{ type: 'LAYER_BLUR', blurType: 'NORMAL' }]
  });
  const blendResult = plan(frame('1:1', '根', [frame('1:2', '面板', [blurWithBlend])]));
  assert.match(blendResult.targets[0].reason, /模糊与混合模式叠加/);

  const blurWithMask = node({
    id: '1:5',
    name: '蒙版模糊',
    isMask: true,
    effects: [{ type: 'BACKGROUND_BLUR', blurType: 'NORMAL' }]
  });
  const maskResult = plan(frame('1:1', '根', [frame('1:2', '面板', [blurWithMask])]));
  assert.match(maskResult.targets[0].reason, /模糊与蒙版叠加/);

  const progressive = node({
    id: '1:6',
    name: '渐进模糊',
    effects: [{ type: 'LAYER_BLUR', blurType: 'PROGRESSIVE' }]
  });
  const progressiveResult = plan(frame('1:1', '根', [frame('1:2', '面板', [progressive])]));
  assert.match(progressiveResult.targets[0].reason, /渐进模糊/);
});

test('图案、视频、角度渐变、图片滤镜与填充混合模式触发整块贴图', () => {
  const cases = [
    { name: '图案', paints: [{ type: 'PATTERN' }], reason: /图案填充/ },
    { name: '视频', paints: [{ type: 'VIDEO' }], reason: /视频填充/ },
    { name: '角度渐变', paints: [{ type: 'GRADIENT_ANGULAR' }], reason: /角度／菱形渐变/ },
    { name: '菱形渐变', paints: [{ type: 'GRADIENT_DIAMOND' }], reason: /角度／菱形渐变/ },
    { name: '图片滤镜', paints: [{ type: 'IMAGE', hasFilters: true }], reason: /图片滤镜/ },
    { name: '填充混合', paints: [{ type: 'SOLID', blendMode: 'SCREEN' }], reason: /填充混合模式「SCREEN」/ }
  ];
  for (const item of cases) {
    const subject = node({ id: '1:3', name: item.name, paints: item.paints });
    const panel = frame('1:2', '面板', [subject]);
    const root = frame('1:0', '根', [panel]);
    const result = plan(root);
    assert.equal(result.targets.length, 1, `${item.name} 应触发贴图`);
    assert.equal(result.targets[0].id, '1:2');
    assert.match(result.targets[0].reason, item.reason);
  }
});

test('图片与其它填充叠加、多张图片填充触发整块贴图', () => {
  const mixed = node({
    id: '1:3',
    name: '图片叠色',
    paints: [{ type: 'SOLID' }, { type: 'IMAGE' }]
  });
  const root = frame('1:0', '根', [frame('1:2', '面板', [mixed])]);
  assert.match(plan(root).targets[0].reason, /图片与其它填充叠加/);

  const twoImages = node({
    id: '1:4',
    name: '两张图',
    paints: [{ type: 'IMAGE' }, { type: 'IMAGE' }]
  });
  const second = plan(frame('1:0', '根', [frame('1:2', '面板', [twoImages])]));
  assert.match(second.targets[0].reason, /多张图片填充/);
});

test('#flat 强制整块把目标设为图层自身，并在原因里说明覆盖', () => {
  const forced = node({ id: '1:3', name: '卡片 #flat' });
  const panel = frame('1:2', '面板', [forced]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:3');
  assert.match(result.targets[0].reason, /#flat/);
});

test('#dom 取消本层的整块触发，并记录被忽略的原因', () => {
  const forcedDom = node({ id: '1:3', name: '叠加卡片 #dom', blendMode: 'MULTIPLY' });
  const panel = frame('1:2', '面板', [forcedDom]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.deepEqual(result.targets, []);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].id, '1:3');
  assert.match(result.skipped[0].reason, /#dom/);
  assert.match(result.skipped[0].reason, /MULTIPLY/);
});

test('#dom 祖先保持 DOM：以它的下一层（子树）为位图边界，而不是只贴问题那一层', () => {
  // 路径：#dom 面板 → 卡片（GROUP，不能当边界）→ 混合模式图层。
  // 边界必须是 #dom 面板的下一层「卡片」，整棵子树一起贴图，否则叠加效果仍会错。
  const leaf = node({ id: '1:3', name: '叠加层', blendMode: 'MULTIPLY' });
  const card = node({ id: '1:4', name: '卡片', type: 'GROUP', children: [leaf] });
  const panel = frame('1:2', '面板 #dom', [card]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:4', '贴图粒度取 #dom 祖先的下一层');
  assert.equal(result.targets[0].name, '卡片');
  assert.match(result.targets[0].reason, /MULTIPLY/);
  assert.match(result.targets[0].reason, /#dom 祖先迫使以子树为单位贴图/);

  // 问题层直接挂在 #dom 祖先下时退无可退，边界就是它自己（不是它的祖先）。
  const direct = node({ id: '1:5', name: '直接叠加', blendMode: 'SCREEN' });
  const directPanel = frame('1:6', '直接面板 #dom', [direct]);
  const directResult = plan(frame('1:7', '根', [directPanel]));
  assert.equal(directResult.targets.length, 1);
  assert.equal(directResult.targets[0].id, '1:5');
  assert.match(directResult.targets[0].reason, /#dom 祖先迫使以子树为单位贴图/);
});

test('超过 400 个节点的实例子树整块贴图，400 及以下不触发', () => {
  const children = count => Array.from({ length: count }, (_, index) =>
    node({ id: `2:${index + 1}`, name: `子层 ${index + 1}`, parentId: '2:0' })
  );
  const bigInstance = node({ id: '2:0', name: '大实例', type: 'INSTANCE', children: children(400) });
  const bigRoot = frame('1:0', '根', [bigInstance]);
  const bigResult = plan(bigRoot);
  assert.equal(bigResult.targets.length, 1);
  assert.equal(bigResult.targets[0].id, '2:0');
  assert.match(bigResult.targets[0].reason, /401 个节点/);
  assert.match(bigResult.targets[0].reason, /400/);

  // 含自己 400 个节点：刚好不超阈值。
  const edgeInstance = node({ id: '3:0', name: '边界实例', type: 'INSTANCE', children: children(399) });
  const edgeRoot = frame('1:0', '根', [edgeInstance]);
  assert.deepEqual(plan(edgeRoot).targets, []);
});

test('实例节点数超阈值时优先贴实例本身，即使内部还有混合模式', () => {
  const mixedChild = node({ id: '2:500', name: '叠加子层', blendMode: 'MULTIPLY' });
  const children = [mixedChild, ...Array.from({ length: 399 }, (_, index) =>
    node({ id: `2:${index + 1}`, name: `子层 ${index + 1}` })
  )];
  const instance = node({ id: '2:0', name: '大实例', type: 'INSTANCE', children });
  const root = frame('1:0', '根', [instance]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '2:0');
  assert.match(result.targets[0].reason, /401 个节点/);
  assert.match(result.targets[0].reason, /MULTIPLY/);
});

test('多个问题落到同一个祖先时合并成一次贴图，原因去重并按文档顺序输出', () => {
  const first = node({ id: '1:4', name: '叠加一', blendMode: 'MULTIPLY' });
  const second = node({ id: '1:5', name: '叠加二', blendMode: 'MULTIPLY' });
  const third = node({ id: '1:6', name: '噪点层', effects: [{ type: 'NOISE' }] });
  const panel = frame('1:2', '面板', [first, second, third]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:2');
  // 同一个原因只写一次。
  assert.equal(result.targets[0].reason.split('图层混合模式「MULTIPLY」').length - 1, 1);
  assert.match(result.targets[0].reason, /噪点效果/);
});

test('祖先目标吸收后代目标，只保留最外层一次贴图', () => {
  const blend = node({ id: '1:4', name: '内层叠加', blendMode: 'SCREEN' });
  const inner = frame('1:3', '内层不透明面板', [blend]);
  const forced = node({ id: '1:5', name: '强制贴图 #flat' });
  const direct = node({ id: '1:6', name: '外层叠加', blendMode: 'DARKEN' });
  const outer = frame('1:2', '外层不透明面板', [inner, forced, direct]);
  const root = frame('1:0', '根', [outer]);

  const result = plan(root);
  // 外层叠加直接命中外层面板；内层叠加命中内层面板、强制贴图命中自身，
  // 但两者都在外层目标里，应合并成外层一次贴图。
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:2');
  assert.match(result.targets[0].reason, /SCREEN/);
  assert.match(result.targets[0].reason, /DARKEN/);
  assert.match(result.targets[0].reason, /#flat/);
});
test('不可见图层不触发整块贴图，也不能当位图边界', () => {
  const hiddenBlend = node({ id: '1:3', name: '隐藏叠加', blendMode: 'MULTIPLY', visible: false });
  const panel = frame('1:2', '面板', [hiddenBlend]);
  const root = frame('1:0', '根', [panel]);
  assert.deepEqual(plan(root).targets, [], '隐藏层没有需要保真的观感');

  // 隐藏的 Frame 不能当边界：可见的混合层要继续向上找。
  const blend = node({ id: '1:4', name: '可见叠加', blendMode: 'MULTIPLY' });
  const hiddenPanel = frame('1:5', '隐藏面板', [blend], { visible: false });
  const second = frame('1:1', '根', [hiddenPanel]);
  assert.equal(plan(second).targets[0].id, '1:1');
});

test('3D 模型层受保护：自动整块贴图不能选含模型的祖先把它吞掉，显式 #flat 仍遵守', () => {
  const model = node({ id: '1:10', name: '英雄模型', hasModel: true });
  const blend = node({ id: '1:11', name: '叠加光效', blendMode: 'MULTIPLY' });
  const panel = frame('1:2', '英雄展示', [model, blend]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:11', '边界停在不含模型的子树，不能吞掉英雄展示或根');
  assert.ok(!result.targets.some(t => t.id === '1:2' || t.id === '1:0' || t.id === '1:10'));

  // 含模型的超限实例也不会被自动整块吞掉。
  const filler = Array.from({ length: 400 }, (_, i) => node({ id: `2:${i + 1}`, name: `子 ${i}` }));
  const bigWithModel = node({ id: '2:0', name: '含模型大实例', type: 'INSTANCE', children: [model, ...filler] });
  const root2 = frame('1:0', '根', [bigWithModel]);
  assert.deepEqual(plan(root2).targets, []);

  // 显式 #flat 仍遵守。
  const forcedModel = node({ id: '1:20', name: '强制贴图 #flat', hasModel: true });
  const root3 = frame('1:0', '根', [forcedModel]);
  assert.equal(plan(root3).targets.length, 1);
  assert.equal(plan(root3).targets[0].id, '1:20');
});
