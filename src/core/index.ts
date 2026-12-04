import type {
  CutoutOptions,
  CutoutResult,
  CutoutWarning,
  RgbaImage,
} from './types.ts';
import { ALPHA_FLOOR } from './options.ts';
import { buildMask } from './mask.ts';

/** 采样环一致性低于此值就认为背景可疑（渐变、暗角或不是均匀浅色）。 */
const MIN_CONFIDENCE = 0.9;

/**
 * 覆盖度落地成 8-bit 时，低于这个字节值的一律写 0。
 *
 * 蒙版本身已经把 < 0.15 压成 0；这里再多一道，是因为 α=0.15 取整后会落到 38（≈0.149），
 * 不挡住的话输出里就出现了 (0, 0.15) 区间的 α。
 */
const ALPHA_FLOOR_BYTE = Math.ceil(ALPHA_FLOOR * 255);

/** 把 0–1 覆盖度应用到源图，只改 alpha；RGB 原样保留。 */
function applyMask(source: RgbaImage, mask: Float32Array): RgbaImage {
  const data = new Uint8Array(source.data.length);
  for (let pixel = 0; pixel < mask.length; pixel += 1) {
    const offset = pixel * 4;
    data[offset] = source.data[offset];
    data[offset + 1] = source.data[offset + 1];
    data[offset + 2] = source.data[offset + 2];
    const alpha = Math.round(mask[pixel] * 255);
    data[offset + 3] = alpha > 0 && alpha < ALPHA_FLOOR_BYTE ? 0 : alpha;
  }
  return { data, width: source.width, height: source.height };
}

/**
 * 核心缝隙：源图字节 + 选项 → 输出图字节 + 报告。
 *
 * 纯函数、确定性、零依赖：不碰文件系统、不碰 canvas、无随机性。
 */
export function core(source: RgbaImage, options: CutoutOptions = {}): CutoutResult {
  const { mask, background, foregroundRatio, subjectTouchesBorder } = buildMask(source, options);

  const warnings: CutoutWarning[] = [];
  if (subjectTouchesBorder) warnings.push('subject-touches-border');
  if (background.consistency < MIN_CONFIDENCE) warnings.push('background-not-uniform');

  return {
    image: applyMask(source, mask),
    report: {
      background: background.color,
      foregroundRatio,
      confidence: background.consistency,
      warnings,
    },
  };
}
