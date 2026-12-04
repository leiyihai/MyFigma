import type { RgbaImage } from '../../src/core/types.ts';

const OPAQUE_THRESHOLD = 127;

function binaryAt(image: RgbaImage, pixel: number): boolean {
  return image.data[pixel * 4 + 3] > OPAQUE_THRESHOLD;
}

/** 两张图二值蒙版的交并比；用于"离正常图多近"的验收。 */
export function binaryIoU(actual: RgbaImage, expected: RgbaImage): number {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(
      `尺寸不一致：实际 ${actual.width}×${actual.height}，期望 ${expected.width}×${expected.height}`,
    );
  }
  let intersection = 0;
  let union = 0;
  for (let pixel = 0; pixel < actual.width * actual.height; pixel += 1) {
    const a = binaryAt(actual, pixel);
    const e = binaryAt(expected, pixel);
    if (a && e) intersection += 1;
    if (a || e) union += 1;
  }
  return union === 0 ? 1 : intersection / union;
}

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
