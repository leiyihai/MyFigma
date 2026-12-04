import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { ERODE_MAX, ERODE_MIN, ERODE_STEP } from '../src/core/options.ts';
import {
  DEFAULT_MANUAL_PARAMS,
  MANUAL_RANGES,
  PREVIEW_MAX_EDGE,
  canApply,
  canRestore,
  chooseMode,
  decideManualTarget,
  initialManualState,
  manualApplyDone,
  manualPanelModel,
  manualRestoreDone,
  normalizeManualParams,
  previewScale,
  toCutoutOptions,
  toPreviewOptions,
  updateManualParams,
} from '../src/plugin/manual.ts';
import type { ManualParams } from '../src/plugin/manual.ts';
import { buildProbeView, downscale } from '../src/plugin/preview.ts';
import type { RgbaImage } from '../src/core/types.ts';
import type { ImageTask } from '../src/plugin/plan.ts';
import type { LayerSnapshot } from '../src/plugin/contract.ts';

function params(overrides: Partial<ManualParams> = {}): ManualParams {
  return { ...DEFAULT_MANUAL_PARAMS, ...overrides };
}

/** 手动模式的目标：一个图层的第 0 个图片填充。 */
function target(): ImageTask {
  return { layerId: '1:1', layerName: '图标 A', paintIndex: 0, imageHash: 'hash-a' };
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

test('参数归一：存储里没有值或值是一团垃圾时，回落到默认参数而不是抛错', () => {
  for (const raw of [undefined, null, 0, 'garbage', [], { black: 'abc' }]) {
    assert.deepEqual(normalizeManualParams(raw), DEFAULT_MANUAL_PARAMS, `输入 ${JSON.stringify(raw)}`);
  }
});

test('参数归一：合法参数原样往返（clientStorage 只存可 JSON 序列化的纯对象）', () => {
  const stored = {
    black: 40,
    white: 4,
    erode: 6.5,
    decontaminate: false,
    trim: true,
  };

  const restored = normalizeManualParams(JSON.parse(JSON.stringify(stored)));

  assert.deepEqual(restored, stored);
});

test('参数归一：越界或不在步进上的存储值被夹取/对齐，不把坏参数带进核心', () => {
  const restored = normalizeManualParams({
    black: 999,
    white: 0,
    erode: 5.3,
    decontaminate: 'yes',
    trim: 1,
  });

  assert.equal(restored.black, 64);
  assert.equal(restored.white, 0.5);
  assert.equal(restored.erode, 5.5);
  assert.equal(restored.decontaminate, true, '非布尔值回落默认值');
  assert.equal(restored.trim, false, '非布尔值回落默认值');
});

test('状态机：打开时是"预览中"——可应用、不可还原，状态提示点应用才写回', () => {
  const state = initialManualState(target(), params(), 0.68);

  assert.equal(state.phase, 'preview');
  assert.equal(canApply(state), true);
  assert.equal(canRestore(state), false);
  assert.match(manualPanelModel(state, 'probe').status, /应用/);

  const panel = manualPanelModel(state, 'probe');
  assert.equal(panel.layerName, '图标 A');
  assert.equal(panel.erodeSourcePixels, 1, '面板显示的是源图像素，不是预览像素');
  assert.match(panel.previewLabel, /68%/);
});

test('状态机：应用后"已应用"——应用按钮关掉、还原按钮打开，状态提示可还原', () => {
  const applied = manualApplyDone(initialManualState(target(), params(), 0.5), 'new:1');

  assert.equal(applied.phase, 'applied');
  assert.equal(applied.appliedImageHash, 'new:1');
  assert.equal(canApply(applied), false);
  assert.equal(canRestore(applied), true);

  const panel = manualPanelModel(applied, 'result');
  assert.match(panel.status, /还原/);
  assert.equal(panel.canApply, false);
  assert.equal(panel.canRestore, true);
});

test('状态机：应用后又改参数 → 结果已过期（可再应用，也能还原到最初的原图）', () => {
  const applied = manualApplyDone(initialManualState(target(), params(), 1), 'new:1');
  const changed = updateManualParams(applied, params({ erode: 6 }));

  assert.equal(changed.stale, true);
  assert.equal(changed.appliedImageHash, 'new:1', '仍然记得写回过什么，还原才有依据');
  assert.equal(changed.originalImageHash, 'hash-a', '还原永远回到打开时的原图');
  assert.equal(canApply(changed), true);
  assert.equal(canRestore(changed), true);
  assert.match(manualPanelModel(changed, 'result').status, /上次|过期/);
});

test('状态机：还原后回到可应用、不可还原，且再改参数就回到"预览中"', () => {
  const applied = manualApplyDone(initialManualState(target(), params(), 1), 'new:1');
  const restored = manualRestoreDone(applied);

  assert.equal(restored.phase, 'restored');
  assert.equal(restored.appliedImageHash, null);
  assert.equal(canRestore(restored), false);
  assert.equal(canApply(restored), true);
  assert.match(manualPanelModel(restored, 'result').status, /还原/);

  const changedAgain = updateManualParams(restored, params({ white: 3 }));
  assert.equal(changedAgain.phase, 'preview');
  assert.equal(canRestore(changedAgain), false);
});

test('状态机：预览与原图同尺寸时提示不缩略', () => {
  const panel = manualPanelModel(initialManualState(target(), params(), 1), 'result');

  assert.match(panel.previewLabel, /同尺寸/);
});

test('预览图：探针图是源图的亮度灰阶，透明度就是蒙版 α', () => {
  const source: RgbaImage = {
    width: 3,
    height: 1,
    data: new Uint8Array([
      255, 0, 0, 255, // 红 → 76
      0, 255, 0, 255, // 绿 → 150
      0, 0, 255, 255, // 蓝 → 29
    ]),
  };
  const masked: RgbaImage = {
    width: 3,
    height: 1,
    data: new Uint8Array([1, 2, 3, 0, 4, 5, 6, 128, 7, 8, 9, 255]),
  };

  const probe = buildProbeView(source, masked);

  assert.deepEqual([...probe.data], [
    76, 76, 76, 0,
    150, 150, 150, 128,
    29, 29, 29, 255,
  ]);
});

test('预览图：降采样按块平均，尺寸按缩放比例取整且至少 1px', () => {
  // 4×4 两色棋盘：缩到 2×2 后每块是四个同色像素的平均，颜色不变。
  const data = new Uint8Array(4 * 4 * 4);
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      const offset = (y * 4 + x) * 4;
      const dark = (x < 2) === (y < 2);
      data[offset] = dark ? 0 : 255;
      data[offset + 1] = dark ? 0 : 255;
      data[offset + 2] = dark ? 0 : 255;
      data[offset + 3] = 255;
    }
  }
  const source: RgbaImage = { data, width: 4, height: 4 };

  const half = downscale(source, 0.5);

  assert.equal(half.width, 2);
  assert.equal(half.height, 2);
  assert.deepEqual([...half.data.subarray(0, 4)], [0, 0, 0, 255]);
  assert.deepEqual([...half.data.subarray(4, 8)], [255, 255, 255, 255]);

  const tiny = downscale(source, 0.01);
  assert.equal(tiny.width, 1, '再小的缩放也至少 1×1，不产出 0 宽');
  assert.equal(tiny.height, 1);
});

test('预览图：缩放比例 ≥ 1 时原样返回，不做无谓的重采样', () => {
  const source: RgbaImage = {
    width: 2,
    height: 2,
    data: Uint8Array.from({ length: 16 }, (_, index) => index),
  };

  const same = downscale(source, 1);

  assert.equal(same.width, 2);
  assert.equal(same.height, 2);
  assert.deepEqual([...same.data], [...source.data]);
});

test('模式选择：单个非图片图层仍然走自动模式（自动模式会把它列进跳过并说明原因）', () => {
  assert.equal(chooseMode([imageLayer({ fills: [{ type: 'SOLID', visible: true }] })]), 'auto');
});

test('滑杆量程只有一份：UI 模板不写死 min/max/step，量程由 MANUAL_RANGES 下发', async () => {
  const html = await readFile(path.resolve(import.meta.dirname, '../plugin/ui.html'), 'utf8');

  for (const id of ['black', 'white', 'erode']) {
    const tag = new RegExp(`<input id="${id}"[^>]*>`).exec(html)?.[0] ?? '';
    assert.ok(tag !== '', `UI 模板里应有 #${id} 滑杆`);
    assert.doesNotMatch(
      tag,
      /min=|max=|step=|value=/,
      `#${id} 的量程必须来自 MANUAL_RANGES，不能在模板里抄第二份`,
    );
  }

  assert.deepEqual(MANUAL_RANGES.erode, {
    min: ERODE_MIN,
    max: ERODE_MAX,
    step: ERODE_STEP,
    value: DEFAULT_MANUAL_PARAMS.erode,
  });
  assert.equal(MANUAL_RANGES.black.value, DEFAULT_MANUAL_PARAMS.black);
  assert.equal(MANUAL_RANGES.white.value, DEFAULT_MANUAL_PARAMS.white);
});
