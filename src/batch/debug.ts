/**
 * 调试图：把"它自己拿不准"的地方染红叠在原图上，给人一眼看懂的机会。
 *
 * 口径（与核心的 `edgeAnomaly` 同源）：**过渡带里、去污染后仍然接近背景亮度的像素**。
 * 真边缘被反算后应该明显偏离背景色；如果反算完还很亮，说明这条边还坐在背景上，
 * 工具对那里没有把握——这正是白边/蒙版偏高的可见形态。
 *
 * 候选集按置信度逐级放宽，保证低置信度的图**一定标出东西**（也一定不全红）：
 * 1. 过渡带（0<α<255）里残留亮度接近背景的像素；
 * 2. 若一个都没有，就标整条过渡带；
 * 3. 连过渡带都没有（硬边），标可见轮廓（不透明像素中挨着透明像素的那一圈）；
 * 4. 以上都为空（例如整幅均匀），标最外 1px 画框——"背景取样本身不可信"。
 */

import type { BackgroundColor, RgbaImage } from '../core/types.ts';
import { luminance } from '../core/background.ts';
import { EDGE_CONTAMINATION_MARGIN } from '../core/options.ts';

const RED: readonly [number, number, number] = [255, 0, 0];

/** 第 1 级候选：过渡带里残留亮度仍接近背景的像素。 */
function findContaminatedEdge(image: RgbaImage, backgroundLuma: number): Uint8Array {
  const { data } = image;
  const marks = new Uint8Array(image.width * image.height);
  const contaminatedAbove = backgroundLuma - EDGE_CONTAMINATION_MARGIN;

  for (let pixel = 0; pixel < marks.length; pixel += 1) {
    const offset = pixel * 4;
    const alpha = data[offset + 3];
    if (alpha === 0 || alpha === 255) continue;
    const residual = luminance(data[offset], data[offset + 1], data[offset + 2]);
    if (residual >= contaminatedAbove) marks[pixel] = 1;
  }
  return marks;
}

/** 第 2 级候选：整条过渡带。 */
function findTransitionBand(image: RgbaImage): Uint8Array {
  const { data } = image;
  const marks = new Uint8Array(image.width * image.height);
  for (let pixel = 0; pixel < marks.length; pixel += 1) {
    const alpha = data[pixel * 4 + 3];
    if (alpha > 0 && alpha < 255) marks[pixel] = 1;
  }
  return marks;
}

/** 第 3 级候选：可见轮廓——不透明像素里四邻域有透明像素的那一圈。 */
function findVisibleOutline(image: RgbaImage): Uint8Array {
  const { width, height, data } = image;
  const marks = new Uint8Array(width * height);
  const isOpaque = (x: number, y: number): boolean => data[(y * width + x) * 4 + 3] > 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isOpaque(x, y)) continue;
      const onEdge =
        (x > 0 && !isOpaque(x - 1, y)) ||
        (x < width - 1 && !isOpaque(x + 1, y)) ||
        (y > 0 && !isOpaque(x, y - 1)) ||
        (y < height - 1 && !isOpaque(x, y + 1));
      if (onEdge) marks[y * width + x] = 1;
    }
  }
  return marks;
}

/** 第 4 级候选：最外 1px 画框。 */
function findBorderFrame(image: RgbaImage): Uint8Array {
  const { width, height } = image;
  const marks = new Uint8Array(width * height);
  for (let x = 0; x < width; x += 1) {
    marks[x] = 1;
    marks[(height - 1) * width + x] = 1;
  }
  for (let y = 0; y < height; y += 1) {
    marks[y * width] = 1;
    marks[y * width + width - 1] = 1;
  }
  return marks;
}

function countMarks(marks: Uint8Array): number {
  let count = 0;
  for (const mark of marks) if (mark === 1) count += 1;
  return count;
}

/** 返回新图：被标出的像素染成纯红并置为不透明，其余像素原样保留。 */
export function renderDebugImage(image: RgbaImage, background: BackgroundColor): RgbaImage {
  const backgroundLuma = luminance(background.r, background.g, background.b);
  let marks = findContaminatedEdge(image, backgroundLuma);
  if (countMarks(marks) === 0) marks = findTransitionBand(image);
  if (countMarks(marks) === 0) marks = findVisibleOutline(image);
  if (countMarks(marks) === 0) marks = findBorderFrame(image);

  const data = new Uint8Array(image.data);
  for (let pixel = 0; pixel < marks.length; pixel += 1) {
    if (marks[pixel] !== 1) continue;
    const offset = pixel * 4;
    data[offset] = RED[0];
    data[offset + 1] = RED[1];
    data[offset + 2] = RED[2];
    data[offset + 3] = 255;
  }

  return { data, width: image.width, height: image.height };
}
