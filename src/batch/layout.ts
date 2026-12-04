/**
 * 批量交付的命名与归置规则（纯函数，不碰文件系统）。
 *
 * 这是票 06 里唯一被要求单测的部分：给一组相对路径 + 核心判定结果，
 * 就能算出产物该落到哪、要不要附调试图、整批该用什么退出码。
 * 文件读写、解码、出图都在壳里，这个模块可以脱离真实图片测。
 */

import path from 'node:path';

/** 成品文件名后缀：加在原文件名之后，输入永远不被覆盖。 */
export const PRODUCT_SUFFIX = '__cutout';
/** 低置信度（待人工复核）文件名后缀。 */
export const REVIEW_SUFFIX = '__lowconf';
/** 调试图文件名后缀。 */
export const DEBUG_SUFFIX = '__debug';
/** 待复核产物所在的子目录名（跟着源文件所在目录走，递归时逐层保留）。 */
export const REVIEW_DIR = '_review';

/** 核心报告里与本模块相关的两个结论。 */
export type Verdict = {
  supported: boolean;
  autoProcessable: boolean;
};

/** 一张图的归置结果；路径都相对输出根目录，分隔符随平台。 */
export type Placement = {
  /** `product` 进成品目录；`review` 进 `_review/` 等人工看。 */
  kind: 'product' | 'review';
  relativeOutput: string;
  /** 成品没有调试图（null）；进 `_review/` 的必有一张。 */
  relativeDebug: string | null;
};

/** 能不能不进人工复核就直接交付：两个结论都通过才算。 */
export function isAutoDeliverable(verdict: Verdict): boolean {
  return verdict.supported && verdict.autoProcessable;
}

/**
 * 算出一张图的落点。
 *
 * - 成品：`<同名目录>/<原名>__cutout.png`
 * - 待复核：`<同名目录>/_review/<原名>__lowconf.png` + `<原名>__debug.png`
 *
 * 目录结构原样保留（递归批量的子目录不会摊平，不同目录的同名图不会打架）。
 * 只去掉最后一个扩展名：`image.v2.png` → `image.v2__cutout.png`。
 */
export function planPlacement(relativeInput: string, verdict: Verdict): Placement {
  const directory = path.dirname(relativeInput);
  const stem = path.basename(relativeInput, path.extname(relativeInput));
  const base = directory === '.' ? '' : directory;

  if (isAutoDeliverable(verdict)) {
    return {
      kind: 'product',
      relativeOutput: path.join(base, `${stem}${PRODUCT_SUFFIX}.png`),
      relativeDebug: null,
    };
  }

  const reviewDirectory = path.join(base, REVIEW_DIR);
  return {
    kind: 'review',
    relativeOutput: path.join(reviewDirectory, `${stem}${REVIEW_SUFFIX}.png`),
    relativeDebug: path.join(reviewDirectory, `${stem}${DEBUG_SUFFIX}.png`),
  };
}

/** 一批跑完的计数。 */
export type BatchTally = {
  succeeded: number;
  review: number;
  skipped: number;
};

/**
 * 整批的退出码：全部成功 0；存在待复核或跳过 1；参数/IO 致命错误 2。
 *
 * `fatal` 表示"整批没跑起来"（输入路径不存在、输出目录建不出来这类），
 * 它压过其它计数——这种情况下不该用 1 假装只是一两张图有问题。
 */
export function batchExitCode(tally: BatchTally, fatal = false): 0 | 1 | 2 {
  if (fatal) return 2;
  return tally.review > 0 || tally.skipped > 0 ? 1 : 0;
}
