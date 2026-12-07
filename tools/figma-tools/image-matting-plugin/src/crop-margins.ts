/**
 * 手动裁切的画布交互换算：四条边距、指针命中的边、拖动后的整数像素边距。
 *
 * 只做几何，不碰 DOM、Canvas 或 Figma，供插件 UI 与 Node 测试共用。
 * 边距以原图像素计；`left = 10` 表示线的中心落在第 10 列和第 11 列之间，
 * 保留区从第 11 列（下标 10）开始。
 */

export type CropMargins = { left: number; right: number; top: number; bottom: number };

export type CropEdge = 'left' | 'right' | 'top' | 'bottom';

export type CropRect = { left: number; top: number; width: number; height: number };

export type CropImage = { width: number; height: number };

export type CropPoint = { x: number; y: number };

/** 指针离标记线多近才算抓到了它（CSS 像素）。 */
export const CROP_EDGE_TOLERANCE = 6;

function positive(value: unknown): value is number {
  return typeof value === 'number' && isFinite(value) && value > 0;
}

function integer(value: unknown): number {
  return typeof value === 'number' && isFinite(value) ? Math.trunc(value) : 0;
}

/** 把任意边距整理成原图内的非负整数，并保证保留区至少 1 × 1。 */
export function normalizeMargins(margins: CropMargins, width: number, height: number): CropMargins {
  if (!positive(width) || !positive(height)) return { left: 0, right: 0, top: 0, bottom: 0 };
  const raw = margins && typeof margins === 'object' ? margins : ({} as CropMargins);
  const w = Math.floor(width);
  const h = Math.floor(height);
  const left = Math.min(Math.max(0, integer(raw.left)), w - 1);
  const right = Math.min(Math.max(0, integer(raw.right)), w - 1 - left);
  const top = Math.min(Math.max(0, integer(raw.top)), h - 1);
  const bottom = Math.min(Math.max(0, integer(raw.bottom)), h - 1 - top);
  return { left, right, top, bottom };
}

/** 只移动一条边；超过图片边界或对边时夹到仍能留下 1 像素的位置。 */
export function setCropMargin(
  margins: CropMargins,
  edge: CropEdge,
  value: number,
  width: number,
  height: number
): CropMargins {
  const current = normalizeMargins(margins, width, height);
  const next = { ...current };
  if (edge === 'left') next.left = Math.min(Math.max(0, integer(value)), width - 1 - current.right);
  else if (edge === 'right') next.right = Math.min(Math.max(0, integer(value)), width - 1 - current.left);
  else if (edge === 'top') next.top = Math.min(Math.max(0, integer(value)), height - 1 - current.bottom);
  else next.bottom = Math.min(Math.max(0, integer(value)), height - 1 - current.top);
  return normalizeMargins(next, width, height);
}

/** 保留区尺寸（至少 1 × 1）。 */
export function cropKeptSize(width: number, height: number, margins: CropMargins): CropImage {
  const safe = normalizeMargins(margins, width, height);
  return {
    width: Math.max(1, Math.floor(width) - safe.left - safe.right),
    height: Math.max(1, Math.floor(height) - safe.top - safe.bottom)
  };
}

/** 四条边是否都在原位（用于禁用「生成裁切结果」）。 */
export function cropMarginsChanged(margins: CropMargins): boolean {
  if (!margins) return false;
  return margins.left !== 0 || margins.right !== 0 || margins.top !== 0 || margins.bottom !== 0;
}

function inside(value: number, min: number, size: number, tolerance: number): boolean {
  return value >= min - tolerance && value <= min + size + tolerance;
}

/**
 * 指针命中的边；没有命中返回 null。
 *
 * 画布显示矩形可能被缩放／平移，距离按 CSS 像素算；边距本身仍按原图像素换算，
 * 所以放得再大，抓的仍是同一条像素边界。
 */
export function cropEdgeAt(
  client: CropPoint,
  rect: CropRect,
  image: CropImage,
  margins: CropMargins,
  tolerance: number = CROP_EDGE_TOLERANCE
): CropEdge | null {
  if (!client || !rect || !image || !positive(rect.width) || !positive(rect.height)
    || !positive(image.width) || !positive(image.height)) {
    return null;
  }
  const safe = normalizeMargins(margins, image.width, image.height);
  const scaleX = rect.width / image.width;
  const scaleY = rect.height / image.height;
  const left = rect.left + safe.left * scaleX;
  const right = rect.left + (image.width - safe.right) * scaleX;
  const top = rect.top + safe.top * scaleY;
  const bottom = rect.top + (image.height - safe.bottom) * scaleY;
  const candidates: { edge: CropEdge; distance: number }[] = [];
  if (inside(client.y, rect.top, rect.height, tolerance)) {
    candidates.push({ edge: 'left', distance: Math.abs(client.x - left) });
    candidates.push({ edge: 'right', distance: Math.abs(client.x - right) });
  }
  if (inside(client.x, rect.left, rect.width, tolerance)) {
    candidates.push({ edge: 'top', distance: Math.abs(client.y - top) });
    candidates.push({ edge: 'bottom', distance: Math.abs(client.y - bottom) });
  }
  let best: CropEdge | null = null;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    if (candidate.distance <= tolerance && candidate.distance < bestDistance) {
      best = candidate.edge;
      bestDistance = candidate.distance;
    }
  }
  return best;
}

/**
 * 拖动一条边后的边距：把指针换算成原图坐标后吸附到整数像素边界。
 * 指针在图片外时仍按最近的合法边距夹取，不会产生越界值。
 */
export function cropMarginsFromPointer(
  edge: CropEdge,
  client: CropPoint,
  rect: CropRect,
  image: CropImage,
  margins: CropMargins
): CropMargins {
  const safe = normalizeMargins(margins, image.width, image.height);
  if (!client || !rect || !image || !positive(rect.width) || !positive(rect.height)) return safe;
  const x = Math.round((client.x - rect.left) * image.width / rect.width);
  const y = Math.round((client.y - rect.top) * image.height / rect.height);
  if (edge === 'left') return setCropMargin(safe, 'left', x, image.width, image.height);
  if (edge === 'right') return setCropMargin(safe, 'right', image.width - x, image.width, image.height);
  if (edge === 'top') return setCropMargin(safe, 'top', y, image.width, image.height);
  return setCropMargin(safe, 'bottom', image.height - y, image.width, image.height);
}
