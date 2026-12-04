import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_MANUAL_PARAMS,
  PREVIEW_MAX_EDGE,
  chooseMode,
  decideManualTarget,
  previewScale,
  toCutoutOptions,
  toPreviewOptions,
} from '../src/plugin/manual.ts';
import type { ManualParams } from '../src/plugin/manual.ts';
import type { LayerSnapshot } from '../src/plugin/contract.ts';

function params(overrides: Partial<ManualParams> = {}): ManualParams {
  return { ...DEFAULT_MANUAL_PARAMS, ...overrides };
}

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

test('端点映射：默认参数与核心默认值一致（不传选项时行为不变）', () => {
  assert.deepEqual(toCutoutOptions(params()), {
    tolerance: 24,
    softness: 1.2,
    erode: 1,
    decontaminate: true,
  });
});

test('端点映射：黑场 → 容差，白场 → 软边宽度，收边 → 收边，去污染开关 → 布尔', () => {
  const options = toCutoutOptions(
    params({ black: 40, white: 4, erode: 6, decontaminate: false }),
  );

  assert.equal(options.tolerance, 40, '黑场端点落到核心的容差上');
  assert.equal(options.softness, 4, '白场端点落到核心的软边宽度上');
  assert.equal(options.erode, 6, '收边落到核心的收边上');
  assert.equal(options.decontaminate, false, '去污染开关落到核心的布尔值上');
});

test('端点映射：黑场往右推 = 切得更深（容差变大）；白场往右推 = 过渡更宽（软边变大）', () => {
  const loose = toCutoutOptions(params({ black: 12, white: 1 }));
  const tight = toCutoutOptions(params({ black: 48, white: 6 }));

  assert.ok(tight.tolerance! > loose.tolerance!, '黑场越大，判定为背景的色差范围越大');
  assert.ok(tight.softness! > loose.softness!, '白场越大，边缘过渡越宽');
});

test('端点映射：超出滑杆量程的取值被夹取，收边按 0.5 步进取整', () => {
  assert.equal(toCutoutOptions(params({ black: 999 })).tolerance, 64);
  assert.equal(toCutoutOptions(params({ black: -5 })).tolerance, 0);
  assert.equal(toCutoutOptions(params({ white: 0.1 })).softness, 0.5);
  assert.equal(toCutoutOptions(params({ white: 99 })).softness, 16);
  assert.equal(toCutoutOptions(params({ erode: -1 })).erode, 0);
  assert.equal(toCutoutOptions(params({ erode: 99 })).erode, 32);
  assert.equal(toCutoutOptions(params({ erode: 1.3 })).erode, 1.5);
});

test('预览缩放：长边超过约 1200px 才降采样，不超过就按原尺寸', () => {
  assert.equal(PREVIEW_MAX_EDGE, 1200);
  assert.equal(previewScale(1024, 1024), 1);
  assert.equal(previewScale(1200, 800), 1);
  assert.equal(previewScale(2048, 2048), 1200 / 2048);
  assert.equal(previewScale(1774, 887), 1200 / 1774);
  assert.equal(previewScale(800, 1600), 0.75);
  assert.equal(previewScale(0, 0), 1, '空图不缩放，避免除零');
});

test('预览换算：收边按缩放比例换算成预览像素（erode_preview = erode_source × scale）', () => {
  assert.equal(toPreviewOptions(params({ erode: 6 }), 0.5).erode, 3);
  assert.equal(toPreviewOptions(params({ erode: 6 }), 0.25).erode, 1.5);
  assert.equal(toPreviewOptions(params({ erode: 6 }), 1).erode, 6);
  // 2/3 缩放不能靠取整糊过去：0.5 的源图收边在预览里必须变成 1/3 像素。
  assert.equal(toPreviewOptions(params({ erode: 0.5 }), 2 / 3).erode, 0.5 * (2 / 3));
});

test('预览换算：软边同为像素量，也要按比例换算；容差是色差，不随分辨率变', () => {
  const preview = toPreviewOptions(params({ black: 40, white: 6 }), 0.5);

  assert.equal(preview.softness, 3);
  assert.equal(preview.tolerance, 40, '容差是颜色距离，与预览缩放无关');
});

test('预览换算：极小缩放下软边仍然为正（核心拒收 0 软边），收边不为负', () => {
  const preview = toPreviewOptions(params({ erode: 0.5, white: 0.5 }), 0.001);

  assert.ok(preview.softness! > 0);
  assert.ok(preview.erode! >= 0);
});

test('应用用源图像素：同一个收边值进核心时与预览缩放无关', () => {
  assert.equal(toCutoutOptions(params({ erode: 6 })).erode, 6);
  assert.equal(toPreviewOptions(params({ erode: 6 }), previewScale(2048, 2048)).erode, 6 * (1200 / 2048));
});
