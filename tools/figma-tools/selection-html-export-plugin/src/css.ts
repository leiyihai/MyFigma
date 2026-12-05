/**
 * CSS 数值与圆角的唯一实现（生成器与图片填充共用）。
 *
 * 圆角在 #62 的图层样式与 #63 的图片填充里都要写一遍 `border-radius`，两处各一套
 * 是评审点名的重复实现；这里收成一份，两边都调用它，保证同一图层无论有没有图片
 * 填充，圆角都完全一致。
 */

/** 保留最多三位小数并去掉尾零；-0 归一成 0，避免 CSS 里出现 `-0px`。 */
export function num(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Number(value.toFixed(3));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** 圆角只需要读这两个字段；用结构类型避免和生成器的快照类型互相 import。 */
export type CornerRadiusSource = {
  /** 逐角半径，顺序为左上、右上、右下、左下；与 cornerRadius 同时存在时以它为准。 */
  cornerRadii?: readonly number[] | null;
  /** 四角相同半径时的简写。 */
  cornerRadius?: number | null;
};

/**
 * 圆角 CSS：逐角优先（左上／右上／右下／左下），四角相同时退化成单值。
 * 没有圆角时返回 null，调用方不写多余声明。
 */
export function borderRadiusCss(node: CornerRadiusSource): string | null {
  const radii = node.cornerRadii;
  if (radii && radii.some(radius => radius > 0.001)) {
    const values = radii.map(radius => `${num(Math.max(0, radius))}px`).join(' ');
    return `border-radius:${values}`;
  }
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0.001) {
    return `border-radius:${num(node.cornerRadius)}px`;
  }
  return null;
}
