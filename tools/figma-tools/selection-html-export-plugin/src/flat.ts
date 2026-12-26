/**
 * 整块贴图判定（#65）。
 *
 * 主线程只负责从 Figma 节点抽出「事实」（填充类型、效果类型、混合模式、蒙版标记、
 * 有没有不透明背景、子树节点数），本模块是纯函数：给定事实树，决定哪些图层整块贴图、
 * 每个目标向上找到哪个边界、以及报告里的触发原因。生成器只消费快照上的 `isFlat`／
 * `flatReason`，不调 Figma API。
 *
 * 判定规则（与 README 的「整块贴图判定规则」一节逐条对应）：
 * - 触发：图层蒙版、布尔组合形状；噪点、纹理、玻璃效果；图案／视频填充、角度／菱形
 *   渐变、图片滤镜、图片与其它填充叠加、填充混合模式；渐进模糊；普通模糊与蒙版叠加。
 * - 图层自身的混合模式（无论首批是否支持，含 SCREEN／COLOR_DODGE／LINEAR_DODGE 与
 *   MULTIPLY 等）不是触发条件（#103）：生成器逐层写 mix-blend-mode 或记 compat 缺项。
 *   混合模式图层仍不能当整块贴图边界，免得其它触发把它连同外部 backdrop 一起烘掉。
 * - 普通图层模糊／背景模糊本身不触发：#62 已经用 filter／backdrop-filter 还原。
 * - 粒度：问题图层的最近祖先里，第一个「不旋转、混合模式普通、不是蒙版、且有不透明
 *   背景」的 Frame；找不到就用选区帧（根）。路径上有 `#dom` 祖先时，边界取该祖先的
 *   **下一层**（路径上最高的允许贴图祖先），不再退化成「只贴问题那一层」，原因里写明
 *   「#dom 祖先迫使以子树为单位贴图」。
 * - 覆盖：#flat 强制把该图层自己整块；#dom 取消该图层自己的触发。
 * - 实例：单棵子树节点数超过 400 时整块贴图（实例自身为目标，保住规模上限）。
 * - 多个问题落到同一祖先时合并成一次贴图，原因去重。
 */
import { isAbnormalBlendMode, isSupportedLayerBlend, isUnsupportedGradient, paintCategory } from './paint';

/** 单棵实例子树的节点数上限；超过就整块贴图，避免一屏生成上万个元素。 */
export const FLAT_INSTANCE_NODE_LIMIT = 400;

/** 图层名后缀：强制整块贴图。 */
export const FLAT_SUFFIX = '#flat';

/** 图层名后缀：强制拆成 DOM。 */
export const DOM_SUFFIX = '#dom';

const FORCED_FLAT = /#flat\s*$/;
const FORCED_DOM = /#dom\s*$/;

export type FlatPaintFacts = {
  /** Figma Paint.type：SOLID／IMAGE／VIDEO／PATTERN／GRADIENT_*。 */
  type: string;
  /** 填充自身的混合模式；普通填充不带或为 NORMAL。 */
  blendMode?: string;
  /** 图片填充的 filters（曝光、对比度等）是否非空。 */
  hasFilters?: boolean;
};

export type FlatEffectFacts = {
  /** Figma Effect.type：DROP_SHADOW／INNER_SHADOW／LAYER_BLUR／BACKGROUND_BLUR／NOISE／TEXTURE／GLASS。 */
  type: string;
  /** 模糊效果的类型：NORMAL／PROGRESSIVE。 */
  blurType?: string;
};

/** 主线程从 Figma 节点抽出的判定事实；只有纯数据，可跨线程。 */
export type FlatNodeFacts = {
  id: string;
  name: string;
  /** Figma 节点类型；FRAME 才能当整块边界，INSTANCE 参与规模保护。 */
  type: string;
  blendMode?: string;
  isMask?: boolean;
  /** 该蒙版已被生成器支持为 DOM 蒙版（如矢量 Alpha 蒙版），不触发整块贴图且受祖先保护。 */
  supportedMask?: boolean;
  /** 保护子树不被祖先的自动整块贴图吞掉（如支持蒙版／混合／模型层）；显式 #flat 仍优先。 */
  protectDom?: boolean;
  /** 图层是否可见；不可见图层既不需要保真，也不能当位图边界。 */
  visible?: boolean;
  /** Figma 的 rotation（度，逆时针为正）。 */
  rotation?: number;
  /** 这一层的可见填充能完全不透明地铺满自身，可以当位图底。 */
  opaque?: boolean;
  /** 这一层是否挂了 Pigma 3D 模型（#106）；自动整块不能把模型或含模型的祖先吞掉。 */
  hasModel?: boolean;
  /** 只列可见填充。 */
  paints?: FlatPaintFacts[];
  /** 只列可见效果。 */
  effects?: FlatEffectFacts[];
  children?: FlatNodeFacts[];
};

export type FlatTarget = {
  id: string;
  name: string;
  /** 合并后的触发原因，多个原因用「；」连接。 */
  reason: string;
};

export type FlatSkip = {
  id: string;
  name: string;
  /** 被 #dom 覆盖时说明原本会触发的条件。 */
  reason: string;
};

export type FlatPlan = {
  /** 按文档顺序排列的整块贴图目标；同一目标只出现一次。 */
  targets: FlatTarget[];
  /** 因为 #dom 覆盖而没有贴图的图层。 */
  skipped: FlatSkip[];
  /** 判定采用的阈值，便于面板与测试核验。 */
  nodeLimit: number;
};

export function isForcedFlat(name: string): boolean {
  return typeof name === 'string' && FORCED_FLAT.test(name);
}

export function isForcedDom(name: string): boolean {
  return typeof name === 'string' && FORCED_DOM.test(name);
}

function isBlurEffect(effect: FlatEffectFacts): boolean {
  return effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR';
}

/** 单个图层自己命中的整块贴图原因，按固定顺序去重。 */
export function flatReasonsOf(node: FlatNodeFacts): string[] {
  // 不可见图层不参与渲染，没有需要保真的观感，也不该产生多余位图。
  if (node.visible === false) return [];
  const reasons: string[] = [];
  const add = (reason: string): void => {
    if (reasons.indexOf(reason) === -1) reasons.push(reason);
  };

  if (node.isMask === true && node.supportedMask !== true) add('图层蒙版');
  if (node.type === 'BOOLEAN_OPERATION' && node.supportedMask !== true) add('布尔组合形状');

  const effects = node.effects ?? [];
  const blurs = effects.filter(isBlurEffect);
  // 渐进模糊 CSS 无法还原，单独就触发；普通模糊交给 #62 的 filter／backdrop-filter。
  if (blurs.some(effect => effect.blurType === 'PROGRESSIVE')) add('渐进模糊');
  for (const effect of effects) {
    if (effect.type === 'NOISE') add('噪点效果');
    else if (effect.type === 'TEXTURE') add('纹理效果');
    else if (effect.type === 'GLASS') add('玻璃效果');
  }
  if (blurs.length > 0) {
    if (node.isMask === true) add('模糊与蒙版叠加');
  }

  const paints = node.paints ?? [];
  for (const paint of paints) {
    if (paint.type === 'PATTERN') add('图案填充');
    else if (paint.type === 'VIDEO') add('视频填充');
    else if (isUnsupportedGradient(paintCategory(paint.type))) add('角度／菱形渐变');
    if (isAbnormalBlendMode(paint.blendMode)) add(`填充混合模式「${paint.blendMode}」`);
    if (paint.type === 'IMAGE' && paint.hasFilters === true) add('图片滤镜');
  }
  const images = paints.filter(paint => paint.type === 'IMAGE');
  if (images.length > 1) add('多张图片填充');
  else if (images.length === 1 && paints.length > 1) add('图片与其它填充叠加');

  return reasons;
}

/**
 * 能否作为「最小可完整渲染的祖先」：不透明、不旋转、混合模式普通、不是蒙版的 Frame。
 * 混合模式图层虽然不再触发贴图，但仍不能被选作边界（其它触发向上找）。
 */
function canBeBoundary(node: FlatNodeFacts): boolean {
  if (node.type !== 'FRAME') return false;
  if (node.visible === false) return false;
  if (node.opaque !== true) return false;
  if (Math.abs(node.rotation ?? 0) > 0.001) return false;
  if (isAbnormalBlendMode(node.blendMode)) return false;
  if (node.isMask === true) return false;
  return true;
}

function unique(values: string[]): string[] {
  const result: string[] = [];
  for (const value of values) {
    if (value && result.indexOf(value) === -1) result.push(value);
  }
  return result;
}

type FlatEntry = { node: FlatNodeFacts; reasons: string[]; index: number };

/**
 * 判定整棵树的整块贴图目标。
 *
 * 每个命中条件的问题图层都向上找边界；目标按文档顺序输出，祖先目标吸收后代目标，
 * 避免同一棵子树被贴两次。`#flat` 直接以图层自身为目标，`#dom` 取消该层自己的触发，
 * 并且不让祖先吞掉它。
 */
export function planFlatten(root: FlatNodeFacts): FlatPlan {
  const parents = new Map<string, FlatNodeFacts | null>();
  const depths = new Map<string, number>();
  const orderIndex = new Map<string, number>();
  const order: FlatNodeFacts[] = [];
  const counts = new Map<string, number>();
  const effectiveVisible = new Map<string, boolean>();
  const protectedAncestors = new Set<string>();
  const containsModel = new Set<string>();

  const collect = (
    node: FlatNodeFacts,
    depth: number,
    parent: FlatNodeFacts | null,
    inheritedVisible: boolean
  ): { total: number; hasModel: boolean; hasProtected: boolean } => {
    const visible = inheritedVisible && node.visible !== false;
    parents.set(node.id, parent);
    depths.set(node.id, depth);
    orderIndex.set(node.id, order.length);
    order.push(node);
    effectiveVisible.set(node.id, visible);
    let total = 1;
    let hasModel = node.hasModel === true;
    let hasProtected =
      hasModel ||
      isForcedDom(node.name) ||
      isSupportedLayerBlend(node.blendMode) ||
      (visible && (node.supportedMask === true || node.protectDom === true));
    for (const child of node.children ?? []) {
      const sub = collect(child, depth + 1, node, visible);
      total += sub.total;
      if (sub.hasModel) hasModel = true;
      if (sub.hasProtected) hasProtected = true;
    }
    counts.set(node.id, total);
    if (hasModel) containsModel.add(node.id);
    if (hasProtected) protectedAncestors.add(node.id);
    return { total, hasModel, hasProtected };
  };
  collect(root, 0, null, true);

  const skipped: FlatSkip[] = [];
  const skip = (node: FlatNodeFacts, reason: string): void => {
    if (skipped.some(entry => entry.id === node.id)) return;
    skipped.push({ id: node.id, name: node.name, reason });
  };

  /**
   * 第一遍：设计者覆盖与实例规模保护。
   * 这两类目标无论后代有什么触发条件都整体成位图，因此后代向上找边界时要停在它们身上，
   * 不能再跑到更上面的祖先（否则实例会被外层 Frame 吞掉）。
   */
  const hardTargets = new Map<string, { node: FlatNodeFacts; reasons: string[] }>();
  for (const node of order) {
    const forcedFlat = isForcedFlat(node.name);
    const forcedDom = isForcedDom(node.name);
    const visible = effectiveVisible.get(node.id) !== false;
    const own = visible ? flatReasonsOf(node) : [];
    const nodeCount = counts.get(node.id) ?? 1;
    const oversized = visible && node.type === 'INSTANCE' && nodeCount > FLAT_INSTANCE_NODE_LIMIT;
    const sizeReason = oversized
      ? `实例子树 ${nodeCount} 个节点超过 ${FLAT_INSTANCE_NODE_LIMIT} 阈值`
      : '';

    if (forcedFlat) {
      if (forcedDom) {
        // 两个后缀同时存在时无法判断设计者意图：按「强制拆 DOM」这一侧处理，并记录。
        skip(node, '图层名同时带 #flat 与 #dom，按强制拆 DOM 处理');
        continue;
      }
      hardTargets.set(node.id, { node, reasons: unique(['图层名后缀 #flat 强制整块', ...own, sizeReason]) });
      continue;
    }

    if (forcedDom) {
      if (own.length > 0 || oversized) {
        skip(node, `图层名后缀 #dom 强制拆 DOM，已忽略：${unique([...own, sizeReason]).join('；')}`);
      }
      continue;
    }

    // 规模保护优先：实例自身整块，避免把更大的祖先拖进位图；但含受保护动态层／#dom 的实例不能被自动吞掉。
    if (oversized && !protectedAncestors.has(node.id)) {
      hardTargets.set(node.id, { node, reasons: unique([sizeReason, ...own]) });
    }
  }

  const entries: FlatEntry[] = [...hardTargets.values()].map(({ node, reasons }) => ({
    node,
    reasons,
    index: depths.get(node.id) ?? 0
  }));

  /** 第二遍：普通触发条件向上找最小可完整渲染的祖先；非蒙版布尔形状只贴自身，不拖垮父容器。 */
  for (const node of order) {
    if (hardTargets.has(node.id)) continue;
    if (isForcedDom(node.name)) continue;
    if (effectiveVisible.get(node.id) === false) continue;
    // 受保护节点自身及包含受保护后代的容器不因普通触发自动贴图（显式 #flat 已在第一遍处理）。
    if (protectedAncestors.has(node.id)) continue;
    const own = flatReasonsOf(node);
    if (own.length === 0) continue;

    // 独立非蒙版 BOOLEAN_OPERATION（如宝箱内的小勾选／徽标）自包含且不裁切兄弟，
    // 仅贴自身（2× 透明 PNG），不再向上爬祖先吞掉整棵宝箱／卡片子树；
    // 若外层祖先因其他原因已整块贴图，后续合并阶段仍会自动吸收本节点原因。
    const selfContainedBoolean =
      node.type === 'BOOLEAN_OPERATION' &&
      node.isMask !== true &&
      own.length === 1 &&
      own[0] === '布尔组合形状';
    if (selfContainedBoolean) {
      entries.push({ node, reasons: unique(own), index: depths.get(node.id) ?? 0 });
      continue;
    }

    let boundary = root;
    // below 始终是「当前 cursor 的下一层」：遇到 #dom 或受动态保护（含 3D 模型／混合／蒙版）的祖先时，
    // 它就是路径上最高的允许贴图祖先。
    let below: FlatNodeFacts = node;
    let domAncestor: FlatNodeFacts | null = null;
    let protectedAncestor: FlatNodeFacts | null = null;
    let cursor = parents.get(node.id) ?? null;
    while (cursor) {
      if (hardTargets.has(cursor.id)) {
        // 祖先已经是整块目标，问题层被它覆盖，不再单独贴。
        boundary = cursor;
        break;
      }
      if (isForcedDom(cursor.name)) {
        // 设计者要求这个祖先保持 DOM：边界取它的下一层，以子树为单位贴图，
        // 不再退化成「只贴出问题那一层」——#65 要求粒度是最小可完整渲染的祖先。
        boundary = below;
        domAncestor = cursor;
        break;
      }
      if (containsModel.has(cursor.id) || protectedAncestors.has(cursor.id)) {
        // 祖先包含受保护的动态结构（3D 模型／支持的混合模式／蒙版等），不能把整棵子树吞进位图，停在下一层。
        boundary = below;
        protectedAncestor = cursor;
        break;
      }
      if (canBeBoundary(cursor)) {
        boundary = cursor;
        break;
      }
      below = cursor;
      cursor = parents.get(cursor.id) ?? null;
    }
    const reasons = unique(own);
    if (domAncestor) {
      reasons.push(`#dom 祖先迫使以子树为单位贴图（${domAncestor.name} 保持 DOM）`);
    } else if (protectedAncestor) {
      reasons.push(`受动态图层保护以子树为单位贴图（${protectedAncestor.name} 保持 DOM）`);
    }
    entries.push({ node: boundary, reasons, index: depths.get(boundary.id) ?? 0 });
  }

  // 先处理更浅的目标：祖先目标吸收后代目标的原因。
  const sorted = [...entries].sort((left, right) => {
    const depthGap = left.index - right.index;
    if (depthGap !== 0) return depthGap;
    return (orderIndex.get(left.node.id) ?? 0) - (orderIndex.get(right.node.id) ?? 0);
  });

  const merged = new Map<string, { node: FlatNodeFacts; reasons: string[] }>();
  for (const entry of sorted) {
    // 同一个目标（例如同一面板里的两个混合图层）合并原因，不重复贴。
    const direct = merged.get(entry.node.id);
    if (direct) {
      direct.reasons.push(...entry.reasons);
      continue;
    }
    let ancestor: { node: FlatNodeFacts; reasons: string[] } | null = null;
    let cursor = parents.get(entry.node.id) ?? null;
    while (cursor) {
      const hit = merged.get(cursor.id);
      if (hit) {
        ancestor = hit;
        break;
      }
      cursor = parents.get(cursor.id) ?? null;
    }
    if (ancestor) {
      ancestor.reasons.push(...entry.reasons);
      continue;
    }
    merged.set(entry.node.id, { node: entry.node, reasons: [...entry.reasons] });
  }

  const targets = [...merged.values()]
    .sort((left, right) => (orderIndex.get(left.node.id) ?? 0) - (orderIndex.get(right.node.id) ?? 0))
    .map(entry => ({ id: entry.node.id, name: entry.node.name, reason: unique(entry.reasons).join('；') }));

  return { targets, skipped, nodeLimit: FLAT_INSTANCE_NODE_LIMIT };
}
