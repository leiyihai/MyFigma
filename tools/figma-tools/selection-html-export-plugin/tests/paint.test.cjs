// 填充与混合模式的共享分类：纯函数接缝。
// 这三处曾各写一份「哪些渐变 CSS 还原不了」与「什么算普通混合模式」，
// 这里直接锁住唯一实现，避免又分裂。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  paintCategory,
  isGradientCategory,
  isCssGradient,
  isUnsupportedGradient,
  isNormalBlendMode,
  isAbnormalBlendMode
} = require('../dist/paint.cjs');

test('填充类型归类覆盖 Figma 的全部 Pain.type', () => {
  assert.equal(paintCategory('SOLID'), 'solid');
  assert.equal(paintCategory('IMAGE'), 'image');
  assert.equal(paintCategory('VIDEO'), 'video');
  assert.equal(paintCategory('PATTERN'), 'pattern');
  assert.equal(paintCategory('GRADIENT_LINEAR'), 'gradient-linear');
  assert.equal(paintCategory('GRADIENT_RADIAL'), 'gradient-radial');
  assert.equal(paintCategory('GRADIENT_ANGULAR'), 'gradient-angular');
  assert.equal(paintCategory('GRADIENT_DIAMOND'), 'gradient-diamond');
  assert.equal(paintCategory('SOMETHING_NEW'), 'other', '认不出的类型不猜成渐变');
});

test('只有线性与径向渐变能用 CSS 还原，角度／菱形必须整块贴图或记录降级', () => {
  for (const type of ['GRADIENT_LINEAR', 'GRADIENT_RADIAL']) {
    const category = paintCategory(type);
    assert.equal(isGradientCategory(category), true);
    assert.equal(isCssGradient(category), true);
    assert.equal(isUnsupportedGradient(category), false);
  }
  for (const type of ['GRADIENT_ANGULAR', 'GRADIENT_DIAMOND']) {
    const category = paintCategory(type);
    assert.equal(isGradientCategory(category), true);
    assert.equal(isCssGradient(category), false);
    assert.equal(isUnsupportedGradient(category), true);
  }
  // 非渐变不会被误判成渐变或需要降级的渐变。
  for (const type of ['SOLID', 'IMAGE', 'VIDEO', 'PATTERN']) {
    const category = paintCategory(type);
    assert.equal(isGradientCategory(category), false);
    assert.equal(isCssGradient(category), false);
    assert.equal(isUnsupportedGradient(category), false);
  }
});

test('混合模式谓词：NORMAL／PASS_THROUGH／缺省算普通，其余算非普通', () => {
  assert.equal(isNormalBlendMode('NORMAL'), true);
  assert.equal(isNormalBlendMode('PASS_THROUGH'), true);
  assert.equal(isNormalBlendMode(undefined), true);
  assert.equal(isNormalBlendMode(null), true);
  for (const mode of ['MULTIPLY', 'SCREEN', 'DARKEN', 'OVERLAY', 'LINEAR_BURN']) {
    assert.equal(isNormalBlendMode(mode), false, `${mode} 不是普通模式`);
    assert.equal(isAbnormalBlendMode(mode), true);
  }
  assert.equal(isAbnormalBlendMode('NORMAL'), false);
  assert.equal(isAbnormalBlendMode(undefined), false);
});
