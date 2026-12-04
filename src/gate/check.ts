import type { CutoutOptions } from '../core/types.ts';

/**
 * 闸门判据。阈值直接来自 spec「Testing Decisions」，一个都不许在这里松动：
 * 为了让闸门变绿而调阈值，等于把"改坏了"重新定义成"没坏"。
 *
 * 注意 `brightRatioMultiple` 是**相对正常图**的倍数——这是规格里唯一的相对判据；
 * 「离正常图 ≤ 离翻车图的 1/3」已被实测推翻并明令禁用（翻车样本的蒙版与本流水线
 * erode 0 几乎一致，那个距离量的是蒙版松紧，不是边缘干不干净）。
 */
export const THRESHOLDS = {
  /** 对上「正常图」的蒙版平均绝对误差。 */
  alphaMae: 0.04,
  /** 对上「正常图」的二值蒙版交并比。 */
  iou: 0.98,
  /** 边界带亮像素占比最多是「正常图」的几倍。 */
  brightRatioMultiple: 2,
  /** 关掉去污染后，边界带平均亮度必须至少升高的相对幅度。 */
  decontaminationLift: 0.05,
} as const;

/** 一张图量完后的票面。亮度是 0–255 的原始值，不是归一化的。 */
export type CaseMetrics = {
  alphaMae: number;
  iou: number;
  brightRatio: number;
  referenceBrightRatio: number;
  bandPixels: number;
  referenceBandPixels: number;
  /** 去污染开着时的边界带平均亮度。 */
  bandLuminance: number;
  /** 关掉去污染（同一蒙版）时的边界带平均亮度。 */
  plainBandLuminance: number;
};

export type MetricFailure = {
  file: string;
  metric: string;
  actual: string;
  threshold: string;
  /** 给终端打印的一行话：哪张、哪项、实测多少、阈值多少。 */
  message: string;
};

/**
 * 去污染的"提升"幅度（相对值）。
 *
 * 基线亮度恰好是 0 时百分比没有定义：只要关掉去污染后亮度 > 0，就说明去污染
 * 确实在把边缘压暗，记为 +∞ 通过（这 7 张里有几张边界带就是纯黑描边）。
 */
export function decontaminationLift(bandLuminance: number, plainBandLuminance: number): number {
  if (bandLuminance === 0) return plainBandLuminance > 0 ? Number.POSITIVE_INFINITY : 0;
  return (plainBandLuminance - bandLuminance) / bandLuminance;
}

function fixed(value: number, digits: number): string {
  return value.toFixed(digits);
}

function percent(value: number): string {
  return value === Number.POSITIVE_INFINITY ? '∞' : `${(value * 100).toFixed(1)}%`;
}

function failure(
  file: string,
  metric: string,
  actual: string,
  threshold: string,
): MetricFailure {
  return { file, metric, actual, threshold, message: `${file}：${metric} 实测 ${actual}，阈值 ${threshold}` };
}

/** 按 spec 判据逐项量一张图；返回空数组才算过关。 */
export function evaluateCase(file: string, metrics: CaseMetrics): MetricFailure[] {
  const failures: MetricFailure[] = [];

  if (metrics.bandPixels === 0) {
    failures.push(failure(file, '边界带', '0 像素', '≥ 1 像素'));
  }
  if (metrics.referenceBandPixels === 0) {
    failures.push(failure(file, '边界带（「正常图」）', '0 像素', '≥ 1 像素'));
  }

  if (metrics.alphaMae > THRESHOLDS.alphaMae) {
    failures.push(
      failure(file, 'αMAE', fixed(metrics.alphaMae, 4), `≤ ${fixed(THRESHOLDS.alphaMae, 4)}`),
    );
  }

  if (metrics.iou < THRESHOLDS.iou) {
    failures.push(failure(file, 'IoU', fixed(metrics.iou, 4), `≥ ${fixed(THRESHOLDS.iou, 4)}`));
  }

  const brightLimit = metrics.referenceBrightRatio * THRESHOLDS.brightRatioMultiple;
  if (metrics.brightRatio > brightLimit) {
    failures.push(failure(file, '边界带亮像素占比', fixed(metrics.brightRatio, 3), `≤ ${fixed(brightLimit, 3)}`));
  }

  const lift = decontaminationLift(metrics.bandLuminance, metrics.plainBandLuminance);
  if (lift < THRESHOLDS.decontaminationLift) {
    failures.push(
      failure(file, '去污染提升', percent(lift), `≥ ${percent(THRESHOLDS.decontaminationLift)}`),
    );
  }

  return failures;
}

/** 一张图跑闸门需要的输入。选项来自语料的期望表，闸门不自己发明参数。 */
export type GateCase = {
  file: string;
  options: CutoutOptions;
};
