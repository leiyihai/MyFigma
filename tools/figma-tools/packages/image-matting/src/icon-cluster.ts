/**
 * 图标行／列聚类容差（`icon-split` 的行优先排序与 `icon-layout` 的副本网格共用）。
 *
 * 容差取框尺寸（高度或宽度）中位数的一半，至少 4px。尺寸按「像素数 - 1」参与，
 * 与 `icon-split` 原先的行容差算法一致，保证拆分排序与副本行列序号对得上。
 */
export function clusterTolerance(sizes: readonly number[]): number {
  if (sizes.length === 0) return 4;
  const values = sizes.map(size => Math.max(1, size - 1)).sort((a, b) => a - b);
  const median = values[Math.floor(values.length / 2)];
  return Math.max(4, median * 0.5);
}
