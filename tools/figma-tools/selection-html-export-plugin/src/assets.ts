import { borderRadiusCss, num } from './css';
import type { NodeSnapshot, SnapshotTransform } from './generator';

/**
 * 内嵌图片素材（#63）。
 *
 * 生成器是纯函数：素材由调用方以「hash → base64 + 像素尺寸」注入，本模块只做
 * 去重、变量声明、data URI 拼装与图片填充的 CSS 换算，不碰 Figma API、不读文件。
 * 图片字节的获取在主线程（`figma.getImageByHash(hash).getBytesAsync()`），
 * 超过 Figma 像素上限的降采样在 UI 线程（需要 canvas）。
 */

/** Figma 的图片像素上限；超过它的素材必须先降采样。 */
export const MAX_IMAGE_DIMENSION = 4096;

/** 允许内嵌的图片 MIME；其余一律按 PNG 声明。 */
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** 一张已经取到字节（并可能降采样过）的图片素材。 */
export type AssetInput = {
  /** Figma 图片 hash；同一个 hash 在导出稿里只内嵌一次。 */
  hash: string;
  /** data URI 的 MIME，由原始字节嗅探得到。 */
  mime: string;
  /** 原始字节的 base64（不含 `data:` 前缀）。 */
  base64: string;
  /** 内嵌后的像素宽高；降采样后小于 sourceWidth／sourceHeight。 */
  width: number;
  height: number;
  /** 降采样前的像素宽高；未降采样时与 width／height 相同。 */
  sourceWidth: number;
  sourceHeight: number;
};

/**
 * 缺项的种类（#66）：素材本身取不到字节，还是导出某个节点（整块贴图）失败。
 * 两者都会让这次导出变成「有缺项导出」，但报告要能分开点名。
 */
export type MissingAssetKind = 'asset' | 'node';

/** 主线程取字节或导出节点失败的一张素材：记为缺项，不中断整次导出。 */
export type MissingAsset = {
  hash: string;
  name: string;
  reason: string;
  /** 缺省按素材缺项处理，兼容只带 hash／name／reason 的旧消息。 */
  kind?: MissingAssetKind;
};

/** 快照里第一次引用某张图片的图层（决定变量顺序与报告里的名字）。 */
export type ImageUsage = { hash: string; name: string };

type AssetEntry = {
  /** CSS 自定义属性名，形如 `--asset-01`。 */
  variable: string;
  mime: string;
  /** 内嵌后的像素宽高（降采样后）。 */
  width: number;
  height: number;
  /** 降采样前的像素宽高（TILE 的平铺尺寸按它算，才不受降采样影响）。 */
  sourceWidth: number;
  sourceHeight: number;
};

/** 报告里的一条缺项：只有名字与原因，种类由所属清单位置表达。 */
export type MissingEntry = { name: string; reason: string };

/** 导出稿元数据里的素材索引项：让 AI 按语义图层名直接查 `--asset-XX` 变量。 */
export type AssetIndexEntry = {
  variable: string;
  name: string;
  width: number;
  height: number;
};

/**
 * 单个 CSS 声明值的字节上限。Chromium 在 2MB 与 3MB 之间丢弃整个声明
 * （实测 2,000,000 字符仍生效、3,000,000 字符被静默丢弃），留足余量。
 */
export const MAX_CSS_DECLARATION_CHARS = 1_500_000;

/** 超出 CSS 声明上限的素材：改由运行时用 Blob URL 注入，避免整张图被浏览器丢掉。 */
export type PayloadAsset = { variable: string; mime: string; base64: string };

/** 一次导出里真正内嵌的素材表。 */
export type AssetTable = {
  /** 图片 hash → 素材条目；只有内嵌成功的图片才在这里。 */
  entries: Map<string, AssetEntry>;
  /** 样式表顶部的变量声明，已带缩进与分号。 */
  declarations: string[];
  /** 太大、不能写进 CSS 声明的素材；由导出稿里的运行时拼成 Blob URL 再注入变量。 */
  payload: PayloadAsset[];
  /** 真正内嵌的图片张数（去重后）。 */
  count: number;
  /** 按变量顺序排列的素材索引（variable → 语义图层名与像素尺寸）。 */
  index: AssetIndexEntry[];
  downscaled: { name: string; from: string; to: string }[];
  /** 取字节失败的图片素材（按构建顺序，一次分类，不再回头重过滤）。 */
  missingAssets: MissingEntry[];
  /** 位图导出失败的节点（整块贴图）；与图片缺项分开放，报告能分开点名。 */
  nodeExportFailures: MissingEntry[];
};

function positive(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 超过像素上限时的降采样目标尺寸：按比例缩到最长边等于上限，宽高都不小于 1px。
 * 不超上限（或尺寸未知）时返回 null，调用方据此决定是否需要重新编码。
 */
export function planDownscale(
  width: number,
  height: number,
  limit: number = MAX_IMAGE_DIMENSION
): { width: number; height: number } | null {
  const sourceWidth = positive(width);
  const sourceHeight = positive(height);
  const max = positive(limit) || MAX_IMAGE_DIMENSION;
  if (sourceWidth === 0 || sourceHeight === 0) return null;
  if (sourceWidth <= max && sourceHeight <= max) return null;
  const scale = max / Math.max(sourceWidth, sourceHeight);
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale))
  };
}

/** 从原始字节嗅探图片格式，决定 data URI 的 MIME；识别不了时按 PNG 处理。 */
export function mimeTypeOf(bytes: Uint8Array): string {
  const at = (index: number): number => (bytes && index < bytes.length ? bytes[index] : 0);
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png';
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif';
  if (
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) {
    return 'image/webp';
  }
  return 'image/png';
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 纯 JS 的 base64 编码：UI 线程与 Node 测试用同一份实现，不依赖 Buffer 或 btoa。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const length = bytes ? bytes.length : 0;
  const chunks: string[] = [];
  for (let index = 0; index < length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < length ? bytes[index + 1] : 0;
    const third = index + 2 < length ? bytes[index + 2] : 0;
    let group = BASE64_ALPHABET[first >> 2];
    group += BASE64_ALPHABET[((first & 0x03) << 4) | (second >> 4)];
    group += index + 1 < length ? BASE64_ALPHABET[((second & 0x0f) << 2) | (third >> 6)] : '=';
    group += index + 2 < length ? BASE64_ALPHABET[third & 0x3f] : '=';
    chunks.push(group);
  }
  return chunks.join('');
}

/**
 * 按渲染顺序（先父后子）收集这一屏引用到的图片 hash，同一张图只留第一次出现的位置。
 * 变量编号与报告里的图层名都按这个顺序定，保证同样的快照导出的 HTML 稳定可复现。
 */
export function collectImageUsages(root: NodeSnapshot): ImageUsage[] {
  const usages: ImageUsage[] = [];
  const seen = new Set<string>();
  const walk = (node: NodeSnapshot | null | undefined): void => {
    if (!node) return;
    const hash = node.imageHash;
    if (hash && !seen.has(hash)) {
      seen.add(hash);
      usages.push({ hash, name: node.name });
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return usages;
}

function assetVariable(index: number): string {
  return `--asset-${String(index).padStart(2, '0')}`;
}

/**
 * 建立素材表：按 hash 去重、分配 `--asset-NN`、生成样式表顶部的 data URI 声明，
 * 同时产出 `downscaled` 与缺项报告。素材缺失的那一项只记缺项，其余照常内嵌。
 */
export function buildAssetTable(
  root: NodeSnapshot,
  assets: AssetInput[] = [],
  missingAssets: MissingAsset[] = []
): AssetTable {
  const byHash = new Map<string, AssetInput>();
  for (const asset of assets ?? []) {
    if (asset && asset.hash && !byHash.has(asset.hash)) byHash.set(asset.hash, asset);
  }
  const missingReason = new Map<string, string>();
  const missingKind = new Map<string, MissingAssetKind>();
  for (const item of missingAssets ?? []) {
    if (item && item.hash && !missingReason.has(item.hash)) {
      missingReason.set(item.hash, item.reason || '未取到素材字节');
      missingKind.set(item.hash, item.kind === 'node' ? 'node' : 'asset');
    }
  }

  const table: AssetTable = {
    entries: new Map(),
    declarations: [],
    payload: [],
    count: 0,
    index: [],
    downscaled: [],
    missingAssets: [],
    nodeExportFailures: []
  };

  for (const usage of collectImageUsages(root)) {
    if (table.entries.has(usage.hash)) continue;
    const asset = byHash.get(usage.hash);
    if (!asset || !asset.base64) {
      const entry = {
        name: usage.name,
        reason: missingReason.get(usage.hash) ?? '未取到素材字节'
      };
      // 一次分类：素材缺项与节点导出缺项各进各的清单，生成器不再重过滤。
      if (missingKind.get(usage.hash) === 'node') table.nodeExportFailures.push(entry);
      else table.missingAssets.push(entry);
      continue;
    }
    const mime = IMAGE_MIMES.has(asset.mime) ? asset.mime : 'image/png';
    const width = positive(asset.width);
    const height = positive(asset.height);
    const entry: AssetEntry = {
      variable: assetVariable(table.count + 1),
      mime,
      width,
      height,
      sourceWidth: positive(asset.sourceWidth) || width,
      sourceHeight: positive(asset.sourceHeight) || height
    };
    table.entries.set(usage.hash, entry);
    const declaration = `    ${entry.variable}: url("data:${mime};base64,${asset.base64}");`;
    // 超过单个 CSS 声明上限的素材写进样式表会被浏览器静默丢弃，整张图变透明；
    // 这类素材改存 JSON，由导出稿里的运行时拼成 Blob URL 再注入变量。
    if (declaration.length > MAX_CSS_DECLARATION_CHARS) {
      table.payload.push({ variable: entry.variable, mime, base64: asset.base64 });
    } else {
      table.declarations.push(declaration);
    }
    table.count += 1;
    table.index.push({
      variable: entry.variable,
      name: usage.name,
      width: entry.width,
      height: entry.height
    });
    if (
      entry.width > 0 && entry.height > 0 &&
      (entry.width !== entry.sourceWidth || entry.height !== entry.sourceHeight)
    ) {
      table.downscaled.push({
        name: usage.name,
        from: `${entry.sourceWidth}×${entry.sourceHeight}`,
        to: `${entry.width}×${entry.height}`
      });
    }
  }

  return table;
}

/** 图片旋转角规范到 0／90／180／270；其他角度按最近的一档取整。 */
function normalizedRotation(rotation: unknown): number {
  const value = typeof rotation === 'number' && Number.isFinite(rotation) ? rotation : 0;
  const quarter = Math.round(value / 90) % 4;
  return ((quarter % 4) + 4) % 4 * 90;
}

/** 旋转后的图片宽高：90／270 度时宽高互换。 */
function rotatedSize(
  width: number,
  height: number,
  rotation: number
): { width: number; height: number } | null {
  if (width <= 0 || height <= 0) return null;
  return rotation % 180 === 0 ? { width, height } : { width: height, height: width };
}

/** 把有值的声明串成行内样式；圆角等可选声明为 null 时自动跳过。 */
function styleOf(parts: (string | null | undefined)[]): string {
  return parts.filter((part): part is string => Boolean(part)).join(';');
}

/** 图片填充层：单层直接写背景；需要旋转或矩阵时再多一层被裁切的内层元素。 */
function fillMarkup(wrapperStyle: string, inner: string | null, indent: string): string {
  const opening = `${indent}<div class="fill-image" aria-hidden="true" style="${wrapperStyle}">`;
  if (!inner) return `${opening}</div>`;
  return [opening, inner, `${indent}</div>`].join('\n');
}

function innerMarkup(style: string, indent: string): string {
  return `${indent}  <div class="fill-image-source" aria-hidden="true" style="${style}"></div>`;
}

/**
 * 图片填充的 CSS 换算（#63）：
 * - FILL／FIT 用 `cover`／`contain` 居中，旋转（90 的倍数）时加一层旋转内层；
 * - CROP 按 `imageTransform`（图层归一化坐标 → 图片归一化坐标）反算背景尺寸与偏移，
 *   遇到旋转／镜像／剪切时改用内层矩阵，保证与设计稿同样只裁不拉伸；
 * - TILE 按原始像素 × `scalingFactor` 平铺。
 *
 * 素材缺失（hash 没有对应字节）时返回 null，图层保持原样，不产生空声明。
 */
export function imageFillMarkup(node: NodeSnapshot, table: AssetTable, indent = ''): string | null {
  const hash = node.imageHash;
  if (!hash) return null;
  const entry = table.entries.get(hash);
  if (!entry) return null;

  const width = positive(node.w);
  const height = positive(node.h);
  if (width === 0 || height === 0) return null;

  const mode = String(node.imageScaleMode || 'FILL').toUpperCase();
  const rotation = normalizedRotation(node.imageRotation);
  const radius = borderRadiusCss(node);
  const background = `background-image:var(${entry.variable})`;
  const clipped = styleOf([radius, 'overflow:hidden']);

  // FILL／FIT：等比铺满或适应，居中不拉伸；有旋转时用内层元素绕中心旋转。
  if (mode === 'FILL' || mode === 'FIT') {
    const fit = mode === 'FIT' ? 'contain' : 'cover';
    if (rotation === 0) {
      return fillMarkup(
        styleOf([radius, background, `background-size:${fit}`, 'background-position:center', 'background-repeat:no-repeat']),
        null,
        indent
      );
    }
    const size = rotatedSize(entry.width, entry.height, rotation);
    if (!size) {
      return fillMarkup(
        styleOf([radius, background, `background-size:${fit}`, 'background-position:center', 'background-repeat:no-repeat']),
        null,
        indent
      );
    }
    const scale = mode === 'FIT'
      ? Math.min(width / size.width, height / size.height)
      : Math.max(width / size.width, height / size.height);
    // 内层元素保持图片自身的宽高比（等比缩放不拉伸），旋转交给 transform。
    const contentWidth = entry.width * scale;
    const contentHeight = entry.height * scale;
    const left = (width - contentWidth) / 2;
    const top = (height - contentHeight) / 2;
    return fillMarkup(
      clipped,
      innerMarkup(
        styleOf([
          'position:absolute',
          `left:${num(left)}px`,
          `top:${num(top)}px`,
          `width:${num(contentWidth)}px`,
          `height:${num(contentHeight)}px`,
          `transform:rotate(${num(-rotation)}deg)`,
          'transform-origin:50% 50%',
          background,
          'background-size:100% 100%',
          'background-repeat:no-repeat'
        ]),
        indent
      ),
      indent
    );
  }

  // CROP：imageTransform 把图层归一化坐标映射到图片归一化坐标，反算后背景尺寸与偏移。
  if (mode === 'CROP') {
    const transform = node.imageTransform;
    if (transform) {
      const [[a, b, tx], [d, e, ty]] = transform;
      const scaleOnly =
        a > 1e-6 && e > 1e-6 && Math.abs(b) <= 1e-6 && Math.abs(d) <= 1e-6;
      if (scaleOnly) {
        // 只有九宫格切片要在图层被拉伸时让图片跟着缩放：切片就是「把整张图裁出一个窗口」，
        // 窗口变大时图也要同比放大，否则拉伸带会露出旧尺寸的图（#68 反馈）。
        // 普通图片填充保持 px，拉伸时只改裁剪窗口、不拉伸图片本身。
        if (node.nineSlice) {
          const pct = (value: number): string => `${Math.round(value * 100) / 100}%`;
          const horizontal = Math.abs(a - 1) > 1e-6;
          const vertical = Math.abs(e - 1) > 1e-6;
          return fillMarkup(
            styleOf([
              radius,
              background,
              `background-size:${horizontal ? pct(100 / a) : `${num(width)}px`} ${vertical ? pct(100 / e) : `${num(height)}px`}`,
              `background-position:${
                horizontal ? pct((-100 * tx) / (a - 1)) : `${num(-tx * width)}px`
              } ${vertical ? pct((-100 * ty) / (e - 1)) : `${num(-ty * height)}px`}`,
              'background-repeat:no-repeat'
            ]),
            null,
            indent
          );
        }
        const displayWidth = width / a;
        const displayHeight = height / e;
        return fillMarkup(
          styleOf([
            radius,
            background,
            `background-size:${num(displayWidth)}px ${num(displayHeight)}px`,
            `background-position:${num(-tx * displayWidth)}px ${num(-ty * displayHeight)}px`,
            'background-repeat:no-repeat'
          ]),
          null,
          indent
        );
      }
      const determinant = a * e - b * d;
      if (Number.isFinite(determinant) && Math.abs(determinant) >= 1e-9) {
        // 图片归一化坐标 → 图层归一化坐标的逆矩阵，再换算到像素空间。
        const inv00 = e / determinant;
        const inv01 = -b / determinant;
        const inv10 = -d / determinant;
        const inv11 = a / determinant;
        const offsetX = -(inv00 * tx + inv01 * ty);
        const offsetY = -(inv10 * tx + inv11 * ty);
        const elementWidth = entry.width > 0 ? entry.width : width;
        const elementHeight = entry.height > 0 ? entry.height : height;
        const m00 = (width * inv00) / elementWidth;
        const m01 = (width * inv01) / elementHeight;
        const m02 = width * offsetX;
        const m10 = (height * inv10) / elementWidth;
        const m11 = (height * inv11) / elementHeight;
        const m12 = height * offsetY;
        return fillMarkup(
          clipped,
          innerMarkup(
            styleOf([
              'position:absolute',
              'left:0px',
              'top:0px',
              `width:${num(elementWidth)}px`,
              `height:${num(elementHeight)}px`,
              'transform-origin:0 0',
              `transform:matrix(${num(m00)}, ${num(m10)}, ${num(m01)}, ${num(m11)}, ${num(m02)}, ${num(m12)})`,
              background,
              'background-size:100% 100%',
              'background-repeat:no-repeat'
            ]),
            indent
          ),
          indent
        );
      }
    }
    // 没有可用的 imageTransform 时退回「铺满」，至少不丢图、不拉伸。
    return fillMarkup(
      styleOf([radius, background, 'background-size:cover', 'background-position:center', 'background-repeat:no-repeat']),
      null,
      indent
    );
  }

  // TILE：按原始像素 × scalingFactor 平铺；旋转时把平铺层放大到旋转后仍覆盖画布。
  const factor = positive(node.imageScalingFactor) || 1;
  const tileWidth = entry.sourceWidth > 0 ? entry.sourceWidth * factor : 0;
  const tileHeight = entry.sourceHeight > 0 ? entry.sourceHeight * factor : 0;
  const tileSize = tileWidth > 0 && tileHeight > 0
    ? `background-size:${num(tileWidth)}px ${num(tileHeight)}px`
    : '';
  if (rotation === 0) {
    return fillMarkup(
      styleOf([
        radius,
        background,
        tileSize,
        'background-position:0 0',
        'background-repeat:repeat'
      ]),
      null,
      indent
    );
  }
  const swapped = rotation % 180 !== 0;
  const layerWidth = swapped ? height : width;
  const layerHeight = swapped ? width : height;
  return fillMarkup(
    clipped,
    innerMarkup(
      styleOf([
        'position:absolute',
        `left:${num((width - layerWidth) / 2)}px`,
        `top:${num((height - layerHeight) / 2)}px`,
        `width:${num(layerWidth)}px`,
        `height:${num(layerHeight)}px`,
        `transform:rotate(${num(-rotation)}deg)`,
        'transform-origin:50% 50%',
        background,
        tileSize,
        'background-position:0 0',
        'background-repeat:repeat'
      ]),
      indent
    ),
    indent
  );
}
