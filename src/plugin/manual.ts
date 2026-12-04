/**
 * 手动模式的纯逻辑：选谁、滑杆取值怎么变成核心选项、预览怎么换算、面板处于哪个状态。
 *
 * 这里不 import Figma、不 import canvas、不 import sharp，全部可以脱离宿主单测。
 * `src/plugin/manual-run.ts` 负责把关卡（读字节/解码/写回）串起来，算法仍然只在 `src/core/`。
 */

import { planSelection } from './plan.ts';
import type { ImageTask, SkipReason } from './plan.ts';
import type { LayerSnapshot } from './contract.ts';

/** 插件启动时走哪条路：单选进手动模式，其余（多选、空选）走自动模式。 */
export type PluginMode = 'manual' | 'auto';

export function chooseMode(layers: readonly LayerSnapshot[]): PluginMode {
  return layers.length === 1 ? 'manual' : 'auto';
}

/** 手动模式被拒绝的原因；前两个是"选区不对"，其余复用自动模式的跳过原因。 */
export type ManualBlockReason = 'no-selection' | 'multiple-layers' | SkipReason;

export type ManualDecision =
  | { kind: 'manual'; target: ImageTask }
  | { kind: 'blocked'; reason: ManualBlockReason; message: string };

/**
 * 选中单个图层才能进手动模式。
 *
 * 多选时不去猜"要调哪一张"——猜错会让用户以为在调 A，实际改的是 B。
 * 唯一图层是不是图片图层，交给与自动模式同一套 `planSelection` 判定，
 * 这样"没有图片填充""填充读不出来""超过 4096"的措辞只有一份。
 */
export function decideManualTarget(layers: readonly LayerSnapshot[]): ManualDecision {
  if (layers.length === 0) {
    return {
      kind: 'blocked',
      reason: 'no-selection',
      message: '没有选中图层：请先选中一个含图片填充的图层，再运行手动模式。',
    };
  }

  if (layers.length > 1) {
    return {
      kind: 'blocked',
      reason: 'multiple-layers',
      message:
        `手动模式一次只处理一个图层，当前选中了 ${layers.length} 个：` +
        '请只选中一个图层再运行；要批量处理请用自动模式。',
    };
  }

  const plan = planSelection(layers);
  const task = plan.tasks[0];
  if (!task) {
    const skip = plan.skipped[0];
    return {
      kind: 'blocked',
      reason: skip?.reason ?? 'no-image-fill',
      message: `这个图层不能手动调：${skip?.detail ?? '没有可处理的图片填充'}。`,
    };
  }

  // 一个图层里多个图片填充时取第一个可见的：手动模式一次只微调一张图，
  // 面板上会写明图层名，用户能看出改的是哪一层。
  return { kind: 'manual', target: task };
}
