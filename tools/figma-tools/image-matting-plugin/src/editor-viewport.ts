/**
 * 点选去镂空的大图视口换算（#72）。
 *
 * 只做几何：适应窗口的缩放、居中、平移夹取、以指针为锚点的缩放、把指针位置换算成
 * 抠图原图的整数像素，以及「这次指针移动算拖动还是点选」。不碰 DOM、Canvas、Figma，
 * 也不做像素处理，所以可以在 Node 里按公开结果验证，不必只靠目视。
 *
 * 坐标口径：
 * - `offsetX` / `offsetY` 是画布左上角相对大图区域内容框（padding box）的 CSS 像素；
 * - 指针位置用视口（iframe）内坐标；画布矩形由 `getBoundingClientRect()` 给出；
 * - 原图像素坐标是整数，落在同一像素的任何位置都命中同一格。
 */

export type EditorSize = { width: number; height: number };

export type EditorPoint = { x: number; y: number };

export type EditorViewport = { scale: number; offsetX: number; offsetY: number };

/** 画布在视口里的显示矩形，与 `getBoundingClientRect()` 的四个值一致。 */
export type EditorRect = { left: number; top: number; width: number; height: number };

/** 适应窗口时的最大放大倍数：小图标不放到糊成马赛克，也给棋盘格留边。 */
export const EDITOR_MAX_FIT_SCALE = 8;

/** 手动缩放的上限；下限是当前的适应窗口倍数。 */
export const EDITOR_MAX_ZOOM = 32;

/** 平移时至少留在视野里的画布宽度／高度（CSS 像素）。 */
export const EDITOR_PAN_KEEP = 32;

/** 拖动判定的位移阈值（CSS 像素）：达到即算平移，不再触发点选。 */
export const EDITOR_DRAG_THRESHOLD = 4;

function positive(value: number): boolean {
  return typeof value === 'number' && isFinite(value) && value > 0;
}

/** 适应窗口的缩放倍数：取可用区域里更紧的一边，并限制在最大放大倍数以内。 */
export function fitEditorScale(image: EditorSize, stage: EditorSize): number {
  if (!image || !stage || !positive(image.width) || !positive(image.height)
      || !positive(stage.width) || !positive(stage.height)) {
    return 1;
  }
  const fit = Math.min(stage.width / image.width, stage.height / image.height, EDITOR_MAX_FIT_SCALE);
  return positive(fit) ? fit : 1;
}

/** 把视口夹到「画布至少留 EDITOR_PAN_KEEP 像素可见」的范围，纯函数，不修改入参。 */
export function clampEditorViewport(
  viewport: EditorViewport,
  image: EditorSize,
  stage: EditorSize
): EditorViewport {
  if (!viewport) return { scale: 1, offsetX: 0, offsetY: 0 };
  const scale = positive(viewport.scale) ? viewport.scale : 1;
  const displayWidth = image && positive(image.width) ? image.width * scale : 0;
  const displayHeight = image && positive(image.height) ? image.height * scale : 0;
  const clampAxis = (offset: number, display: number, available: number): number => {
    if (!isFinite(offset)) return 0;
    const min = EDITOR_PAN_KEEP - display;
    const max = available - EDITOR_PAN_KEEP;
    return Math.min(max, Math.max(min, offset));
  };
  return {
    scale,
    offsetX: clampAxis(viewport.offsetX, displayWidth, stage && positive(stage.width) ? stage.width : 0),
    offsetY: clampAxis(viewport.offsetY, displayHeight, stage && positive(stage.height) ? stage.height : 0)
  };
}

/** 初始视口：按适应窗口的倍数缩放并把画布居中；偏移取整到整数像素。 */
export function fitEditorViewport(image: EditorSize, stage: EditorSize): EditorViewport {
  const scale = fitEditorScale(image, stage);
  const width = image && positive(image.width) ? image.width : 0;
  const height = image && positive(image.height) ? image.height : 0;
  const availableWidth = stage && positive(stage.width) ? stage.width : 0;
  const availableHeight = stage && positive(stage.height) ? stage.height : 0;
  return clampEditorViewport({
    scale,
    offsetX: Math.round((availableWidth - width * scale) / 2),
    offsetY: Math.round((availableHeight - height * scale) / 2)
  }, image, stage);
}

/** 画布一个方向的实际显示尺寸；至少 1 像素，与 UI 的绘制口径一致。 */
function displaySize(original: number, scale: number): number {
  if (!positive(original) || !positive(scale)) return 1;
  return Math.max(1, Math.round(original * scale));
}

/**
 * 从一个倍数变到另一个倍数时，实际显示尺寸的变化比例。
 * 取整后的尺寸才是屏幕上的真实比例，直接用倍数之比会让锚点漂移。
 */
function displayRatio(original: number, current: number, next: number): number {
  const before = displaySize(original, current);
  const after = displaySize(original, next);
  return before > 0 ? after / before : next / current;
}

/**
 * 以 `anchor`（大图区域内容框内的坐标）为锚点缩放：锚点下的原图像素在缩放前后保持不动。
 * 倍数被夹在「适应窗口倍数」到 `EDITOR_MAX_ZOOM` 之间，随后仍按平移规则夹取。
 */
export function zoomEditorViewport(
  viewport: EditorViewport,
  image: EditorSize,
  stage: EditorSize,
  factor: number,
  anchor: EditorPoint
): EditorViewport {
  if (!viewport) return fitEditorViewport(image, stage);
  const current = positive(viewport.scale) ? viewport.scale : fitEditorScale(image, stage);
  const fit = fitEditorScale(image, stage);
  const wanted = current * (isFinite(factor) ? factor : 1);
  const scale = Math.min(EDITOR_MAX_ZOOM, Math.max(fit, wanted));
  if (!positive(scale) || Math.abs(scale - current) < 0.0001) {
    return { scale: current, offsetX: viewport.offsetX, offsetY: viewport.offsetY };
  }
  const point = anchor || { x: 0, y: 0 };
  // 画布显示尺寸取整后才上屏（`Math.round(边长 × 倍数)`），所以锚点比例必须按取整后
  // 的实际显示尺寸算，否则舍入会让指针下的原图像素漂移零点几个像素。
  const ratioX = displayRatio(image.width, current, scale);
  const ratioY = displayRatio(image.height, current, scale);
  return clampEditorViewport({
    scale,
    offsetX: point.x - (point.x - viewport.offsetX) * ratioX,
    offsetY: point.y - (point.y - viewport.offsetY) * ratioY
  }, image, stage);
}

/**
 * 把视口里的指针位置换算成抠图原图的整数像素；落在画布外或没有可用画布时返回 `null`。
 *
 * 只用画布当前的实际显示矩形，所以缩放、平移、取整与 devicePixelRatio 都不需要额外补偿：
 * 显示成什么样，点到哪里就是哪一格原图像素。
 */
export function editorPixelAt(
  client: EditorPoint,
  rect: EditorRect,
  image: EditorSize
): EditorPoint | null {
  if (!client || !rect || !image) return null;
  if (!positive(rect.width) || !positive(rect.height)
      || !positive(image.width) || !positive(image.height)) {
    return null;
  }
  const x = Math.floor((client.x - rect.left) * image.width / rect.width);
  const y = Math.floor((client.y - rect.top) * image.height / rect.height);
  if (!isFinite(x) || !isFinite(y) || x < 0 || y < 0 || x >= image.width || y >= image.height) {
    return null;
  }
  return { x, y };
}

/** 这次指针移动是否已经算拖动：任一方向位移达到阈值即平移视图，不再点选。 */
export function editorDragMoved(start: EditorPoint, current: EditorPoint): boolean {
  if (!start || !current) return false;
  return Math.abs(current.x - start.x) >= EDITOR_DRAG_THRESHOLD
    || Math.abs(current.y - start.y) >= EDITOR_DRAG_THRESHOLD;
}
