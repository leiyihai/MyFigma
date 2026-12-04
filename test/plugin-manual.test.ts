import test from 'node:test';
import assert from 'node:assert/strict';

import { chooseMode, decideManualTarget } from '../src/plugin/manual.ts';
import type { LayerSnapshot } from '../src/plugin/contract.ts';

/** 选中快照的最小形状：只有一个可见的图片填充。 */
function imageLayer(overrides: Partial<LayerSnapshot> = {}): LayerSnapshot {
  return {
    id: '1:1',
    name: '图标 A',
    type: 'RECTANGLE',
    width: 1024,
    height: 1024,
    fills: [{ type: 'IMAGE', visible: true, imageHash: 'hash-a' }],
    ...overrides,
  };
}

test('手动模式：选中单个图片图层 → 目标就是这个图层的图片填充', () => {
  const decision = decideManualTarget([imageLayer()]);

  assert.equal(decision.kind, 'manual');
  if (decision.kind !== 'manual') return;
  assert.deepEqual(decision.target, {
    layerId: '1:1',
    layerName: '图标 A',
    paintIndex: 0,
    imageHash: 'hash-a',
  });
});

test('手动模式：多选给明确提示，不猜要处理谁', () => {
  const decision = decideManualTarget([imageLayer(), imageLayer({ id: '1:2', name: '图标 B' })]);

  assert.equal(decision.kind, 'blocked');
  if (decision.kind !== 'blocked') return;
  assert.equal(decision.reason, 'multiple-layers');
  assert.match(decision.message, /一次只处理一个图层/);
  assert.match(decision.message, /2/);
});

test('手动模式：空选给明确提示，要求先选中一个图层', () => {
  const decision = decideManualTarget([]);

  assert.equal(decision.kind, 'blocked');
  if (decision.kind !== 'blocked') return;
  assert.equal(decision.reason, 'no-selection');
  assert.match(decision.message, /选中一个/);
});

test('手动模式：选中的图层没有图片填充 → 拒绝并说明原因，不静默失败', () => {
  const decision = decideManualTarget([
    imageLayer({ fills: [{ type: 'SOLID', visible: true }] }),
  ]);

  assert.equal(decision.kind, 'blocked');
  if (decision.kind !== 'blocked') return;
  assert.equal(decision.reason, 'no-image-fill');
  assert.match(decision.message, /没有图片填充/);
});

test('手动模式：填充是 figma.mixed（读不出）时拒绝，并说明填充读不出来', () => {
  const decision = decideManualTarget([imageLayer({ fills: null })]);

  assert.equal(decision.kind, 'blocked');
  if (decision.kind !== 'blocked') return;
  assert.equal(decision.reason, 'fills-unavailable');
  assert.match(decision.message, /填充/);
});

test('模式选择：单选进手动模式，多选与空选走自动模式', () => {
  assert.equal(chooseMode([imageLayer()]), 'manual');
  assert.equal(chooseMode([imageLayer(), imageLayer({ id: '1:2' })]), 'auto');
  assert.equal(chooseMode([]), 'auto');
});
