/**
 * 字体匹配与文本字符收集（纯函数，主线程、UI 与生成器共用）。
 *
 * 字体文件由构建期打包，运行时只以「family/style → 子集后的字节」形式注入；
 * 这里不读文件、不调 fontkit，只按 #59 的约定做三件事：
 * 1. 文本节点的 family 名 → 字体包里的 family（大小写与首尾空白不敏感）；
 * 2. 匹配不上时用字体包里 family 名含 fallback 的兜底字体，并保留原字族名；
 * 3. 按「这一屏实际用到的字符」把文本分组，供运行时逐组子集化。
 */

/** 字体包里的一张字面（一个 family + style）。 */
export type FontFaceMeta = {
  family: string;
  style: string;
  /** 兜底字体：文本节点的 family 匹配不上时用它渲染。 */
  fallback?: boolean;
};

/** 运行时注入生成器的字面：匹配信息 + 子集化后的字体字节（base64）。 */
export type EmbeddedFont = FontFaceMeta & {
  base64: string;
  weight: number;
  italic: boolean;
};

/** 一个文本节点最终用哪个字面渲染；missingFamily 有值表示原字族没匹配上。 */
export type FontAssignment = {
  family: string;
  style: string;
  weight: number;
  italic: boolean;
  /** 命中的字面是否来自字体包；false 表示用系统字体名渲染。 */
  embedded: boolean;
  missingFamily?: string;
};

export type MissingFont = { family: string; usedBy: string };

/**
 * 字体缺项：**子集化失败或字体文件不可用**（#59／#66 的口径）。
 * 「未匹配字族」不在其中——它只在面板报告里列出，不构成缺项。
 *
 * 运行时（`font-runtime.ts`）产出它，生成器直接消费同一个类型，
 * 不再在 `ui.html` 里从 `message` 手工改写成 `reason`。
 */
export type FontFailure = { family: string; style: string; reason: string };

export type FontPlan = {
  assignments: Record<string, FontAssignment>;
  missingFonts: MissingFont[];
};

/** 同一字面（family + style）在这一屏里要用到的字符，去重且保持首次出现顺序。 */
export type FontGroup = FontFaceMeta & { text: string };

/** 只依赖文本节点所需字段的结构类型，避免与生成器的快照类型互相 import。 */
export type FontTextSnapshot = {
  characters: string;
  fontFamily: string;
  fontStyle?: string;
  fontWeight?: number;
};

export type FontTreeNode = {
  id: string;
  name: string;
  visible?: boolean;
  text?: FontTextSnapshot | null;
  children: readonly FontTreeNode[];
};

const WEIGHT_KEYWORDS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  normal: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900
};

/**
 * 字体样式名 → CSS 字重。Figma 的 fontStyle 是自由文本（如 "Bold"、"Semibold Italic"），
 * 先拆词再按关键字映射；拆不出来时按常规字重处理，不猜。
 */
export function styleWeight(style: string): number {
  const words = String(style || '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  let weight = 400;
  for (const word of words) {
    const value = WEIGHT_KEYWORDS[word];
    if (value) weight = value;
  }
  return weight;
}

export function styleItalic(style: string): boolean {
  return /italic|oblique/i.test(String(style || ''));
}

function normalized(value: string): string {
  return String(value || '').trim().toLowerCase();
}

/** 两个 family／style 是否同一字面。中文族名原样比较，英文忽略大小写。 */
export function sameFace(left: FontFaceMeta, right: FontFaceMeta): boolean {
  return normalized(left.family) === normalized(right.family) && normalized(left.style) === normalized(right.style);
}

/**
 * 在字体包里找与节点 family/style 对应的字面：
 * family 必须同名；style 优先精确匹配，其次 Regular，再退到该 family 的第一张。
 * 字体包里没有这个 family 时返回 null（由调用方决定是否用兜底字体）。
 */
export function matchFace(faces: readonly FontFaceMeta[], family: string, style: string): FontFaceMeta | null {
  const wantedFamily = normalized(family);
  const candidates = faces.filter(face => normalized(face.family) === wantedFamily);
  if (candidates.length === 0) return null;
  const wantedStyle = normalized(style);
  return (
    candidates.find(face => normalized(face.style) === wantedStyle) ??
    candidates.find(face => normalized(face.style) === 'regular') ??
    candidates[0]
  );
}

function firstFallback(faces: readonly FontFaceMeta[]): FontFaceMeta | null {
  return faces.find(face => face.fallback === true) ?? null;
}

function requestedWeight(text: FontTextSnapshot): number {
  return typeof text.fontWeight === 'number' && Number.isFinite(text.fontWeight) && text.fontWeight > 0
    ? text.fontWeight
    : styleWeight(text.fontStyle ?? '');
}

function requestedItalic(text: FontTextSnapshot): boolean {
  return styleItalic(text.fontStyle ?? '');
}

function textNodes(root: FontTreeNode): FontTreeNode[] {
  const result: FontTreeNode[] = [];
  const visit = (node: FontTreeNode): void => {
    if (node.text && node.text.characters) result.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return result;
}

/**
 * 给每个文本节点分配渲染字面，并汇总未匹配字族。
 * 同一 family 的多个图层合并成一条 missingFonts，usedBy 是图层名（去重、顿号分隔）。
 */
export function planFonts(root: FontTreeNode, faces: readonly FontFaceMeta[]): FontPlan {
  const assignments: Record<string, FontAssignment> = {};
  const missing = new Map<string, { family: string; names: string[] }>();
  const fallback = firstFallback(faces);

  for (const node of textNodes(root)) {
    const text = node.text as FontTextSnapshot;
    const matched = matchFace(faces, text.fontFamily, text.fontStyle ?? '');
    const weight = requestedWeight(text);
    const italic = requestedItalic(text);

    if (matched) {
      assignments[node.id] = {
        family: matched.family,
        style: matched.style,
        weight,
        italic,
        embedded: true
      };
      continue;
    }

    const originalFamily = String(text.fontFamily || '').trim();
    const key = normalized(originalFamily);
    const entry = missing.get(key) ?? { family: originalFamily, names: [] };
    if (!entry.names.includes(node.name)) entry.names.push(node.name);
    missing.set(key, entry);

    assignments[node.id] = fallback
      ? {
          family: fallback.family,
          style: fallback.style,
          weight,
          italic,
          embedded: true,
          missingFamily: originalFamily
        }
      : {
          // 字体目录为空或没有兜底字体：用系统字体名渲染，导出仍要完成。
          family: originalFamily || 'sans-serif',
          style: text.fontStyle ?? '',
          weight,
          italic,
          embedded: false,
          missingFamily: originalFamily
        };
  }

  return {
    assignments,
    missingFonts: [...missing.values()].map(entry => ({ family: entry.family, usedBy: entry.names.join('、') }))
  };
}

/**
 * 按「这一屏实际用到的字符」分组：每个要内嵌的字面收集它要渲染的字符（去重）。
 * 未匹配的节点归到兜底字面；没有兜底字体时不产生分组（该节点用系统字体名渲染）。
 */
export function collectFontGroups(root: FontTreeNode, faces: readonly FontFaceMeta[]): FontGroup[] {
  const fallback = firstFallback(faces);
  const groups = new Map<string, { face: FontFaceMeta; characters: Set<string> }>();

  for (const node of textNodes(root)) {
    const text = node.text as FontTextSnapshot;
    const face = matchFace(faces, text.fontFamily, text.fontStyle ?? '') ?? fallback;
    if (!face) continue;
    const key = `${normalized(face.family)}\u0000${normalized(face.style)}`;
    const group = groups.get(key) ?? { face, characters: new Set<string>() };
    for (const character of text.characters) group.characters.add(character);
    groups.set(key, group);
  }

  return [...groups.values()].map(group => ({
    family: group.face.family,
    style: group.face.style,
    fallback: group.face.fallback === true,
    text: [...group.characters].join('')
  }));
}
