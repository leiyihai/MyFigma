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

/**
 * 默认模式：只有"单个、且真的能手动调"的图层才进手动模式。
 *
 * 单个非图片图层仍然走自动模式——自动模式会把它列进"跳过"并说明原因，
 * 这比把用户丢进一个什么都调不了的手动面板更清楚。
 */
export function chooseMode(layers: readonly LayerSnapshot[]): PluginMode {
  return layers.length === 1 && decideManualTarget(layers).kind === 'manual' ? 'manual' : 'auto';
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

/** `figma.clientStorage` 里手动模式参数用的键；宿主与测试共用这一个常量。 */
export const MANUAL_PARAMS_STORAGE_KEY = 'cutout.manual.params';

/** 预览长边上限（像素）：与规格一致，约 1200px。 */
export const PREVIEW_MAX_EDGE = 1200;

/** 黑场端点量程：与背景色的最大色差。核心默认容差 24，这里给 0–64 的调整空间。 */
export const BLACK_MIN = 0;
export const BLACK_MAX = 64;
export const BLACK_STEP = 1;

/** 白场端点量程：软边宽度，**源图像素**（核心默认 1.2）。 */
export const WHITE_MIN = 0.5;
export const WHITE_MAX = 16;
export const WHITE_STEP = 0.1;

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

/** 一个滑杆的量程与初值。 */
export type SliderRange = {
  min: number;
  max: number;
  step: number;
  value: number;
};

/**
 * 三个滑杆的量程：**唯一一份**。
 *
 * 面板（`plugin/ui.ts`）在首屏时按这里的值设置 min/max/step/初值，
 * 不在 `ui.html` 里另抄一遍——否则改常量必忘 UI，滑杆会静默拖到越界区间。
 */
export const MANUAL_RANGES: { black: SliderRange; white: SliderRange; erode: SliderRange } = {
  black: {
    min: BLACK_MIN,
    max: BLACK_MAX,
    step: BLACK_STEP,
    value: DEFAULT_MANUAL_PARAMS.black,
  },
  white: {
    min: WHITE_MIN,
    max: WHITE_MAX,
    step: WHITE_STEP,
    value: DEFAULT_MANUAL_PARAMS.white,
  },
  erode: {
    min: ERODE_MIN,
    max: ERODE_MAX,
    step: ERODE_STEP,
    value: DEFAULT_MANUAL_PARAMS.erode,
  },
};

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return value < low ? low : value > high ? high : value;
}

/** 按小数位取整：避免 1.2000000000000002 这种浮点尾巴进存储与面板。 */
function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 把收边对齐到 0.5 的整数倍（滑杆与存储值共用同一套取整）。 */
function snapErode(value: number): number {
  const snapped = Math.round(value / ERODE_STEP) * ERODE_STEP;
  return clamp(snapped, ERODE_MIN, ERODE_MAX);
}

/**
 * 两个端点里与分辨率无关的部分：色差量（黑场 → tolerance）与去污染开关。
 * 预览与应用必须完全一样，只有像素量才跟着缩放走。
 */
function colorOptions(params: ManualParams): Pick<CutoutOptions, 'tolerance' | 'decontaminate'> {
  return {
    tolerance: clamp(params.black, BLACK_MIN, BLACK_MAX),
    decontaminate: params.decontaminate,
  };
}

/**
 * 像素量按缩放系数换算（预览用 scale，应用用 1）。
 *
 * `erode_preview = erode_source × scale` 是规格里写死的一条：收边以源图像素为单位，
 * 预览降采样后必须同比例缩小，否则会出现"预览里调好、应用后只切了一半"。
 * 软边同样是像素量，同理换算；下限 {@link MIN_PREVIEW_SOFTNESS} 防止核心拒收 ≤0 的软边。
 */
function pixelOptions(params: ManualParams, scale: number): Pick<CutoutOptions, 'softness' | 'erode'> {
  return {
    softness: Math.max(clamp(params.white, WHITE_MIN, WHITE_MAX) * scale, MIN_PREVIEW_SOFTNESS),
    erode: snapErode(params.erode) * scale,
  };
}

/**
 * 滑杆取值 → 核心选项（源图分辨率）。
 *
 * 核心无法表达"按亮度拉伸的色阶"，所以两个端点在这里做映射：
 * - 黑场 → `tolerance`（多大色差以内仍算背景；调大就切得更深，等价于拉黑场）
 * - 白场 → `softness`（蒙版过渡宽度，源图像素）
 * 收边与去污染各自落到核心同名选项，不做任何再解释。
 */
export function toCutoutOptions(params: ManualParams): CutoutOptions {
  return { ...colorOptions(params), ...pixelOptions(params, 1) };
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
 * 缩放比例非法（≥1、≤0、NaN）时按 1 处理：预览只是"看形状"，不该造出坏选项。
 */
export function toPreviewOptions(params: ManualParams, scale: number): CutoutOptions {
  const factor = Number.isFinite(scale) && scale > 0 && scale < 1 ? scale : 1;
  return { ...colorOptions(params), ...pixelOptions(params, factor) };
}

/** 合法的数字就用，否则回落；NaN / Infinity / 字符串一律不认。 */
function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * 把外部来源（clientStorage、UI 回传的参数）归一成合法参数。
 *
 * 存储里的旧值可能是手写的、可能是上一版留下的、也可能被别的插件键撞上：
 * 越界就夹取、不在步进上就对齐、类型不对就回落默认值，绝不把坏参数喂给核心。
 */
export function normalizeManualParams(raw: unknown): ManualParams {
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_MANUAL_PARAMS };
  const source = raw as Record<string, unknown>;
  const black = Math.round(
    clamp(numberOr(source.black, DEFAULT_MANUAL_PARAMS.black), BLACK_MIN, BLACK_MAX),
  );
  const white = roundTo(
    clamp(numberOr(source.white, DEFAULT_MANUAL_PARAMS.white), WHITE_MIN, WHITE_MAX),
    1,
  );
  return {
    black,
    white,
    erode: snapErode(numberOr(source.erode, DEFAULT_MANUAL_PARAMS.erode)),
    decontaminate: booleanOr(source.decontaminate, DEFAULT_MANUAL_PARAMS.decontaminate),
    trim: booleanOr(source.trim, DEFAULT_MANUAL_PARAMS.trim),
  };
}

/** 面板上切哪个预览：探针图 + 蒙版，还是最终结果（棋盘格底）。 */
export type ManualView = 'probe' | 'result';

export type ManualPhase = 'preview' | 'applied' | 'restored';

/**
 * 手动模式的界面状态。
 *
 * 只记"画布上现在是什么、用户正在调什么"，不存像素：预览图由 `manual-run.ts`
 * 按需要重算。`originalImageHash` 在打开手动模式时就钉死，之后无论应用几次，
 * 「还原」都回到最初那张图——这才是用户说的"回到处理前"。
 */
export type ManualState = {
  phase: ManualPhase;
  target: ImageTask;
  /** 打开手动模式时图层上的原 imageHash。 */
  originalImageHash: string;
  /** 应用后写回的 imageHash；还没写过为 null。 */
  appliedImageHash: string | null;
  params: ManualParams;
  scale: number;
  /** 应用之后参数又被改过：画布上还是上一次的结果。 */
  stale: boolean;
};

export type ManualPanelModel = {
  layerName: string;
  view: ManualView;
  status: string;
  canApply: boolean;
  canRestore: boolean;
  stale: boolean;
  /** 面板上显示的收边量，永远是源图像素（不是预览像素）。 */
  erodeSourcePixels: number;
  previewLabel: string;
};

export function initialManualState(
  target: ImageTask,
  params: ManualParams,
  scale: number,
): ManualState {
  return {
    phase: 'preview',
    target,
    originalImageHash: target.imageHash,
    appliedImageHash: null,
    params: normalizeManualParams(params),
    scale: scale > 0 && scale <= 1 ? scale : 1,
    stale: false,
  };
}

/** 参数变了：重新预览；如果已经应用过，标记"结果已过期"，但保留还原依据。 */
export function updateManualParams(state: ManualState, params: ManualParams): ManualState {
  return {
    ...state,
    params: normalizeManualParams(params),
    phase: state.phase === 'restored' ? 'preview' : state.phase,
    stale: state.appliedImageHash !== null,
  };
}

export function manualApplyDone(state: ManualState, newImageHash: string): ManualState {
  return { ...state, phase: 'applied', appliedImageHash: newImageHash, stale: false };
}

export function manualRestoreDone(state: ManualState): ManualState {
  return { ...state, phase: 'restored', appliedImageHash: null, stale: false };
}

/** 应用按钮是否可用：刚应用过且参数没变就没什么可写回的。 */
export function canApply(state: ManualState): boolean {
  return state.phase !== 'applied' || state.stale;
}

export function canRestore(state: ManualState): boolean {
  return state.appliedImageHash !== null;
}

/** 面板数据源：状态文字、按钮可用性、缩放说明。UI 只负责画。 */
export function manualPanelModel(
  state: ManualState,
  view: ManualView = 'probe',
): ManualPanelModel {
  let status: string;
  if (state.phase === 'restored') {
    status = '已还原到处理前的原图；可以继续调参数再应用。';
  } else if (state.appliedImageHash !== null && state.stale) {
    status = `参数已改，画布上还是上次的结果（已过期）：点「应用」写回新结果，或点「还原」回到原图。`;
  } else if (state.phase === 'applied') {
    status = '已写回图层；点「还原」回到处理前。';
  } else {
    status = '拖动两个端点与收边看效果；点「应用」才写回图层。';
  }

  return {
    layerName: state.target.layerName,
    view,
    status,
    canApply: canApply(state),
    canRestore: canRestore(state),
    stale: state.stale,
    erodeSourcePixels: snapErode(state.params.erode),
    previewLabel:
      state.scale >= 1
        ? '预览与原图同尺寸'
        : `预览缩到 ${Math.round(state.scale * 100)}%（长边 ${PREVIEW_MAX_EDGE}px）`,
  };
}
