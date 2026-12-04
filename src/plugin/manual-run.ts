/**
 * 手动模式的编排：打开会话 → 实时预览 → 应用（全分辨率）→ 还原。
 *
 * 算法不在这里、Figma 也不在这里：核心从 `src/core/` 来，宿主与编解码是注入的。
 * 因此同一份代码既跑在插件主线程（Figma 宿主 + 消息编解码），
 * 也跑在 headless 测试里（假宿主 + sharp 编解码）。
 *
 * 两条铁律：
 * 1. 预览跑在降采样图上（长边约 1200px），应用必须用**全分辨率源图**重算；
 * 2. 收边/软边以源图像素为单位，进预览核心前按缩放比例换算（见 `toPreviewOptions`）。
 */

import { core } from '../core/index.ts';
import type { CutoutOptions, CutoutReport, RgbaImage } from '../core/types.ts';
import { trimTransparent } from '../batch/trim.ts';
import type { Codec, Host } from './contract.ts';
import { MAX_IMAGE_DIMENSION, oversizeDetail } from './plan.ts';
import type { ManualBlockReason, ManualParams, ManualState } from './manual.ts';
import {
  MANUAL_PARAMS_STORAGE_KEY,
  PREVIEW_MAX_EDGE,
  decideManualTarget,
  initialManualState,
  manualApplyDone,
  manualRestoreDone,
  normalizeManualParams,
  previewScale,
  toCutoutOptions,
  toPreviewOptions,
  updateManualParams,
} from './manual.ts';
import { buildProbeView, downscale } from './preview.ts';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 一次预览的全部产物：两张图、报告，以及真正喂给核心的那组选项（测试与诊断都看它）。 */
export type ManualPreview = {
  /** 预览相对源图的缩放比例（1 表示没降采样）。 */
  scale: number;
  /** 换算后的核心选项：收边与软边是预览像素，容差不变。 */
  options: CutoutOptions;
  /** 「探针图 + 蒙版」：灰阶探针，透明度取蒙版 α。 */
  probe: RgbaImage;
  /** 「最终结果」：核心输出（可选裁边），UI 把它垫在棋盘格上。 */
  result: RgbaImage;
  report: CutoutReport;
};

export type ManualSession = {
  state: ManualState;
  /** 全分辨率源图。应用只能用它，不能用预览图。 */
  source: RgbaImage;
  preview: ManualPreview;
  /** 打开时定下的预览长边上限，之后每次重算沿用它。 */
  maxLongEdge: number;
};

export type OpenManualResult =
  | { kind: 'manual'; session: ManualSession }
  | { kind: 'blocked'; reason: ManualBlockReason; message: string };

export type OpenManualOptions = {
  /** 预览长边上限，默认约 1200px；测试里可以传更小值。 */
  maxLongEdge?: number;
};

/**
 * 在源图上算一次预览（纯函数、同步）。
 *
 * 降采样 → 按缩放换算选项 → 核心 → 合成探针图。裁边也在这里做，
 * 这样勾上"裁边"时预览看到的就是应用后真正写回的尺寸。
 */
export function computePreview(
  source: RgbaImage,
  params: ManualParams,
  maxLongEdge: number = PREVIEW_MAX_EDGE,
): ManualPreview {
  const scale = previewScale(source.width, source.height, maxLongEdge);
  const small = downscale(source, scale);
  const options = toPreviewOptions(params, scale);
  const cutout = core(small, options);
  const result = params.trim ? trimTransparent(cutout.image) : cutout.image;

  return {
    scale,
    options,
    probe: buildProbeView(small, cutout.image),
    result,
    report: cutout.report,
  };
}

/**
 * 打开手动模式：判定能不能进 → 取回上次参数 → 解码全分辨率源图 → 出第一张预览。
 *
 * 只读不写：这一步绝不碰图层的 fill，只有用户点「应用」才写回。
 */
export async function openManual(
  host: Host,
  codec: Codec,
  options: OpenManualOptions = {},
): Promise<OpenManualResult> {
  const layers = await host.getSelection();
  const decision = decideManualTarget(layers);
  if (decision.kind === 'blocked') return decision;

  // 读不到存储就按默认参数来：持久化是锦上添花，不该让手动模式开不了。
  let stored: unknown = undefined;
  try {
    stored = await host.storage.load();
  } catch {
    stored = undefined;
  }
  const params = normalizeManualParams(stored);

  let bytes: Uint8Array;
  try {
    bytes = await host.readImageBytes(decision.target.imageHash);
  } catch (error) {
    return { kind: 'blocked', reason: 'read-failed', message: `读取图片字节失败：${message(error)}` };
  }

  let source: RgbaImage;
  try {
    source = await codec.decode(bytes);
  } catch (error) {
    return { kind: 'blocked', reason: 'decode-failed', message: `解码失败：${message(error)}` };
  }

  // 与自动模式同一条规则：Figma 的图片上限是硬约束，不许静默缩小。
  if (source.width > MAX_IMAGE_DIMENSION || source.height > MAX_IMAGE_DIMENSION) {
    return {
      kind: 'blocked',
      reason: 'too-large',
      message: `尺寸 ${oversizeDetail(source.width, source.height)}，无法写回 Figma。`,
    };
  }

  const maxLongEdge = options.maxLongEdge ?? PREVIEW_MAX_EDGE;
  const preview = computePreview(source, params, maxLongEdge);

  return {
    kind: 'manual',
    session: {
      state: initialManualState(decision.target, params, preview.scale),
      source,
      preview,
      maxLongEdge,
    },
  };
}

/**
 * 拖滑杆：只重算预览，不读字节、不解码、不写回。
 *
 * 同步函数，主线程串行处理消息时不会被上一次预览打断——滑杆再快也只会排队，
 * 不会出现"旧参数的新预览盖掉新参数"的乱序。
 */
export function refreshManualPreview(session: ManualSession, params: ManualParams): ManualSession {
  const preview = computePreview(session.source, params, session.maxLongEdge);
  const state = updateManualParams(session.state, params);
  return { ...session, state: { ...state, scale: preview.scale }, preview };
}

/**
 * 点「应用」：用**全分辨率源图**按源图像素参数重算，编码 PNG 后原地换 fill。
 *
 * 写回只改 imageHash，节点的尺寸、坐标、圆角、效果都不动。参数同时存进
 * `host.storage`（失败不阻断写回——已经改好的图不该因为存参数失败被回滚）。
 */
export async function applyManual(
  host: Host,
  codec: Codec,
  session: ManualSession,
  params: ManualParams = session.state.params,
): Promise<ManualSession> {
  const cutout = core(session.source, toCutoutOptions(params));
  const image = params.trim ? trimTransparent(cutout.image) : cutout.image;
  const png = await codec.encodePng(image);
  const newImageHash = await host.createImage(png);

  const { layerId, paintIndex } = session.state.target;
  await host.replaceImageFill(layerId, paintIndex, newImageHash);

  try {
    await host.storage.save(normalizeManualParams(params));
  } catch {
    // 持久化失败不影响本次写回；下次打开会退回上一次成功保存的参数。
  }

  const preview = computePreview(session.source, params, session.maxLongEdge);
  const state = manualApplyDone(updateManualParams(session.state, params), newImageHash);
  return { ...session, state: { ...state, scale: preview.scale }, preview };
}

/**
 * 点「还原」：把 fill 换回**打开手动模式时**的原 imageHash。
 *
 * 应用多次之后再还原也只回一次原图——`originalImageHash` 在会话建立时就钉死了。
 */
export async function restoreManual(host: Host, session: ManualSession): Promise<ManualSession> {
  if (session.state.appliedImageHash === null) return session;

  const { layerId, paintIndex } = session.state.target;
  await host.replaceImageFill(layerId, paintIndex, session.state.originalImageHash);

  return { ...session, state: manualRestoreDone(session.state) };
}

/** 测试与 UI 共用的存储键（真实键在 `manual.ts`，这里只做转出）。 */
export { MANUAL_PARAMS_STORAGE_KEY };
