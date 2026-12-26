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

test('图层混合模式不再是整块贴图触发条件（首批支持与不支持的都保持 DOM）', () => {
  for (const blendMode of ['COLOR_DODGE', 'SCREEN', 'LINEAR_DODGE', 'MULTIPLY', 'DARKEN', 'OVERLAY']) {
    const leaf = node({ id: '1:3', name: '混合层', blendMode });
    const panel = frame('1:2', '面板', [leaf]);
    const root = frame('1:0', '根', [panel]);
    assert.deepEqual(plan(root).targets, [], `${blendMode} 不应触发整块贴图`);
  }
});

test('普通模糊叠加混合模式也不再触发整块贴图（两个旧触发都拆开：模糊不触发、混合不触发）', () => {
  for (const blendMode of ['SCREEN', 'MULTIPLY']) {
    const blurWithBlend = node({
      id: '1:4',
      name: '模糊叠加',
      blendMode,
      effects: [{ type: 'LAYER_BLUR', blurType: 'NORMAL' }]
    });
    const result = plan(frame('1:1', '根', [frame('1:2', '面板', [blurWithBlend])]));
    assert.deepEqual(result.targets, [], `${blendMode} + 普通模糊不应触发整块贴图`);
  }
});

test('混合模式 Frame 仍不能当整块贴图边界：不支持的混合向上找根，支持的混合停在内部不吞掉混合层', () => {
  const noise = node({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE' }] });
  const unsupportedPanel = frame('1:2', '正片叠底面板', [noise], { blendMode: 'MULTIPLY' });
  const root = frame('1:0', '根', [unsupportedPanel]);
  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:0', '不支持的混合模式 Frame 不作边界，继续向上找根');

  // 受保护的支持混合模式（COLOR_DODGE）不能被祖先吞掉：噪点层停在混合面板内部。
  const innerNoise = node({ id: '1:5', name: '内部噪点', effects: [{ type: 'NOISE' }] });
  const protectedPanel = frame('1:4', '颜色减淡面板', [innerNoise], { blendMode: 'COLOR_DODGE' });
  const protectedRoot = frame('1:1', '根', [protectedPanel]);
  const protectedResult = plan(protectedRoot);
  assert.equal(protectedResult.targets.length, 1);
  assert.equal(protectedResult.targets[0].id, '1:5', '受保护混合面板与根都保持 DOM');
});

test('显式 #flat 仍可强制整块贴图带混合模式的图层（设计者覆盖优先）', () => {
  const leaf = node({ id: '1:3', name: '光效 #flat', blendMode: 'COLOR_DODGE' });
  const root = frame('1:0', '根', [leaf]);
  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:3');
  assert.match(result.targets[0].reason, /#flat/);
});

test('其它触发条件仍向上取最近的不透明 Frame，而不是只贴出问题层', () => {
  const leaf = node({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE' }] });
  const panel = frame('1:2', '面板', [leaf]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:2');
  assert.equal(result.targets[0].name, '面板');
  assert.match(result.targets[0].reason, /噪点效果/);
});

test('没有不透明 Frame 可当边界时退到根；不透明 Frame 才成为边界', () => {
  const leaf = node({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE' }] });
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
  const leaf = node({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE' }] });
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

test('普通模糊不触发；模糊与蒙版叠加、渐进模糊单独触发', () => {
  // #62 已经把普通图层模糊与背景模糊还原成 filter／backdrop-filter，不要因为模糊本身贴图。
  const blurred = node({
    id: '1:3',
    name: '普通模糊',
    effects: [{ type: 'LAYER_BLUR', blurType: 'NORMAL' }, { type: 'BACKGROUND_BLUR', blurType: 'NORMAL' }]
  });
  const root = frame('1:0', '根', [frame('1:2', '面板', [blurred])]);
  assert.deepEqual(plan(root).targets, []);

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
  const forcedDom = node({ id: '1:3', name: '噪点卡片 #dom', effects: [{ type: 'NOISE' }] });
  const panel = frame('1:2', '面板', [forcedDom]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.deepEqual(result.targets, []);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].id, '1:3');
  assert.match(result.skipped[0].reason, /#dom/);
  assert.match(result.skipped[0].reason, /噪点效果/);
});

test('#dom 祖先保持 DOM：以它的下一层（子树）为位图边界，而不是只贴问题那一层', () => {
  // 路径：#dom 面板 → 卡片（GROUP，不能当边界）→ 噪点图层。
  // 边界必须是 #dom 面板的下一层「卡片」，整棵子树一起贴图，否则噪点效果仍会错。
  const leaf = node({ id: '1:3', name: '噪点层', effects: [{ type: 'NOISE' }] });
  const card = node({ id: '1:4', name: '卡片', type: 'GROUP', children: [leaf] });
  const panel = frame('1:2', '面板 #dom', [card]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:4', '贴图粒度取 #dom 祖先的下一层');
  assert.equal(result.targets[0].name, '卡片');
  assert.match(result.targets[0].reason, /噪点效果/);
  assert.match(result.targets[0].reason, /#dom 祖先迫使以子树为单位贴图/);

  // 问题层直接挂在 #dom 祖先下时退无可退，边界就是它自己（不是它的祖先）。
  const direct = node({ id: '1:5', name: '直接噪点', effects: [{ type: 'NOISE' }] });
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

test('实例节点数超阈值时优先贴实例本身，即使内部还有噪点触发', () => {
  const mixedChild = node({ id: '2:500', name: '噪点子层', effects: [{ type: 'NOISE' }] });
  const children = [mixedChild, ...Array.from({ length: 399 }, (_, index) =>
    node({ id: `2:${index + 1}`, name: `子层 ${index + 1}` })
  )];
  const instance = node({ id: '2:0', name: '大实例', type: 'INSTANCE', children });
  const root = frame('1:0', '根', [instance]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '2:0');
  assert.match(result.targets[0].reason, /401 个节点/);
  assert.match(result.targets[0].reason, /噪点效果/);
});

test('多个问题落到同一个祖先时合并成一次贴图，原因去重并按文档顺序输出', () => {
  const first = node({ id: '1:4', name: '图案一', paints: [{ type: 'PATTERN' }] });
  const second = node({ id: '1:5', name: '图案二', paints: [{ type: 'PATTERN' }] });
  const third = node({ id: '1:6', name: '噪点层', effects: [{ type: 'NOISE' }] });
  const panel = frame('1:2', '面板', [first, second, third]);
  const root = frame('1:0', '根', [panel]);

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:2');
  // 同一个原因只写一次。
  assert.equal(result.targets[0].reason.split('图案填充').length - 1, 1);
  assert.match(result.targets[0].reason, /图案填充/);
  assert.match(result.targets[0].reason, /噪点效果/);
});

test('祖先目标吸收后代目标，只保留最外层一次贴图', () => {
  const noise = node({ id: '1:4', name: '内层噪点', effects: [{ type: 'NOISE' }] });
  const inner = frame('1:3', '内层不透明面板', [noise]);
  const forced = node({ id: '1:5', name: '强制贴图 #flat' });
  const direct = node({ id: '1:6', name: '外层图案', paints: [{ type: 'PATTERN' }] });
  const outer = frame('1:2', '外层不透明面板', [inner, forced, direct]);
  const root = frame('1:0', '根', [outer]);

  const result = plan(root);
  // 外层图案直接命中外层面板；内层噪点命中内层面板、强制贴图命中自身，
  // 但两者都在外层目标里，应合并成外层一次贴图。
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '1:2');
  assert.match(result.targets[0].reason, /图案填充/);
  assert.match(result.targets[0].reason, /噪点效果/);
  assert.match(result.targets[0].reason, /#flat/);
});
test('不可见图层及其子孙都不触发整块贴图', () => {
  const hiddenNoise = node({ id: '1:3', name: '隐藏噪点', effects: [{ type: 'NOISE' }], visible: false });
  const panel = frame('1:2', '面板', [hiddenNoise]);
  const root = frame('1:0', '根', [panel]);
  assert.deepEqual(plan(root).targets, [], '隐藏层没有需要保真的观感');

  // 隐藏容器下的子层实际不可见，不能反向把可见的根帧整块贴图（例如 198:363 内的双图光效）。
  const childTrigger = node({
    id: '1:4',
    name: '隐藏组里的双图光效',
    blendMode: 'LINEAR_DODGE',
    paints: [{ type: 'IMAGE' }, { type: 'IMAGE' }]
  });
  const hiddenPanel = frame('1:5', '隐藏面板', [childTrigger], { visible: false });
  const second = frame('1:1', '根', [hiddenPanel]);
  assert.deepEqual(plan(second).targets, [], '隐藏祖先下的子层不触发自动整块贴图');
});

test('受保护的动态混合图层及其祖先不被其它触发静默整块贴图', () => {
  const noiseIcon = node({ id: '2:3', name: '噪点装饰', effects: [{ type: 'NOISE' }] });
  const iconWrap = frame('2:2', '图标容器', [noiseIcon], { opaque: false });
  const chestBody = node({ id: '2:4', name: '箱体' });
  const glow = node({ id: '2:5', name: '特效1', blendMode: 'COLOR_DODGE' });
  const chest = frame('2:1', '可领取宝箱', [iconWrap, chestBody, glow], { opaque: true });
  const root = frame('2:0', '召唤秘阵', [chest], { opaque: true });

  const result = plan(root);
  // 可领取宝箱虽然是不透明 Frame，但包含受保护的 COLOR_DODGE 光效，不能被选作贴图边界；
  // 噪点触发停在它上面最高的非受保护子树（图标容器），宝箱、箱体与光效都保持 DOM。
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '2:2');
  assert.match(result.targets[0].reason, /噪点效果/);
  assert.match(result.targets[0].reason, /动态/);
});

test('非蒙版 BOOLEAN_OPERATION 仅贴自身，不拖垮宝箱／卡片等父容器子树', () => {
  const checkBool = node({ id: '2:30', name: '已领取勾选', type: 'BOOLEAN_OPERATION' });
  const chestBody = node({ id: '2:31', name: '箱体美术' });
  const redDot = node({ id: '2:32', name: '红点' });
  const chest = frame('2:20', '10 抽宝箱', [chestBody, redDot, checkBool], { opaque: true });
  const root = frame('2:10', '召唤秘阵', [chest], { opaque: true });

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '2:30', '只贴布尔勾选自身，整个宝箱保持 DOM 清晰可交互');
  assert.equal(result.targets[0].reason, '布尔组合形状');
});

test('显式 #flat 仍可强制整块贴图包含动态混合图层的祖先（设计者覆盖优先）', () => {
  const glow = node({ id: '3:2', name: '特效1', blendMode: 'COLOR_DODGE' });
  const chest = frame('3:1', '宝箱 #flat', [glow], { opaque: true });
  const root = frame('3:0', '根', [chest], { opaque: true });

  const result = plan(root);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].id, '3:1');
  assert.match(result.targets[0].reason, /#flat/);
});

test('3D 模型层受保护：自动整块贴图不能选含模型的祖先把它吞掉，显式 #flat 仍遵守', () => {
  const model = node({ id: '1:10', name: '英雄模型', hasModel: true });
  const noise = node({ id: '1:11', name: '噪点装饰', effects: [{ type: 'NOISE' }] });
  const panel = frame('1:2', '英雄展示', [model, noise]);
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

test('#105 受支持的布尔 Alpha 蒙版不触发「布尔组合形状」贴图，也不被祖先吞掉', () => {
  const boolMask = node({
    id: '216:11987',
    name: '范围',
    type: 'BOOLEAN_OPERATION',
    isMask: true,
    supportedMask: true
  });
  const glow = node({ id: '215:746', name: 'Rectangle 5', blendMode: 'COLOR_DODGE' });
  const pivot = frame('215:765', '旋转点', [glow], { opaque: false });
  const group = node({ id: '215:763', name: '自动购买边框特效遮罩', type: 'GROUP', children: [boolMask, pivot] });
  const nonMaskBool = node({ id: '208:340', name: '普通布尔图标', type: 'BOOLEAN_OPERATION' });
  const root = frame('157:7632', '召唤秘阵／开池前', [group, nonMaskBool], { opaque: true });

  const result = plan(root);
  assert.deepEqual(result.targets.map(t => t.id), ['208:340'], '只贴非蒙版布尔图标，不能吞掉受支持的布尔蒙版或根帧');
});

test('超限实例包含受保护的混合／蒙版／#dom 后代时，不能被规模保护自动吞掉', () => {
  const filler = prefix => Array.from({ length: 400 }, (_, i) => node({ id: `${prefix}:${i + 1}`, name: `子 ${i}` }));

  const blendChild = node({ id: '9:1', name: '光效', blendMode: 'COLOR_DODGE' });
  const bigWithBlend = node({ id: '9:0', name: '含光效大实例', type: 'INSTANCE', children: [blendChild, ...filler('9a')] });
  assert.deepEqual(plan(frame('1:0', '根', [bigWithBlend])).targets, [], '含支持混合的超限实例不自动整块');

  const maskChild = node({ id: '10:1', name: '蒙版', isMask: true, supportedMask: true });
  const bigWithMask = node({ id: '10:0', name: '含蒙版大实例', type: 'INSTANCE', children: [maskChild, ...filler('10a')] });
  assert.deepEqual(plan(frame('1:0', '根', [bigWithMask])).targets, [], '含支持蒙版的超限实例不自动整块');

  const domChild = node({ id: '11:1', name: '关键按钮 #dom' });
  const bigWithDom = node({ id: '11:0', name: '含 #dom 大实例', type: 'INSTANCE', children: [domChild, ...filler('11a')] });
  assert.deepEqual(plan(frame('1:0', '根', [bigWithDom])).targets, [], '含 #dom 后代的超限实例不自动整块');
});

test('含受保护后代的容器自身带触发条件，或受支持蒙版自身带模糊触发时，Pass 2 均不自动吞掉', () => {
  const glow = node({ id: '12:2', name: '光效', blendMode: 'SCREEN' });
  const noisyContainer = frame('12:1', '带噪点的受保护容器', [glow], { effects: [{ type: 'NOISE' }] });
  assert.deepEqual(
    plan(frame('12:0', '根', [noisyContainer])).targets,
    [],
    '含受保护光效的容器即使自身带噪点也不自动贴图吞掉子层'
  );

  const blurredSupportedMask = node({
    id: '13:1',
    name: '带模糊的矢量蒙版',
    isMask: true,
    supportedMask: true,
    effects: [{ type: 'LAYER_BLUR', blurType: 'NORMAL' }]
  });
  assert.deepEqual(
    plan(frame('13:0', '根', [blurredSupportedMask])).targets,
    [],
    '受支持蒙版自身带模糊触发时不能自动贴图'
  );

  // 显式 #flat 仍优先于受保护状态。
  const forcedMask = node({
    id: '13:2',
    name: '强制整块蒙版 #flat',
    isMask: true,
    supportedMask: true,
    effects: [{ type: 'LAYER_BLUR', blurType: 'NORMAL' }]
  });
  assert.deepEqual(plan(frame('13:0', '根', [forcedMask])).targets.map(t => t.id), ['13:2']);
});
