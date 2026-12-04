import type { RgbaImage } from '../../src/core/types.ts';

export {
  alphaMae,
  bandStats,
  binaryIoU,
  boundaryBand,
} from '../../src/gate/metrics.ts';
export type { BandStats } from '../../src/gate/metrics.ts';

function format(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(4);
}

/**
 * 带指标名与差值的断言：失败信息必须能回答"是哪个指标、差多少"。
 *
 * 例：`IoU 未达标：实际 0.9312，要求 ≥ 0.9500，差 0.0188`
 */
export function assertMetric(
  name: string,
  actual: number,
  expectation: { atLeast?: number; atMost?: number; exactly?: number },
): void {
  if (expectation.atLeast !== undefined && actual < expectation.atLeast) {
    throw new Error(
      `${name} 未达标：实际 ${format(actual)}，要求 ≥ ${format(expectation.atLeast)}，差 ${format(expectation.atLeast - actual)}`,
    );
  }
  if (expectation.atMost !== undefined && actual > expectation.atMost) {
    throw new Error(
      `${name} 未达标：实际 ${format(actual)}，要求 ≤ ${format(expectation.atMost)}，差 ${format(actual - expectation.atMost)}`,
    );
  }
  if (expectation.exactly !== undefined && actual !== expectation.exactly) {
    throw new Error(
      `${name} 未达标：实际 ${format(actual)}，要求 = ${format(expectation.exactly)}，差 ${format(Math.abs(actual - expectation.exactly))}`,
    );
  }
}

// `RgbaImage` 曾是这个模块的公开类型出口，保持 re-export 以免下游 import 断掉。
export type { RgbaImage };
