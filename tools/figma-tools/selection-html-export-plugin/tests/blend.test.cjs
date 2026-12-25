// #103 图层混合模式：纯函数接缝。
// Figma 枚举 → CSS mix-blend-mode 的映射统一收在 src/paint.ts，主线程、判定与生成器共用。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SUPPORTED_LAYER_BLEND_MODES,
  layerBlendCss,
  isSupportedLayerBlend
} = require('../dist/paint.cjs');

test('首批三种图层混合模式映射到 CSS：颜色减淡、屏幕、线性减淡（plus-lighter）', () => {
  assert.deepEqual(SUPPORTED_LAYER_BLEND_MODES, {
    COLOR_DODGE: 'color-dodge',
    SCREEN: 'screen',
    LINEAR_DODGE: 'plus-lighter'
  });
  assert.equal(layerBlendCss('COLOR_DODGE'), 'color-dodge');
  assert.equal(layerBlendCss('SCREEN'), 'screen');
  assert.equal(layerBlendCss('LINEAR_DODGE'), 'plus-lighter');
  for (const mode of ['COLOR_DODGE', 'SCREEN', 'LINEAR_DODGE']) {
    assert.equal(isSupportedLayerBlend(mode), true, `${mode} 应算已支持`);
  }
});

test('普通模式不写 mix-blend-mode；首批之外的模式不算已支持、也不给 CSS', () => {
  for (const mode of ['NORMAL', 'PASS_THROUGH', undefined, null, '']) {
    assert.equal(layerBlendCss(mode), null, `${String(mode)} 是普通模式`);
  }
  for (const mode of ['MULTIPLY', 'DARKEN', 'OVERLAY', 'LINEAR_BURN', 'COLOR_BURN']) {
    assert.equal(layerBlendCss(mode), null, `${mode} 不在首批支持清单里`);
    assert.equal(isSupportedLayerBlend(mode), false);
  }
});
