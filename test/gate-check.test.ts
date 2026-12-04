import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateCase, type CaseMetrics, THRESHOLDS } from '../src/gate/check.ts';

/** 一张"全项达标"的票面，各测试只改自己关心的那一项。 */
function passing(overrides: Partial<CaseMetrics> = {}): CaseMetrics {
  return {
    alphaMae: 0.0004,
    iou: 0.9993,
    brightRatio: 0,
    referenceBrightRatio: 0,
    bandPixels: 1000,
    referenceBandPixels: 1000,
    bandLuminance: 18.3,
    plainBandLuminance: 48.7,
    ...overrides,
  };
}

test('判据：全项达标时没有失败项', () => {
  assert.deepEqual(evaluateCase('内部有白色填充.png', passing()), []);
});

test('判据：αMAE 实测 0.0332 仍有 17% 余量（阈值 0.04）', () => {
  assert.equal(THRESHOLDS.alphaMae, 0.04, 'αMAE 阈值是规格写死的 0.04，不许松动');
  assert.deepEqual(evaluateCase('不想要描边.png', passing({ alphaMae: 0.0332 })), []);
});

test('判据：αMAE 超过 0.04 时报出实测值与阈值', () => {
  const failures = evaluateCase('Image 331.png', passing({ alphaMae: 0.0512 }));

  assert.equal(failures.length, 1);
  assert.equal(failures[0].file, 'Image 331.png');
  assert.match(failures[0].metric, /αMAE/);
  assert.match(failures[0].message, /0\.0512/);
  assert.match(failures[0].message, /0\.04/);
});

test('判据：IoU 0.9300 不达标（阈值 0.98）', () => {
  assert.equal(THRESHOLDS.iou, 0.98, 'IoU 阈值是规格写死的 0.98');

  const failures = evaluateCase('不想要描边.png', passing({ iou: 0.93 }));

  assert.equal(failures.length, 1);
  assert.match(failures[0].metric, /IoU/);
  assert.match(failures[0].message, /0\.9300/);
  assert.match(failures[0].message, /0\.98/);
});

test('判据：边界带亮像素占比必须 ≤ 正常图的 2 倍', () => {
  assert.equal(THRESHOLDS.brightRatioMultiple, 2);

  assert.deepEqual(evaluateCase('a.png', passing({ brightRatio: 0.2, referenceBrightRatio: 0.273 })), []);
  const failures = evaluateCase('a.png', passing({ brightRatio: 0.6, referenceBrightRatio: 0.273 }));
  assert.equal(failures.length, 1);
  assert.match(failures[0].metric, /亮像素/);
  assert.match(failures[0].message, /0\.600/);
  assert.match(failures[0].message, /0\.546/);
});

test('判据：去污染提升必须 ≥ 5%，3% 不够', () => {
  assert.equal(THRESHOLDS.decontaminationLift, 0.05, '差分阈值是规格写死的 5%');

  const failures = evaluateCase('a.png', passing({ bandLuminance: 100, plainBandLuminance: 103 }));

  assert.equal(failures.length, 1);
  assert.match(failures[0].metric, /去污染/);
  assert.match(failures[0].message, /3\.0%/);
  assert.match(failures[0].message, /5\.0%/);
});

test('判据：去污染让边界带变亮到极限（基线为 0）也算通过', () => {
  assert.deepEqual(evaluateCase('a.png', passing({ bandLuminance: 0, plainBandLuminance: 3.8 })), []);
});

test('判据：关掉去污染后边界带没有变亮，即使亮度不为 0 也报错', () => {
  const failures = evaluateCase('a.png', passing({ bandLuminance: 100, plainBandLuminance: 100 }));

  assert.equal(failures.length, 1);
  assert.match(failures[0].metric, /去污染/);
});

test('判据：没有可量的边界带是结构性失败，不是"零指标恰好达标"', () => {
  const failures = evaluateCase('a.png', passing({ bandPixels: 0, referenceBandPixels: 0 }));

  const metrics = failures.map((failure) => failure.metric).join('、');
  assert.match(metrics, /边界带/);
});
