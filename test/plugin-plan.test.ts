import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_IMAGE_DIMENSION,
  buildPanelModel,
  decideOutcome,
  describeSkip,
  planSelection,
} from '../src/plugin/plan.ts';
import type { AutoResult, LayerSnapshot } from '../src/plugin/plan.ts';

/** 一个只带图片填充的普通图层，测试里按需覆盖字段。 */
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

test('计划：图片填充的图层生成一个任务，带 paintIndex 与 imageHash', () => {
  const plan = planSelection([imageLayer()]);

  assert.equal(plan.skipped.length, 0);
  assert.deepEqual(plan.tasks, [
    { layerId: '1:1', layerName: '图标 A', paintIndex: 0, imageHash: 'hash-a' },
  ]);
});

test('计划：纯色填充 / 文字 / 矢量图层被跳过，原因是没有图片填充', () => {
  const plan = planSelection([
    { id: '1:2', name: '底板', type: 'RECTANGLE', width: 1024, height: 1024, fills: [{ type: 'SOLID' }] },
    { id: '1:3', name: '标题', type: 'TEXT', width: 300, height: 80, fills: [{ type: 'SOLID' }] },
    { id: '1:4', name: '分组', type: 'GROUP', width: 0, height: 0, fills: [] },
  ]);

  assert.equal(plan.tasks.length, 0);
  assert.deepEqual(
    plan.skipped.map((entry) => [entry.layerName, entry.reason, entry.detail]),
    [
      ['底板', 'no-image-fill', '没有图片填充'],
      ['标题', 'no-image-fill', '没有图片填充'],
      ['分组', 'no-image-fill', '没有图片填充'],
    ],
  );
});

test('计划：fills 读不出来（figma.mixed）的图层跳过，不猜', () => {
  const plan = planSelection([imageLayer({ name: '混合填充', fills: null })]);

  assert.equal(plan.tasks.length, 0);
  assert.equal(plan.skipped[0].reason, 'fills-unavailable');
  assert.equal(plan.skipped[0].detail, '填充读取失败');
});

test('计划：一个图层里多个图片填充，每个可见的图片填充各一个任务', () => {
  const plan = planSelection([
    imageLayer({
      name: '双图',
      fills: [
        { type: 'IMAGE', visible: true, imageHash: 'hash-1' },
        { type: 'SOLID' },
        { type: 'IMAGE', visible: true, imageHash: 'hash-2' },
      ],
    }),
  ]);

  assert.deepEqual(
    plan.tasks.map((task) => [task.paintIndex, task.imageHash]),
    [
      [0, 'hash-1'],
      [2, 'hash-2'],
    ],
  );
});

test('计划：隐藏的图片填充不处理；只有隐藏图片填充时整层算非图片图层', () => {
  const hiddenOnly = planSelection([
    imageLayer({ fills: [{ type: 'IMAGE', visible: false, imageHash: 'hash-hidden' }] }),
  ]);
  assert.equal(hiddenOnly.tasks.length, 0);
  assert.equal(hiddenOnly.skipped[0].reason, 'no-image-fill');

  const mixed = planSelection([
    imageLayer({
      fills: [
        { type: 'IMAGE', visible: false, imageHash: 'hash-hidden' },
        { type: 'IMAGE', visible: true, imageHash: 'hash-shown' },
      ],
    }),
  ]);
  assert.deepEqual(
    mixed.tasks.map((task) => task.imageHash),
    ['hash-shown'],
  );
});

test('计划：图片填充的 imageHash 为空时跳过并说明原因', () => {
  const plan = planSelection([
    imageLayer({
      name: '没字节',
      fills: [{ type: 'IMAGE', visible: true, imageHash: null }],
    }),
  ]);

  assert.equal(plan.tasks.length, 0);
  assert.equal(plan.skipped[0].reason, 'image-hash-missing');
  assert.equal(plan.skipped[0].detail, '图片填充没有 imageHash');
});

test('计划：4096 是上限本身，允许；任一方向 4097 就明确拒绝，不缩小', () => {
  const boundary = planSelection([imageLayer({ width: 4096, height: 4096 })]);
  assert.equal(boundary.tasks.length, 1);
  assert.equal(boundary.skipped.length, 0);

  const wide = planSelection([imageLayer({ name: '超宽', width: 4097, height: 1024 })]);
  assert.equal(wide.tasks.length, 0);
  assert.equal(wide.skipped[0].reason, 'too-large');
  assert.equal(
    wide.skipped[0].detail,
    `尺寸 4097×1024 超过 Figma 图片上限 ${MAX_IMAGE_DIMENSION}×${MAX_IMAGE_DIMENSION}`,
  );

  const tall = planSelection([imageLayer({ name: '超高', width: 1024, height: 5000 })]);
  assert.equal(tall.skipped[0].reason, 'too-large');
  assert.match(tall.skipped[0].detail, /1024×5000/);
});

test('计划：非图片图层即使超大，原因仍然是没有图片填充（先判是不是图片）', () => {
  const plan = planSelection([
    { id: '1:9', name: '巨幅底板', type: 'RECTANGLE', width: 8000, height: 8000, fills: [{ type: 'SOLID' }] },
  ]);

  assert.equal(plan.skipped[0].reason, 'no-image-fill');
});

test('判定：autoProcessable 为真才原地替换', () => {
  assert.deepEqual(
    decideOutcome({ supported: true, autoProcessable: true, confidence: 0.97, reason: null }),
    { kind: 'apply', confidence: 0.97 },
  );
});

test('判定：supported 但置信度低于 0.9 → 保持原样，理由写清分数与门槛', () => {
  const decision = decideOutcome({
    supported: true,
    autoProcessable: false,
    confidence: 0.889,
    reason: null,
  });

  assert.equal(decision.kind, 'keep');
  assert.equal(decision.reason, 'low-confidence');
  assert.equal(decision.detail, '置信度 89% 低于 90%');
});

test('判定：背景不是浅色 → 保持原样，理由用核心给的人话原因', () => {
  const decision = decideOutcome({
    supported: false,
    autoProcessable: false,
    confidence: 0.2,
    reason: '最外 2 像素环的背景亮度中位数 40.0 低于 200：背景不是浅色，无法自动处理',
  });

  assert.equal(decision.kind, 'keep');
  assert.equal(decision.reason, 'unsupported');
  assert.equal(
    decision.detail,
    '最外 2 像素环的背景亮度中位数 40.0 低于 200：背景不是浅色，无法自动处理',
  );
});

test('面板：换掉的列名字，低置信度与跳过各列名字与原因，并给出计数', () => {
  const result: AutoResult = {
    applied: [
      {
        layerId: '1:1',
        layerName: '图标 A',
        paintIndex: 0,
        confidence: 0.98,
        previousImageHash: 'old-a',
        newImageHash: 'new-a',
      },
      {
        layerId: '1:2',
        layerName: '图标 B',
        paintIndex: 0,
        confidence: 0.97,
        previousImageHash: 'old-b',
        newImageHash: 'new-b',
      },
    ],
    kept: [
      {
        layerId: '1:3',
        layerName: '可疑图',
        confidence: 0.71,
        reason: 'low-confidence',
        detail: '置信度 71% 低于 90%',
      },
      {
        layerId: '1:4',
        layerName: '深色图',
        confidence: 0,
        reason: 'unsupported',
        detail: '背景不是浅色',
      },
    ],
    skipped: [
      {
        layerId: '1:5',
        layerName: '标题',
        reason: 'no-image-fill',
        detail: '没有图片填充',
      },
    ],
  };

  const panel = buildPanelModel(result);

  assert.deepEqual(panel.summary, { applied: 2, kept: 2, skipped: 1 });
  assert.deepEqual(panel.applied, ['图标 A', '图标 B']);
  assert.deepEqual(panel.kept, [
    { name: '可疑图', detail: '置信度 71% 低于 90%' },
    { name: '深色图', detail: '背景不是浅色' },
  ]);
  assert.deepEqual(panel.skipped, [{ name: '标题', detail: '没有图片填充' }]);
});

test('面板：全部成功时低置信度与跳过是空清单（UI 不该显示空标题）', () => {
  const panel = buildPanelModel({
    applied: [
      {
        layerId: '1:1',
        layerName: '图标 A',
        paintIndex: 0,
        confidence: 0.99,
        previousImageHash: 'old-a',
        newImageHash: 'new-a',
      },
    ],
    kept: [],
    skipped: [],
  });

  assert.deepEqual(panel.kept, []);
  assert.deepEqual(panel.skipped, []);
});

test('跳过原因的人话：解码/读取/写回失败也有一句能贴进面板的说明', () => {
  assert.equal(
    describeSkip({ reason: 'read-failed', detail: '磁盘炸了' }),
    '读取图片字节失败：磁盘炸了',
  );
  assert.equal(describeSkip({ reason: 'decode-failed', detail: '坏图' }), '解码失败：坏图');
  assert.equal(describeSkip({ reason: 'apply-failed', detail: '节点没了' }), '写回失败：节点没了');
  assert.equal(describeSkip({ reason: 'process-failed', detail: '内存不足' }), '处理失败：内存不足');
  assert.equal(
    describeSkip({ reason: 'too-large', detail: '尺寸 5000×5000 超过 Figma 图片上限 4096×4096' }),
    '尺寸 5000×5000 超过 Figma 图片上限 4096×4096',
  );
});
