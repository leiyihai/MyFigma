/**
 * 手动模式的纯逻辑：选谁、滑杆取值怎么变成核心选项、预览怎么换算、面板处于哪个状态。
 *
 * 这里不 import Figma、不 import canvas、不 import sharp，全部可以脱离宿主单测。
 * `src/plugin/manual-run.ts` 负责把关卡（读字节/解码/写回）串起来，算法仍然只在 `src/core/`。
 */

import type { CutoutOptions } from '../core/types.ts';
import { DEFAULT_TOLERANCE } from '../core/background.ts';
import {
  DEFAULT_DECONTAMINATE,
  DEFAULT_ERODE,
  DEFAULT_SOFTNESS,
  ERODE_MAX,
  ERODE_MIN,
  ERODE_STEP,
} from '../core/options.ts';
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

/** 预览长边上限（像素）：与规格一致，约 1200px。 */
export const PREVIEW_MAX_EDGE = 1200;

/** 黑场端点量程：与背景色的最大色差。核心默认容差 24，这里给 0–64 的调整空间。 */
export const BLACK_MIN = 0;
export const BLACK_MAX = 64;
export const BLACK_STEP = 1;

/** 白场端点量程：软边宽度，**源图像素**（核心默认 1.2）。 */
export const WHITE_MIN = 0.5;
export const WHITE_MAX = 16;
export const WHITE_STEP = 0.5;

/**
 * 预览软边下限：降采样很狠时 `softness × scale` 会趋近 0，而核心拒收 ≤0 的软边。
 * 1e-3 像素在任何分辨率下都只会让过渡带变成"最窄"，不会真的消失。
 */
export const MIN_PREVIEW_SOFTNESS = 1e-3;

/**
 * 手动模式的一组参数。单位写在字段上，避免"预览里调好、应用后只切一半"的隐蔽 bug。
 */
export type ManualParams = {
  /**
   * 黑场端点：与估计背景色的最大色差。等价于色阶的黑场——调大就把更多边缘并入背景，
   * 蒙版边界往里让。落到核心的 `tolerance`。
   */
  black: number;
  /**
   * 白场端点：蒙版从 0 过渡到 1 的宽度，**源图像素**。等价于色阶的白场——调大过渡更软。
   * 落到核心的 `softness`。
   */
  white: number;
  /** 收边：蒙版向内切掉多少**源图像素**（0–32，0.5 步进）。落到核心的 `erode`。 */
  erode: number;
  /** 去污染开关。落到核心的 `decontaminate`。 */
  decontaminate: boolean;
  /** 是否裁掉四周透明留白。插件默认不裁（原地替换不能改图层尺寸）。 */
  trim: boolean;
};

/** 默认参数与核心默认值一致：手动模式一打开看到的就是自动模式的结果。 */
export const DEFAULT_MANUAL_PARAMS: ManualParams = {
  black: DEFAULT_TOLERANCE,
  white: DEFAULT_SOFTNESS,
  erode: DEFAULT_ERODE,
  decontaminate: DEFAULT_DECONTAMINATE,
  trim: false,
};

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return value < low ? low : value > high ? high : value;
}

/** 把收边对齐到 0.5 的整数倍（滑杆与存储值共用同一套取整）。 */
function snapErode(value: number): number {
  const snapped = Math.round(value / ERODE_STEP) * ERODE_STEP;
  return clamp(snapped, ERODE_MIN, ERODE_MAX);
}

/**
 * 滑杆取值 → 核心选项。
 *
 * 核心无法表达"按亮度拉伸的色阶"，所以两个端点在这里做映射：
 * - 黑场 → `tolerance`（多大色差以内仍算背景；调大就切得更深，等价于拉黑场）
 * - 白场 → `softness`（蒙版过渡宽度，源图像素）
 * 收边与去污染各自落到核心同名选项，不做任何再解释。
 */
export function toCutoutOptions(params: ManualParams): CutoutOptions {
  return {
    tolerance: clamp(params.black, BLACK_MIN, BLACK_MAX),
    softness: clamp(params.white, WHITE_MIN, WHITE_MAX),
    erode: snapErode(params.erode),
    decontaminate: params.decontaminate,
  };
}

/**
 * 预览缩放比例：长边超过 `maxLongEdge` 时降采样，否则 1（绝不放大）。
 *
 * 0 或负尺寸按 1 处理：空图没有"长边"，除零只会造出 NaN 选项。
 */
export function previewScale(width: number, height: number, maxLongEdge: number = PREVIEW_MAX_EDGE): number {
  const longEdge = Math.max(width, height);
  if (!Number.isFinite(longEdge) || longEdge <= 0 || longEdge <= maxLongEdge) return 1;
  return maxLongEdge / longEdge;
}

/**
 * 预览用的核心选项：像素量按缩放比例换算，色差量不换算。
 *
 * `erode_preview = erode_source × scale` 是规格里写死的一条：收边以源图像素为单位，
 * 预览降采样后必须同比例缩小，否则会出现"预览里调好、应用后只切了一半"。
 * 软边同样是像素量，同理换算；容差是 0–255 的颜色距离，与分辨率无关。
 */
export function toPreviewOptions(params: ManualParams, scale: number): CutoutOptions {
  const factor = Number.isFinite(scale) && scale > 0 && scale < 1 ? scale : 1;
  return {
    tolerance: clamp(params.black, BLACK_MIN, BLACK_MAX),
    softness: Math.max(
      clamp(params.white, WHITE_MIN, WHITE_MAX) * factor,
      MIN_PREVIEW_SOFTNESS,
    ),
    erode: snapErode(params.erode) * factor,
    decontaminate: params.decontaminate,
  };
}
