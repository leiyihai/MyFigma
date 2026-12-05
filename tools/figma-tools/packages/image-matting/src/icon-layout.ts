/**
 * 图标拆分的结果布局规划（#56）纯函数。
 *
 * 每张合图各自成块：散图块紧贴该合图的右侧（`x = 合图右边 + 间距`，`y = 合图顶边`），
 * 图标按合图内的像素坐标偏移；图层被缩放时，偏移与结果尺寸都乘「图层 ÷ 源图」的比例
 * （`scaleX`／`scaleY`）。多张合图分别以自己的位置为锚点，不会共用一列。
 * 同批结果块彼此重叠时，后来的块整体下移避开，散图与副本始终一起移动。
 *
 * 勾选统一尺寸副本时，副本块整体放在散图块的右侧，按散图的行列关系排成 `size × size`
 * 的网格；副本块顶部与散图的首行图标对齐，行列顺序与散图一致。副本边长是用户设定的
 * 固定值，不随图层缩放变化。
 *
 * 本模块不依赖 DOM、Canvas 或 Figma，供插件主线程与 Node 测试共用。
 */

import { clusterTolerance } from './icon-cluster.js';
import type { IconBox } from './icon-split.js';

/** 结果块与合图、块与块之间的默认间距。 */
export const ICON_LAYOUT_GAP = 40;
/** 统一尺寸副本之间的默认间距。 */
export const ICON_TILE_GAP = 8;

/** 页坐标（或块内坐标）矩形；宽高是实际尺寸。 */
export type PageRect = { x: number; y: number; width: number; height: number };

/** 一张合图的布局输入：页坐标包围盒 + 合图内已排序的图标外接框。 */
export type MontageLayout = {
  bounds: PageRect;
  icons: readonly IconBox[];
};

export type SplitLayoutOptions = {
  /** 结果块与合图、块与块之间的间距，默认 {@link ICON_LAYOUT_GAP}。 */
  gap?: number;
  /** 统一尺寸副本边长；省略或不是正整数时不规划副本。 */
  tileSize?: number;
  /** 副本之间的间距，默认 {@link ICON_TILE_GAP}。 */
  tileGap?: number;
  /** 同批其它合图已经占用的结果块（含副本块）；新块会整体下移避开。 */
  occupied?: readonly PageRect[];
  /**
   * 合图图层在页面上的显示宽度 ÷ 源图像素宽度，默认 1。
   * 图层被缩放时，散图偏移与结果图层尺寸都乘这个比例。
   */
  scaleX?: number;
  /** 合图图层显示高度 ÷ 源图像素高度，默认 1；与 {@link scaleX} 独立。 */
  scaleY?: number;
};

export type PlacedIcon = IconBox & { iconIndex: number };

export type PlacedTile = {
  iconIndex: number;
  /** 行／列序号（从 0 开始），只用于保持散图的行列关系。 */
  row: number;
  column: number;
  x: number;
  y: number;
  size: number;
};

export type SplitLayout = {
  /** 散图块在页面中的包围盒。 */
  block: PageRect;
  /** 按合图内坐标展开的散图位置。 */
  scatter: PlacedIcon[];
  /** 统一尺寸副本块；未勾选副本时为 undefined。 */
  tileBlock?: PageRect;
  /** 统一尺寸副本位置；未勾选副本时为空数组。 */
  tiles: PlacedTile[];
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validRect(rect: PageRect, label: string): void {
  if (!rect || !isFiniteNumber(rect.x) || !isFiniteNumber(rect.y)
    || !isFiniteNumber(rect.width) || !isFiniteNumber(rect.height)
    || rect.width < 0 || rect.height < 0) {
    throw new RangeError(`${label}必须是有限的页坐标矩形。`);
  }
}

function validBox(box: IconBox): void {
  if (!box || !Number.isInteger(box.x) || !Number.isInteger(box.y)
    || !Number.isInteger(box.width) || !Number.isInteger(box.height)
    || box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0) {
    throw new RangeError('图标外接框必须是正整数区域。');
  }
}

function validScale(value: number, label: string): void {
  if (!isFiniteNumber(value) || value <= 0) {
    throw new RangeError(`${label}必须是大于 0 的有限数值。`);
  }
}

function overlaps(a: PageRect, b: PageRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** 中心聚类：按坐标升序分配簇，簇中心随成员更新；容差内视为同一行／列。 */
function clusterCenters(centers: readonly number[], tolerance: number): number[] {
  const order = centers.map((center, index) => ({ center, index }))
    .sort((a, b) => a.center - b.center || a.index - b.index);
  const clusterCenters: number[] = [];
  const memberCounts: number[] = [];
  const assignments = new Array<number>(centers.length).fill(0);
  for (const entry of order) {
    let cluster = -1;
    for (let index = 0; index < clusterCenters.length; index += 1) {
      if (Math.abs(entry.center - clusterCenters[index]) <= tolerance) {
        cluster = index;
        break;
      }
    }
    if (cluster === -1) {
      cluster = clusterCenters.length;
      clusterCenters.push(entry.center);
      memberCounts.push(1);
    } else {
      clusterCenters[cluster] =
        (clusterCenters[cluster] * memberCounts[cluster] + entry.center) / (memberCounts[cluster] + 1);
      memberCounts[cluster] += 1;
    }
    assignments[entry.index] = cluster;
  }
  return assignments;
}

/** 与 `icon-split` 的行优先排序共用同一套容差：框尺寸中位数的一半，至少 4px。 */
function rowColumnIndices(icons: readonly IconBox[]): { rows: number[]; columns: number[] } {
  return {
    rows: clusterCenters(
      icons.map(icon => icon.y + icon.height / 2),
      clusterTolerance(icons.map(icon => icon.height))
    ),
    columns: clusterCenters(
      icons.map(icon => icon.x + icon.width / 2),
      clusterTolerance(icons.map(icon => icon.width))
    )
  };
}

/**
 * 规划一张合图的结果块。
 *
 * 散图块锚定在该合图右侧，图标位置 = 块左上 + 合图内像素坐标；副本块在散图块右侧、
 * 按行列序号排网格。与 `options.occupied` 中的块重叠时，整个块（含副本）下移到
 * 所有相交块的下方再加间距，重复直到不再相交。
 */
export function planSplitLayout(montage: MontageLayout, options: SplitLayoutOptions = {}): SplitLayout {
  if (!montage) throw new RangeError('缺少合图布局信息。');
  validRect(montage.bounds, '合图包围盒');
  const icons = montage.icons ?? [];
  for (const icon of icons) validBox(icon);

  const gap = options.gap ?? ICON_LAYOUT_GAP;
  if (!isFiniteNumber(gap) || gap < 0) throw new RangeError('结果块间距必须是大于等于 0 的有限数值。');
  const tileGap = options.tileGap ?? ICON_TILE_GAP;
  if (!isFiniteNumber(tileGap) || tileGap < 0) throw new RangeError('副本间距必须是大于等于 0 的有限数值。');
  const requestedTileSize = options.tileSize;
  const tileSize = Number.isInteger(requestedTileSize) && (requestedTileSize as number) > 0
    ? (requestedTileSize as number)
    : undefined;
  const occupied = options.occupied ?? [];
  for (const rect of occupied) validRect(rect, '已占用结果块');
  const scaleX = options.scaleX ?? 1;
  const scaleY = options.scaleY ?? 1;
  validScale(scaleX, '合图横向缩放');
  validScale(scaleY, '合图纵向缩放');

  const maxX = icons.reduce((value, icon) => Math.max(value, icon.x + icon.width), 0);
  const maxY = icons.reduce((value, icon) => Math.max(value, icon.y + icon.height), 0);
  const minY = icons.reduce((value, icon) => Math.min(value, icon.y), Number.POSITIVE_INFINITY);

  // 块宽高是画布上的实际范围：源图像素范围乘图层缩放；位置锚点仍是合图自己的页坐标。
  const block: PageRect = {
    x: montage.bounds.x + montage.bounds.width + gap,
    y: montage.bounds.y,
    width: maxX * scaleX,
    height: maxY * scaleY
  };

  let tileBlock: PageRect | undefined;
  let tileGrid: { rows: number[]; columns: number[] } | undefined;
  let tileWidth = 0;
  if (tileSize !== undefined && icons.length > 0) {
    tileGrid = rowColumnIndices(icons);
    tileWidth = tileSize;
    const rowCount = Math.max(...tileGrid.rows) + 1;
    const columnCount = Math.max(...tileGrid.columns) + 1;
    tileBlock = {
      x: block.x + block.width + gap,
      y: block.y + minY * scaleY,
      width: columnCount * (tileSize + tileGap) - tileGap,
      height: rowCount * (tileSize + tileGap) - tileGap
    };
  }

  // 同批块互不重叠：把整块（含副本）下移到相交块下方，重复到完全避开。
  if (occupied.length > 0 && (block.width > 0 || block.height > 0)) {
    let shift = 0;
    let moved = true;
    while (moved) {
      moved = false;
      const scatterAt = { ...block, y: block.y + shift };
      const tileAt = tileBlock ? { ...tileBlock, y: tileBlock.y + shift } : undefined;
      let bottom = Number.NEGATIVE_INFINITY;
      for (const rect of occupied) {
        if (overlaps(scatterAt, rect) || (tileAt !== undefined && overlaps(tileAt, rect))) {
          bottom = Math.max(bottom, rect.y + rect.height);
        }
      }
      if (bottom > Number.NEGATIVE_INFINITY) {
        shift = bottom + gap - block.y;
        moved = true;
      }
    }
    block.y += shift;
    if (tileBlock) tileBlock.y += shift;
  }

  const scatter: PlacedIcon[] = icons.map((icon, iconIndex) => ({
    iconIndex,
    x: block.x + icon.x * scaleX,
    y: block.y + icon.y * scaleY,
    width: icon.width * scaleX,
    height: icon.height * scaleY
  }));

  const tiles: PlacedTile[] = [];
  if (tileBlock && tileGrid) {
    const { rows, columns } = tileGrid;
    for (let iconIndex = 0; iconIndex < icons.length; iconIndex += 1) {
      tiles.push({
        iconIndex,
        row: rows[iconIndex],
        column: columns[iconIndex],
        x: tileBlock.x + columns[iconIndex] * (tileWidth + tileGap),
        y: tileBlock.y + rows[iconIndex] * (tileWidth + tileGap),
        size: tileWidth
      });
    }
  }

  return { block, scatter, tiles, ...(tileBlock ? { tileBlock } : {}) };
}
