/**
 * 自动模式的纯逻辑：选中图层 → 该处理谁、该跳过谁、该不该覆盖、面板上写什么。
 *
 * 这里不 import Figma、不 import canvas、不 import sharp，全部可以脱离宿主单测。
 * 算法本身在 `src/core/`；这个模块只做产品判断（哪些图层算"含图片"、图多大算超限、
 * 置信度不够时保持原样）。
 */

import { MIN_AUTO_CONFIDENCE } from '../core/options.ts';
import type { CutoutReport } from '../core/types.ts';
import type { LayerSnapshot } from './contract.ts';

/** Figma 的图片上限（单边像素）。超过就必须拒绝，不能静默缩小。 */
export const MAX_IMAGE_DIMENSION = 4096;

/** 一张图片填充的处理任务：图层 + 第几个填充 + 原图哈希。 */
export type ImageTask = {
  layerId: string;
  layerName: string;
  paintIndex: number;
  imageHash: string;
};

export type SkipReason =
  /** 图层没有任何可见的图片填充（纯色、文字、矢量、空图层…）。 */
  | 'no-image-fill'
  /** `node.fills` 是 `figma.mixed`，读不出填充数组。 */
  | 'fills-unavailable'
  /** 图片填充存在但 `imageHash` 为空。 */
  | 'image-hash-missing'
  /** 图层尺寸或图片像素尺寸超过 Figma 的 4096 上限。 */
  | 'too-large'
  /** 读图片字节失败（imageHash 失效等）。 */
  | 'read-failed'
  /** 字节解不出 RGBA（不是可读的 PNG/JPEG/GIF）。 */
  | 'decode-failed'
  /** 核心处理时抛错。 */
  | 'process-failed'
  /** 创建图片或替换 fill 失败。 */
  | 'apply-failed';

export type SkipEntry = {
  layerId: string;
  layerName: string;
  reason: SkipReason;
  /** 可以直接贴进面板的人话说明。 */
  detail: string;
};

/** 一次自动模式跑完的结果，也是面板的数据源。 */
export type AutoResult = {
  applied: AppliedEntry[];
  kept: KeptEntry[];
  skipped: SkipEntry[];
};

export type AppliedEntry = {
  layerId: string;
  layerName: string;
  paintIndex: number;
  confidence: number;
  /** 换下来的旧 imageHash——"还原本次"与 Ctrl+Z 之外的第二道保险。 */
  previousImageHash: string;
  newImageHash: string;
};

export type KeptEntry = {
  layerId: string;
  layerName: string;
  confidence: number;
  reason: 'low-confidence' | 'unsupported';
  detail: string;
};

/** 计划结果：要执行的任务 + 已经确定要跳过的图层。 */
export type Plan = {
  tasks: ImageTask[];
  skipped: SkipEntry[];
};

/** 尺寸超限的人话说明（图层尺寸与解码后的图片尺寸共用）。 */
export function oversizeDetail(width: number, height: number): string {
  return `尺寸 ${width}×${height} 超过 Figma 图片上限 ${MAX_IMAGE_DIMENSION}×${MAX_IMAGE_DIMENSION}`;
}

/**
 * 图层的可见图片填充。
 *
 * 隐藏的图片填充不参与处理：改了也看不见，却会让用户多一步撤销。
 * `fills` 为 null（mixed）时返回 null，与"没有图片填充"区分开。
 */
function visibleImagePaints(layer: LayerSnapshot): number[] | null {
  if (layer.fills === null) return null;
  const indices: number[] = [];
  layer.fills.forEach((paint, index) => {
    if (paint.type !== 'IMAGE') return;
    if (paint.visible === false) return;
    indices.push(index);
  });
  return indices;
}

/**
 * 把当前选区拆成任务与跳过清单。
 *
 * 顺序：先判"是不是图片图层"，再判尺寸。所以一个 8000px 的纯色底板会以
 * "没有图片填充"跳过，而不是被当成超限图片——它本来就不该进图片处理流程。
 */
export function planSelection(layers: readonly LayerSnapshot[]): Plan {
  const tasks: ImageTask[] = [];
  const skipped: SkipEntry[] = [];

  for (const layer of layers) {
    const paintIndices = visibleImagePaints(layer);

    if (paintIndices === null) {
      skipped.push({
        layerId: layer.id,
        layerName: layer.name,
        reason: 'fills-unavailable',
        detail: '填充读取失败',
      });
      continue;
    }

    if (paintIndices.length === 0) {
      skipped.push({
        layerId: layer.id,
        layerName: layer.name,
        reason: 'no-image-fill',
        detail: '没有图片填充',
      });
      continue;
    }

    if (layer.width > MAX_IMAGE_DIMENSION || layer.height > MAX_IMAGE_DIMENSION) {
      skipped.push({
        layerId: layer.id,
        layerName: layer.name,
        reason: 'too-large',
        detail: oversizeDetail(layer.width, layer.height),
      });
      continue;
    }

    for (const paintIndex of paintIndices) {
      const paint = layer.fills[paintIndex];
      const imageHash = typeof paint.imageHash === 'string' ? paint.imageHash : '';
      if (imageHash === '') {
        skipped.push({
          layerId: layer.id,
          layerName: layer.name,
          reason: 'image-hash-missing',
          detail: '图片填充没有 imageHash',
        });
        continue;
      }
      tasks.push({
        layerId: layer.id,
        layerName: layer.name,
        paintIndex,
        imageHash,
      });
    }
  }

  return { tasks, skipped };
}

/** 核心报告的判定结果：只有"支持且置信度达标"才允许覆盖原图。 */
export type ProcessDecision =
  | { kind: 'apply'; confidence: number }
  | { kind: 'keep'; reason: 'low-confidence' | 'unsupported'; detail: string };

export function decideOutcome(
  report: Pick<CutoutReport, 'supported' | 'autoProcessable' | 'confidence' | 'reason'>,
): ProcessDecision {
  if (report.supported && report.autoProcessable) {
    return { kind: 'apply', confidence: report.confidence };
  }
  if (!report.supported) {
    return {
      kind: 'keep',
      reason: 'unsupported',
      detail: report.reason ?? '背景不是浅色，无法自动处理',
    };
  }
  return {
    kind: 'keep',
    reason: 'low-confidence',
    detail: `置信度 ${Math.round(report.confidence * 100)}% 低于 ${Math.round(
      MIN_AUTO_CONFIDENCE * 100,
    )}%`,
  };
}

const SKIP_PREFIX: Record<SkipReason, string> = {
  'no-image-fill': '',
  'fills-unavailable': '',
  'image-hash-missing': '',
  'too-large': '',
  'read-failed': '读取图片字节失败：',
  'decode-failed': '解码失败：',
  'process-failed': '处理失败：',
  'apply-failed': '写回失败：',
};

/**
 * 跳过原因的人话。
 *
 * 前四种原因本身就写清了"为什么"，后四种是意外错误，需要把错误信息拼进去。
 * 返回的字符串直接进面板与报告，不要在别处再造一份措辞。
 */
export function describeSkip(entry: Pick<SkipEntry, 'reason' | 'detail'>): string {
  return `${SKIP_PREFIX[entry.reason]}${entry.detail}`;
}

/** 面板模型：三段清单 + 计数。UI 只负责把它画出来，不再做任何判断。 */
export type PanelModel = {
  summary: { applied: number; kept: number; skipped: number };
  applied: string[];
  kept: Array<{ name: string; detail: string }>;
  skipped: Array<{ name: string; detail: string }>;
};

export function buildPanelModel(result: AutoResult): PanelModel {
  return {
    summary: {
      applied: result.applied.length,
      kept: result.kept.length,
      skipped: result.skipped.length,
    },
    applied: result.applied.map((entry) => entry.layerName),
    kept: result.kept.map((entry) => ({ name: entry.layerName, detail: entry.detail })),
    skipped: result.skipped.map((entry) => ({
      name: entry.layerName,
      detail: describeSkip(entry),
    })),
  };
}
