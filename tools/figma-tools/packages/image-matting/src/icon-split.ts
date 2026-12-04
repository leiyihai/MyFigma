/**
 * 图标合图拆分（#55）纯像素核心。
 *
 * 输入是已经抠掉底色的直通 RGBA8：`alpha > 10` 视为前景，按 4 邻接标记连通域；
 * 丢掉小于 500 px 或不足最大块 2% 的碎块；外接框宽或高超过 300 px 的大块再按
 * 行／列投影找贯穿白缝切分；合并重叠框后按视觉行优先排序。
 *
 * 与 ArtistToolkit `tools/icon_export/core.py` 的拆图阶段同源，但只保留本插件需要的
 * 部分：不在这里抠图、不做统一尺寸、不读取帧描述数据。每个图标由
 * {@link cropIcon} 按外接框裁到原始像素，不缩放。
 *
 * 本模块不依赖 DOM、Canvas 或 Figma，供插件 UI 与 Node 测试共用。
 */

/** Alpha 大于该值才算前景；半透明暗边不参与连通域。 */
export const ICON_ALPHA_THRESHOLD = 10;

/** 小于该像素数的连通域视为噪声。 */
export const ICON_MIN_PIXELS = 500;

/** 不足全图最大连通块这一比例的碎块视为噪声；与 {@link ICON_MIN_PIXELS} 取并集。 */
export const ICON_MIN_MAX_RATIO = 0.02;

/** 外接框宽或高超过该值才进入白缝再切分。 */
export const ICON_SPLIT_MIN_EDGE = 300;

/** 贯穿分隔线的前景像素数上限：最忙方向峰值的这一比例（至少 1 像素）。 */
export const ICON_GAP_PEAK_RATIO = 0.02;

/** 投影谷的 prominence 下限：该方向峰值的这一比例。 */
export const ICON_GAP_PROMINENCE_RATIO = 0.1;

/** 投影谷的最小宽度（行／列数），避免把 1 px 缝隙当分隔。 */
export const ICON_GAP_MIN_WIDTH = 2;

/** 已有透明背景的判定阈值：`alpha < 10` 的像素占比达到该比例即视为已抠过底。 */
export const ICON_TRANSPARENT_RATIO = 0.05;

/** 内容外接框，单位为源图像素；宽高为实际像素数（右下边界为开区间）。 */
export type IconBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** 裁出的一张图标：与源图同格式的直通 RGBA8。 */
export type IconPixels = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

type Component = IconBox & { size: number };

function validateSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('图片尺寸必须为正整数。');
  }
}

function validateLength(data: Uint8Array | Uint8ClampedArray, width: number, height: number): void {
  if (data.length !== width * height * 4) {
    throw new RangeError('RGBA 数据长度与图片尺寸不匹配。');
  }
}

/**
 * 4 邻接连通域，返回未过滤的块（含像素数）。
 * 大图用显式队列，避免递归爆栈；每像素只入队一次。
 */
function labelComponents(
  foreground: Uint8Array,
  width: number,
  height: number
): Component[] {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const components: Component[] = [];

  for (let start = 0; start < total; start += 1) {
    if (foreground[start] === 0 || visited[start] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail] = start;
    tail += 1;
    visited[start] = 1;
    let size = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    while (head < tail) {
      const pixel = queue[head];
      head += 1;
      const x = pixel % width;
      const y = (pixel - x) / width;
      size += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0) {
        const next = pixel - 1;
        if (foreground[next] === 1 && visited[next] === 0) {
          visited[next] = 1;
          queue[tail] = next;
          tail += 1;
        }
      }
      if (x < width - 1) {
        const next = pixel + 1;
        if (foreground[next] === 1 && visited[next] === 0) {
          visited[next] = 1;
          queue[tail] = next;
          tail += 1;
        }
      }
      if (y > 0) {
        const next = pixel - width;
        if (foreground[next] === 1 && visited[next] === 0) {
          visited[next] = 1;
          queue[tail] = next;
          tail += 1;
        }
      }
      if (y < height - 1) {
        const next = pixel + width;
        if (foreground[next] === 1 && visited[next] === 0) {
          visited[next] = 1;
          queue[tail] = next;
          tail += 1;
        }
      }
    }

    components.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, size });
  }
  return components;
}

/**
 * 按尺寸过滤碎块：小于 {@link ICON_MIN_PIXELS} 或不足最大块
 * {@link ICON_MIN_MAX_RATIO} 的块被丢弃。两个条件都使用「小于」判定，
 * 恰好 500 px、恰好 2% 的块保留。
 */
function filterComponents(components: Component[]): Component[] {
  if (components.length === 0) return [];
  let maxSize = 0;
  for (const component of components) if (component.size > maxSize) maxSize = component.size;
  const ratioFloor = maxSize * ICON_MIN_MAX_RATIO;
  return components.filter(component =>
    component.size >= ICON_MIN_PIXELS && component.size >= ratioFloor);
}

function boxCenterY(box: IconBox): number {
  return box.y + box.height / 2;
}

function boxCenterX(box: IconBox): number {
  return box.x + box.width / 2;
}

/**
 * 视觉行优先排序：先按框中心聚类成行，再逐行从左到右。
 *
 * 不能只按左上角 y 排序，同一行图标的外接框高度可能不同。行容差取框高中位数的一半
 * （至少 4 px），可容忍少量上下错位；行内按中心 x 排序。
 */
function sortRowMajor(boxes: readonly IconBox[]): IconBox[] {
  if (boxes.length === 0) return [];
  const heights = boxes.map(box => Math.max(1, box.height - 1)).sort((a, b) => a - b);
  const typicalHeight = heights[Math.floor(heights.length / 2)];
  const rowTolerance = Math.max(4, typicalHeight * 0.5);
  const rows: { centerY: number; boxes: IconBox[] }[] = [];
  const ordered = [...boxes].sort((a, b) =>
    boxCenterY(a) - boxCenterY(b) || a.x - b.x || a.y - b.y);
  for (const box of ordered) {
    const centerY = boxCenterY(box);
    const row = rows.find(entry => Math.abs(centerY - entry.centerY) <= rowTolerance);
    if (row) {
      row.boxes.push(box);
      row.centerY = row.boxes.reduce((sum, entry) => sum + boxCenterY(entry), 0) / row.boxes.length;
    } else {
      rows.push({ centerY, boxes: [box] });
    }
  }
  rows.sort((a, b) => a.centerY - b.centerY);
  return rows.flatMap(row =>
    row.boxes.sort((a, b) => boxCenterX(a) - boxCenterX(b) || a.y - b.y));
}

function boxesOverlap(a: IconBox, b: IconBox): boolean {
  // 宽高是像素数，右／下边界为开区间；只有真正相交才合并，紧挨着的两块保持独立。
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** 合并所有真正相交的框；网格切分与交叠连通块都可能产生这种框。 */
function mergeOverlappingBoxes(boxes: readonly IconBox[]): IconBox[] {
  const merged = boxes.map(entry => ({ ...entry }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let left = 0; left < merged.length && !changed; left += 1) {
      for (let right = left + 1; right < merged.length; right += 1) {
        if (!boxesOverlap(merged[left], merged[right])) continue;
        const a = merged[left];
        const b = merged[right];
        const minX = Math.min(a.x, b.x);
        const minY = Math.min(a.y, b.y);
        merged[left] = {
          x: minX,
          y: minY,
          width: Math.max(a.x + a.width, b.x + b.width) - minX,
          height: Math.max(a.y + a.height, b.y + b.height) - minY
        };
        merged.splice(right, 1);
        changed = true;
        break;
      }
    }
  }
  return merged;
}

type ProjectionValley = {
  /** 谷底所在的投影序号；平台取中间。 */
  index: number;
  /** 谷底的前景数。 */
  value: number;
  /** 谷底相对两侧高峰的突出度。 */
  prominence: number;
  /** 在「谷底 + 一半突出度」高度上量出的宽度。 */
  width: number;
};

/**
 * 在一条行／列投影里找谷，语义对齐 `scipy.signal.find_peaks(-profile,
 * prominence=..., width=...)`：
 *
 * - 只认两侧都有更高投影的内部谷，端点不算分隔；
 * - 突出度 = 两侧最近高峰的较小值 − 谷底（寻找范围到出现更深谷为止）；
 * - 宽度在「谷底 + 突出度 / 2」的高度上量，单位是投影采样数；
 * - 连续相等的谷底按平台处理，取中间一列作为切分线。
 */
function findValleys(profile: readonly number[]): ProjectionValley[] {
  const valleys: ProjectionValley[] = [];
  let start = 0;
  while (start < profile.length) {
    let end = start;
    while (end + 1 < profile.length && profile[end + 1] === profile[start]) end += 1;
    const value = profile[start];
    const deeperOnLeft = start > 0 && profile[start - 1] > value;
    const deeperOnRight = end < profile.length - 1 && profile[end + 1] > value;
    if (deeperOnLeft && deeperOnRight) {
      let leftPeak = -Infinity;
      for (let index = start - 1; index >= 0 && profile[index] >= value; index -= 1) {
        if (profile[index] > leftPeak) leftPeak = profile[index];
      }
      let rightPeak = -Infinity;
      for (let index = end + 1; index < profile.length && profile[index] >= value; index += 1) {
        if (profile[index] > rightPeak) rightPeak = profile[index];
      }
      const prominence = Math.min(leftPeak, rightPeak) - value;
      if (Number.isFinite(prominence) && prominence > 0) {
        const halfLevel = value + prominence / 2;
        let left = start;
        while (left > 0 && profile[left - 1] <= halfLevel) left -= 1;
        let right = end;
        while (right < profile.length - 1 && profile[right + 1] <= halfLevel) right += 1;
        valleys.push({
          index: Math.floor((start + end) / 2),
          value,
          prominence,
          width: right - left + 1
        });
      }
    }
    start = end + 1;
  }
  return valleys;
}

/**
 * 对一个超大块做行／列投影白缝切分，返回按源图坐标表示的子块外接框。
 * 判定与阈值对齐 `icon_export.split_by_gaps`：分隔线必须接近穿透，图标内部空隙不切。
 */
function splitByGaps(
  foreground: Uint8Array,
  imageWidth: number,
  component: Component
): IconBox[] {
  const width = component.width;
  const height = component.height;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sourceRow = (component.y + y) * imageWidth + component.x;
    const targetRow = y * width;
    for (let x = 0; x < width; x += 1) {
      mask[targetRow + x] = foreground[sourceRow + x];
    }
  }

  const rowCounts = new Array<number>(height).fill(0);
  const columnCounts = new Array<number>(width).fill(0);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (mask[row + x] === 0) continue;
      rowCounts[y] += 1;
      columnCounts[x] += 1;
    }
  }

  let rowPeak = 0;
  for (const count of rowCounts) if (count > rowPeak) rowPeak = count;
  let columnPeak = 0;
  for (const count of columnCounts) if (count > columnPeak) columnPeak = count;
  if (rowPeak === 0 && columnPeak === 0) return [];

  // 贯穿判定：分隔线上的前景数不超过「最忙方向峰值」的 2%（至少 1 像素）。
  const gapLimit = Math.max(1, ICON_GAP_PEAK_RATIO * Math.max(rowPeak, columnPeak));
  const rowCuts = findValleys(rowCounts)
    .filter(valley =>
      valley.value <= gapLimit
      && valley.prominence >= rowPeak * ICON_GAP_PROMINENCE_RATIO
      && valley.width >= ICON_GAP_MIN_WIDTH)
    .map(valley => valley.index);
  const columnCuts = findValleys(columnCounts)
    .filter(valley =>
      valley.value <= gapLimit
      && valley.prominence >= columnPeak * ICON_GAP_PROMINENCE_RATIO
      && valley.width >= ICON_GAP_MIN_WIDTH)
    .map(valley => valley.index);

  const rows = [0, ...rowCuts, height];
  const columns = [0, ...columnCuts, width];
  const blocks: IconBox[] = [];
  for (let rowIndex = 0; rowIndex < rows.length - 1; rowIndex += 1) {
    const y1 = rows[rowIndex];
    const y2 = rows[rowIndex + 1];
    if (y2 <= y1) continue;
    for (let columnIndex = 0; columnIndex < columns.length - 1; columnIndex += 1) {
      const x1 = columns[columnIndex];
      const x2 = columns[columnIndex + 1];
      if (x2 <= x1) continue;
      let pixels = 0;
      let minX = x2;
      let maxX = -1;
      let minY = y2;
      let maxY = -1;
      for (let y = y1; y < y2; y += 1) {
        const row = y * width;
        for (let x = x1; x < x2; x += 1) {
          if (mask[row + x] === 0) continue;
          pixels += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      if (pixels < ICON_MIN_PIXELS || maxX < minX || maxY < minY) continue;
      blocks.push({
        x: component.x + minX,
        y: component.y + minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1
      });
    }
  }
  return blocks;
}

/**
 * 合图是否已经带透明背景：`alpha < {@link ICON_ALPHA_THRESHOLD}` 的像素占比
 * 达到 {@link ICON_TRANSPARENT_RATIO} 时视为已有透明区域，拆分时跳过抠图直接拆。
 */
export function montageHasTransparency(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  validateSize(width, height);
  validateLength(data, width, height);
  const total = width * height;
  let transparent = 0;
  for (let pixel = 0; pixel < total; pixel += 1) {
    if (data[pixel * 4 + 3] < ICON_ALPHA_THRESHOLD) transparent += 1;
  }
  return transparent / total >= ICON_TRANSPARENT_RATIO;
}

/**
 * 拆分一张已抠底的图标合图，返回按行优先排序、紧贴内容的外接框。
 * 拆不出任何块时返回空数组，由调用方按「疑似白缝不足」处理。
 */
export function segmentIconMontage(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): IconBox[] {
  validateSize(width, height);
  validateLength(data, width, height);
  const foreground = new Uint8Array(width * height);
  for (let pixel = 0; pixel < foreground.length; pixel += 1) {
    if (data[pixel * 4 + 3] > ICON_ALPHA_THRESHOLD) foreground[pixel] = 1;
  }
  const components = filterComponents(labelComponents(foreground, width, height));

  const boxes: IconBox[] = [];
  for (const component of components) {
    if (component.width > ICON_SPLIT_MIN_EDGE || component.height > ICON_SPLIT_MIN_EDGE) {
      boxes.push(...splitByGaps(foreground, width, component));
    } else {
      boxes.push({
        x: component.x, y: component.y, width: component.width, height: component.height
      });
    }
  }
  return sortRowMajor(mergeOverlappingBoxes(boxes));
}

/**
 * 按内容外接框裁出一张图标，行优先复制原始像素。
 *
 * 不缩放、不补边、不统一尺寸：输出宽高就是框的像素尺寸。背景保持源图的透明像素。
 */
export function cropIcon(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  region: IconBox
): IconPixels {
  validateSize(width, height);
  validateLength(data, width, height);
  const values = [region.x, region.y, region.width, region.height];
  if (!values.every(value => Number.isInteger(value))
    || region.width <= 0 || region.height <= 0
    || region.x < 0 || region.y < 0
    || region.x + region.width > width || region.y + region.height > height) {
    throw new RangeError('图标外接框必须是图片范围内的正整数区域。');
  }
  const output = new Uint8ClampedArray(region.width * region.height * 4);
  for (let row = 0; row < region.height; row += 1) {
    const sourceStart = ((region.y + row) * width + region.x) * 4;
    output.set(data.subarray(sourceStart, sourceStart + region.width * 4), row * region.width * 4);
  }
  return { width: region.width, height: region.height, data: output };
}
