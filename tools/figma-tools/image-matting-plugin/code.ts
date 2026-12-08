import type { IconBox, IconTileShape, UnmultMode } from '../packages/image-matting/src/index';
import {
  ICON_TILE_DEFAULT_CORNER_RATIO,
  ICON_TILE_MAX_SIZE,
  ICON_TILE_MIN_SIZE,
  clampIconCornerRatio,
  planSplitLayout
} from '../packages/image-matting/src/index';

/**
 * 图片抠图：批量特效抠图（#48／#49／#51）、本机智能抠图（#50）、白底抠图（#54）
 * 、图标拆分（#55／#56）与手动裁切（#74）。
 * 面板在 #53 改为 360 × 624、顶部「抠图／图标拆分」两个 Tab：抠图 Tab 承载全部既有能力，
 * 图标拆分 Tab 从 #55 起抠底并拆图，从 #56 起支持批量、抠图方式与统一尺寸副本；
 * #74 增加「裁切」Tab，用完整图片与四条整数像素边距产出保留区，可独立使用，
 * 也给自动裁边漏裁兜底。
 *
 * 大图裁切（#81）：把「裁切」从面板页签升级成同一窗口里的大图工作台。快捷条在有且只有
 * 一张有效图片时发 `crop-open`；主线程像点选去镂空那样锁定这张图、读源图字节、记住进入前
 * 的视图／尺寸／位置，把同一个窗口临时放大到 720 × 720 并回 `crop-ready`（带会话 token、
 * 源图与 `draftKey`）。`crop-close` 只恢复视图，不写图层；`crop-generate` 用会话固定的节点
 * 走现有裁切批次与写回（命名、位置、像素尺寸、私有标记、切页保护与失败隔离都不变），
 * 生成后不关会话，可继续微调再生成。切页、源图被删除或填充变化时作废会话。
 * `draftKey` = 页版本 + 页 id + 图层 id + 图片哈希，UI 只在键相同时恢复保留区与视野，
 * 所以换图、切页（即使切回）或源图被替换都不会把旧框套到新图。
 * 点选去镂空的 `editor-*` 协议与窗口能力保持不变，两套会话互斥。
 *
 * 快捷条（#78）：同一个窗口默认收起为 360 × 56 的图标横条（白底抠图／图标拆分／裁切
 * 与最右开合箭头），点箭头展开到既有 360 × 624 完整面板，再点收回。开合只改窗口几何：
 * 先读 `figma.ui.getPosition()`，resize 后尽量 reposition 回同一左上角；宿主读不到位置
 * 或 reposition 抛错时只记日志，不阻断开合，也不重置 UI 里的 Tab、参数或运行状态。
 * 快捷执行与展开面板共用同一 `start` 路径、参数与批次；快捷条只把「最近触发／处理中／
 * 完成／失败」显示在工具条内，失败详情要设计者自己点开面板才看到。
 *
 * 白底抠图（#54）只处理「恰好一个可见图片填充」的图层，算法在 `packages/image-matting`
 * 的 `cutoutWhiteBackground`：从边框泛洪判背景、距离场生成软边并反解颜色，被围住的
 * 内部白色保留。它复用同一套批次、逐项失败、切页保护与结果列写回，只是模式与命名不同；
 * 不读写特效抠图的去边／重建 Alpha 选项。
 *
 * 图标拆分（#55／#56）复用同一套选图、批次、逐项失败与切页保护，但一个合图项会回传多个
 * 图标：UI 按抠图方式（自动／白底抠图／智能模型）抠掉底色，再在 `packages/image-matting`
 * 里做连通域与白缝拆分，然后逐个编码 PNG 回传；勾选高级选项时再按旧版裁切规则生成
 * 统一尺寸副本。主线程用 `planSplitLayout` 为每张合图各自规划一个结果块（紧贴该合图右侧），
 * 按「图层 ÷ 源图」的缩放换算散图偏移与尺寸，同批块重叠时整体下移；散图名称 `原合图名 001`
 * 行优先补三位，副本名称 `原合图名 001 · 128`，副本块排在散图块右侧并保持行列关系。
 * 原合图与已有结果不动。
 *
 * 主线程只做字节搬运、结果布局与图层写入：操作开始时快照当前页直接选中的图片填充图层
 * 及页坐标，逐项读取图层引用的完整源图，把字节与参数交给 UI；UI 解码、运行纯算法或
 * 调用本机助手并编码 PNG 后送回，主线程在当前页新建独立图片图层。结果不进入原图层容器，
 * 原图与已有结果都不修改。
 *
 * 批量（#51）：
 * - 开始操作时固定整批的节点与图片哈希；同页改选不改变本批。
 * - 每项处理完才交给 UI 下一项，单项失败或跳过只记录该项，其余继续。
 * - 抠图模式用整批页坐标包围盒算结果列；图标拆分模式每张合图各自成块，块间不重叠。
 * - 成功项按结果高度 + 间距占用固定槽位。若该列已有本插件结果，整列下移到旧结果下方，
 *   让重试结果追加而不覆盖旧结果（图标拆分保持「合图右侧」锚点，重跑只追加图层）。
 * - 本插件结果只认私有标记 `myfigma.matting=result`，且左边缘与结果列 x 对齐（0.5px 容差）；
 *   不按图层名判断，设计者自建的同名图层不影响布局。图标散图用私有标记
 *   `myfigma.matting=icon`，统一尺寸副本用 `myfigma.matting=icon-tile`，都不参与抠图结果列。
 * - 切页（currentpagechange 或页码变化）立即停止本批：不再派发后续项，也不回贴晚到结果，
 *   即使之后返回起始页；已贴好的结果保留。
 *
 * 结果贴回后不改动 `figma.currentPage.selection`：单张与批量都只把视口滚到首个结果。
 * 主线程还负责保存/忘记本机助手的配对令牌（`figma.clientStorage`），令牌不写入
 * 文档、不上传；HTTP 请求由 UI 发出，助手是否可用不影响特效抠图与白底抠图。
 */

const RESULT_GAP = 40;
/** 结果左边缘与批次结果列的允许偏差；用于把重试结果追加到同一列下方。 */
const COLUMN_ALIGN_TOLERANCE = 0.5;
const RESULT_SUFFIX = '特效抠图';
const SMART_SUFFIX = '智能抠图';
const WHITE_BG_SUFFIX = '白底抠图';
const CROP_SUFFIX = '裁切';
/** 结果自身的私有标记键值；重试时只扫描带该标记的图层，不依赖图层名称。 */
const RESULT_MARKER_KEY = 'myfigma.matting';
const RESULT_MARKER_VALUE = 'result';
/** 图标拆分结果（图标散图）的私有标记值，与抠图结果区分。 */
const ICON_MARKER_VALUE = 'icon';
/** 统一尺寸副本的私有标记值，与散图区分。 */
const ICON_TILE_MARKER_VALUE = 'icon-tile';
const PAIRING_KEY = 'imageMatting.pairing.v1';
/** 当前抠图方式的偏好键（#79）：只存合法方式，与配对令牌分开。 */
const MATTING_MODE_KEY = 'imageMatting.mattingMode.v1';

/** 常态面板尺寸：既有约束，浏览器回归与 README 都断言 360 × 624。 */
const PANEL_WIDTH = 360;
const PANEL_HEIGHT = 624;
/** 抠图快捷条（#78）：默认收起尺寸；同一窗口展开时回到完整面板。 */
const QUICK_WIDTH = 360;
const QUICK_HEIGHT = 56;
/** 大图编辑时临时放大的同一窗口尺寸；退出、取消、切页都恢复常态面板。 */
const EDITOR_WIDTH = 720;
const EDITOR_HEIGHT = 720;
/** 收起状态只有 56px 高，方式菜单放不下时临时加高；上限只防异常请求。 */
const MODE_MENU_MAX_HEIGHT = 360;
/** 一次编辑最多接受的点的数量（防护性上限，不是交互限制）。 */
const EDITOR_MAX_HOLES = 512;

/** 大图编辑会话已失效时的统一文案：生成请求与晚到回执共用同一句。 */
const EDITOR_EXPIRED_MESSAGE = '这次大图编辑已经失效，请重新打开后再生成；原图未修改。';

/** 切页时大图编辑的统一文案：关闭会话、拒绝生成与回执都复用它。 */
const EDITOR_PAGE_CHANGED_MESSAGE = '已切换页面，本次编辑未生成图层；原图未修改。';

/** 取消大图编辑的回执文案：取消是中性结果，不是成功。 */
const EDITOR_CANCELLED_MESSAGE = '已取消大图编辑，未生成图层；原图未修改。';

/** 一次运行的处理方式：特效抠图的底色（含自动判底）、智能／白底／点选去镂空或图标拆分。 */
type RunMode = UnmultMode | 'smart' | 'white-bg' | 'white-bg-holes' | 'split' | 'crop';

/**
 * 抠图方式的偏好值（#79）：主按钮代表当前方式，重复打开插件时记住它。
 * 特效方式不记底色，执行时仍用面板里当前选中的自动／黑底／白底。
 */
type MattingMode = 'white-bg' | 'effect' | 'smart';
const MATTING_MODES: readonly MattingMode[] = ['white-bg', 'effect', 'smart'];

/** 图标拆分的抠图方式：自动按白底判定选本地白底抠图或模型；白底抠图只走本地；智能模型只走助手。 */
type SplitMode = 'auto' | 'white' | 'model';

/** 手动裁切的边距与输出方式；边距以原图像素计，keepSize 时保留原尺寸并清空框外。 */
type CropRequest = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  keepSize: boolean;
};
type CropPayload = { left?: number; right?: number; top?: number; bottom?: number; keepSize?: boolean };

/** 统一尺寸副本参数；只接受 UI 提供的三种形状。 */
type SplitTiles = {
  size: number;
  shape: IconTileShape;
  radiusRatio: number;
};

const SPLIT_MODES = new Set<string>(['auto', 'white', 'model']);
const TILE_SHAPES = new Set<string>(['square', 'circle', 'rounded']);

type Pairing = { schemaVersion: 1; address: string; token: string };

type UnsupportedReason = 'container' | 'not-image' | 'multiple-fills' | 'masked' | 'unreadable';

type SourceInfo = {
  id: string;
  name: string;
  layerWidth: number;
  layerHeight: number;
  imageWidth: number;
  imageHeight: number;
};

/** 选区里无法处理的对象：不阻断同批其他图片，按项说明跳过原因。 */
type SkippedEntry = {
  id: string;
  name: string;
  type: string;
  reason: UnsupportedReason;
  message: string;
};

type SelectionState =
  | { state: 'empty'; message: string }
  | { state: 'unsupported'; reason: UnsupportedReason; message: string; skipped?: SkippedEntry[] }
  | {
      state: 'ready';
      sources: SourceInfo[];
      skipped: SkippedEntry[];
      total: number;
      /** 单张选区仍带完整预览信息，兼容 #48–#50 的面板行为。 */
      source?: SourceInfo;
      bytes?: Uint8Array;
    };

/** UI 从一张合图拆出的一个图标：合图内坐标 + 原始像素尺寸 + 透明 PNG 字节。 */
type SplitIconPayload = {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  bytes?: Uint8Array;
  /** 勾选统一尺寸副本时随图标回传的副本 PNG（边长为批次参数 size）。 */
  tile?: Uint8Array;
};

type SplitTilesPayload = { size?: number; shape?: string; radiusRatio?: number };

type PluginMessage =
  | { type: 'ui-ready' }
  | { type: 'start'; sourceId?: string; sourceIds?: string[]; mode?: RunMode;
      defringeStrength?: number; rebuildAlpha?: boolean;
      splitMode?: string; tiles?: SplitTilesPayload; crop?: CropPayload }
  | { type: 'result'; token?: number; itemToken?: number; width?: number; height?: number; bytes?: Uint8Array;
      background?: 'black' | 'white'; failed?: boolean; skipped?: boolean; reason?: string; message?: string;
      icons?: SplitIconPayload[] }
  | { type: 'editor-open'; sourceId?: string }
  | { type: 'editor-generate'; token?: number; holes?: unknown; trim?: boolean }
  | { type: 'editor-close'; token?: number }
  | { type: 'crop-open'; sourceId?: string }
  | { type: 'crop-generate'; token?: number; crop?: CropPayload }
  | { type: 'crop-close'; token?: number; toQuick?: boolean }
  | { type: 'panel-expand' }
  | { type: 'panel-collapse' }
  | { type: 'mode-menu-open'; height?: number }
  | { type: 'mode-menu-close' }
  | { type: 'matting-mode-load'; requestId?: number }
  | { type: 'matting-mode-save'; requestId?: number; mode?: string }
  | { type: 'pairing-load'; requestId?: number }
  | { type: 'pairing-save'; requestId?: number; pairing?: Pairing }
  | { type: 'pairing-clear'; requestId?: number };

/**
 * 无法处理的对象只在一处维护文案：`prompt` 用于单张选区的操作提示，
 * `skip` 用于批量清单里的跳过说明，两者共用同一组原因键。
 */
const UNSUPPORTED_TEXT: Record<UnsupportedReason, { prompt: string; skip: string }> = {
  container: {
    prompt: '请直接选中图片图层本身。插件不会在组、Frame、组件或实例里查找图片。',
    skip: '插件不会展开组、Frame、组件或实例，已跳过。'
  },
  'not-image': {
    prompt: '选中的图层没有图片填充。请选择只有一张图片填充的图片图层。',
    skip: '没有图片填充，已跳过。'
  },
  'multiple-fills': {
    prompt: '该图层有多个可见填充，插件不合成多重填充。请只保留一张图片填充。',
    skip: '有多个可见填充，插件不合成多重填充，已跳过。'
  },
  masked: {
    prompt: '该图层被用作遮罩，插件不合成遮罩效果。请选择普通的图片填充图层。',
    skip: '该图层被用作遮罩，插件不合成遮罩效果，已跳过。'
  },
  unreadable: {
    prompt: '无法读取该图片的原始像素，请重新选择图片图层。',
    skip: '无法读取该图片的原始像素，已跳过。'
  }
};

const EMPTY_TEXT = '请在画布中直接选中一个或多个只有图片填充的图片图层，再运行插件。';

const CONTAINER_TYPES = new Set<string>([
  'FRAME', 'GROUP', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SECTION', 'BOOLEAN_OPERATION'
]);

/** 批次里一张可直接处理的图片；开始时固定节点、页坐标与图片哈希，之后不再跟随选区变化。 */
type BatchItem = {
  index: number;
  itemToken: number;
  node: SceneNode;
  imageHash: string;
  source: SourceInfo;
  /** 批次开始时的页坐标包围盒：图标拆分按它锚定「合图右侧」。 */
  bounds: { x: number; y: number; width: number; height: number };
};

type Batch = {
  token: number;
  page: PageNode;
  /** 开始批次时的页版本；`currentpagechange` 会递增 `pageVersion`，两者不等即已切页。 */
  pageEpoch: number;
  mode: RunMode;
  defringeStrength: number;
  rebuildAlpha: boolean;
  /** 结果是否裁到内容包围盒；关闭时保持抠图原图的像素尺寸。 */
  trim: boolean;
  /** 图标拆分的抠图方式；其它模式固定为 auto。 */
  splitMode: SplitMode;
  /** 图标拆分的统一尺寸副本参数；未勾选高级选项时为 undefined。 */
  tiles?: SplitTiles;
  /** 手动裁切的边距与输出方式；其它模式为 undefined。 */
  crop?: CropRequest;
  total: number;
  items: BatchItem[];
  skipped: SkippedEntry[];
  columnX: number;
  slotY: number;
  /** 图标拆分已占用的结果块（含副本块），用于同批块间的下移避让。 */
  blocks: { x: number; y: number; width: number; height: number }[];
  cursor: number;
  succeeded: number;
  failed: number;
  skippedCount: number;
  /** 图标拆分累计拆出的散图与副本数量，用于批次汇总。 */
  iconCount: number;
  tileCount: number;
  created: RectangleNode[];
  active?: BatchItem;
  stopped?: 'page' | 'replaced';
};

type Inspection =
  | { ok: true; source: SourceInfo; imageHash: string; bytes?: Uint8Array }
  | { ok: false; reason: UnsupportedReason };

let previewVersion = 0;
let pageVersion = 0;
let runSequence = 0;
let activeBatch: Batch | undefined;
/** 因切页而停止的批次：保留它，让晚到结果得到明确的切页说明。 */
let lastStoppedBatch: Batch | undefined;

/**
 * 大图编辑会话：从打开时那一张抠图原图固定节点、图片哈希与字节，不在之后跟随选区。
 * 同页改选不影响它会话；切页、删图或图片填充变化则整次作废，不写任何图层。
 */
type EditorSession = {
  token: number;
  node: SceneNode;
  imageHash: string;
  source: SourceInfo;
  bytes: Uint8Array;
  page: PageNode;
  pageEpoch: number;
  /** 进入大图前的常态视图：退出时回到快捷条或完整面板。 */
  previousView: 'quick' | 'panel';
  previousSize: { width: number; height: number };
  previousPosition?: { x: number; y: number };
};
let editorSession: EditorSession | undefined;
/**
 * 大图裁切会话（#81）：与点选去镂空共用同一套宿主能力（锁定输入图层、临时放大窗口、
 * 退出恢复视图与位置），但不共享会话；生成沿用现有裁切批次与写回，关掉大图不写图层。
 */
type CropSession = {
  token: number;
  node: SceneNode;
  imageHash: string;
  source: SourceInfo;
  bytes: Uint8Array;
  page: PageNode;
  pageEpoch: number;
  /** 进入大图前的常态视图：退出时回到快捷条或完整面板的裁切 Tab。 */
  previousView: 'quick' | 'panel';
  previousSize: { width: number; height: number };
  previousPosition?: { x: number; y: number };
  /** 本会话最近一次生成用的批次 token，收起时据此放弃未完成的批次。 */
  batchToken?: number;
};
let cropSession: CropSession | undefined;
/**
 * 方式菜单临时加高前的窗口位置（#77）：关闭菜单时据此把窗口还原。
 * 菜单打开时宿主向上加高同一个窗口，快捷条在屏幕上的位置因此保持不变。
 */
let modeMenuRestore: { x: number; y: number } | undefined;
/**
 * 同一个插件窗口的三种视图：默认收起为快捷条，展开为完整面板，大图编辑（点选去镂空／
 * 大图裁切）临时放大。尺寸切换只改窗口几何，不重置 UI 里的 Tab、参数或运行状态。
 */
type UiView = 'quick' | 'panel' | 'editor' | 'crop';
let uiView: UiView = 'quick';

function viewSize(view: 'quick' | 'panel' | 'editor' | 'crop'): { width: number; height: number } {
  if (view === 'editor' || view === 'crop') return { width: EDITOR_WIDTH, height: EDITOR_HEIGHT };
  if (view === 'panel') return { width: PANEL_WIDTH, height: PANEL_HEIGHT };
  return { width: QUICK_WIDTH, height: QUICK_HEIGHT };
}

/**
 * 切换快捷条／完整面板（#78）：默认从快捷条启动，展开时回到完整面板。
 * 先读左上角、resize 后再尽量 reposition 回同一角，使工具条入口不跳动；
 * 宿主不支持 getPosition／reposition 时只记日志，不能因此阻断开合操作。
 */
function applyUiView(next: 'quick' | 'panel'): void {
  // 大图编辑／大图裁切期间界面被临时放大，开合请求不能拆掉正在编辑的窗口。
  if (uiView === 'editor' || uiView === 'crop' || uiView === next) return;
  const target = viewSize(next);
  let position: { x: number; y: number } | undefined;
  try {
    const current = figma.ui.getPosition();
    position = { x: current.windowSpace.x, y: current.windowSpace.y };
  } catch (error) {
    console.error('读取插件窗口位置失败', error);
    position = undefined;
  }
  try {
    figma.ui.resize(target.width, target.height);
  } catch (error) {
    console.error('切换插件窗口尺寸失败', error);
    return;
  }
  uiView = next;
  // 视图切换后不再保留菜单加高前的旧位置。
  modeMenuRestore = undefined;
  if (position) {
    try {
      figma.ui.reposition(position.x, position.y);
    } catch (error) {
      // 位置恢复失败只是入口可能移动，不影响开合与后续操作。
      console.error('恢复插件窗口位置失败', error);
    }
  }
}

// 以收起后的快捷条为初始尺寸；展开面板与大图编辑由开合和编辑会话切换。
figma.showUI(__html__, { width: QUICK_WIDTH, height: QUICK_HEIGHT, themeColors: true });

function validPairing(value: unknown): value is Pairing {
  if (!value || typeof value !== 'object') return false;
  const pairing = value as Partial<Pairing>;
  return pairing.schemaVersion === 1
    && typeof pairing.address === 'string'
    && /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/.test(pairing.address)
    && typeof pairing.token === 'string'
    && /^[a-f0-9]{64}$/.test(pairing.token);
}

function visibleFills(node: SceneNode): readonly Paint[] {
  if (node.visible === false) return [];
  return 'fills' in node && Array.isArray(node.fills) ? node.fills.filter(fill => fill.visible !== false) : [];
}

/** 只检查直接选中的节点本身，不递归组、Frame 或组件的子图层。 */
function structureReason(node: SceneNode): UnsupportedReason | undefined {
  if (CONTAINER_TYPES.has(node.type)) return 'container';
  if ('children' in node && node.children.length > 0) return 'container';
  if ('isMask' in node && node.isMask) return 'masked';
  const fills = visibleFills(node);
  const images = fills.filter((fill): fill is ImagePaint => fill.type === 'IMAGE');
  if (images.length === 0) return 'not-image';
  if (images.length > 1 || fills.length > 1) return 'multiple-fills';
  return undefined;
}

function isPositiveSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1_000_000;
}

function isOnPage(node: BaseNode, page: PageNode): boolean {
  for (let ancestor: BaseNode | null = node; ancestor && !ancestor.removed; ancestor = ancestor.parent) {
    if (ancestor === page) return true;
  }
  return false;
}

/** 节点在页面坐标中的位置；结果贴在其右侧，不受原容器布局影响。 */
function pageBounds(node: SceneNode): { x: number; y: number; width: number; height: number } {
  const bounds = node.absoluteBoundingBox;
  if (bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)) {
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  }
  const transform = node.absoluteTransform;
  if (transform && transform.length === 2) {
    return { x: transform[0][2], y: transform[1][2], width: node.width, height: node.height };
  }
  const positioned = node as SceneNode & { x?: number; y?: number };
  return {
    x: typeof positioned.x === 'number' ? positioned.x : 0,
    y: typeof positioned.y === 'number' ? positioned.y : 0,
    width: node.width,
    height: node.height
  };
}

function makeSkip(node: SceneNode, reason: UnsupportedReason): SkippedEntry {
  return { id: node.id, name: node.name, type: node.type, reason, message: UNSUPPORTED_TEXT[reason].skip };
}

/**
 * 读取一张直接选中的图片图层。
 * `readBytes` 为 false 时只做结构检查与尺寸读取（批量预览），避免把整批图片字节都搬进 UI。
 */
async function inspectNode(node: SceneNode, readBytes: boolean): Promise<Inspection> {
  const reason = structureReason(node);
  if (reason) return { ok: false, reason };
  const fill = visibleFills(node).find((entry): entry is ImagePaint => entry.type === 'IMAGE');
  if (!fill || !fill.imageHash) return { ok: false, reason: 'unreadable' };
  try {
    const image = figma.getImageByHash(fill.imageHash);
    if (!image) return { ok: false, reason: 'unreadable' };
    const size = await image.getSizeAsync();
    if (!size || !isPositiveSize(size.width) || !isPositiveSize(size.height)) {
      return { ok: false, reason: 'unreadable' };
    }
    let bytes: Uint8Array | undefined;
    if (readBytes) {
      bytes = await image.getBytesAsync();
      if (!bytes || bytes.length === 0) return { ok: false, reason: 'unreadable' };
    }
    return {
      ok: true,
      imageHash: fill.imageHash,
      bytes,
      source: {
        id: node.id,
        name: node.name,
        layerWidth: node.width,
        layerHeight: node.height,
        imageWidth: size.width,
        imageHeight: size.height
      }
    };
  } catch (error) {
    console.error('读取图片原始像素失败', error);
    return { ok: false, reason: 'unreadable' };
  }
}

/**
 * 预览选区：单张沿用 #48–#50 的完整信息，多张只给清单（不搬整批字节）。
 * 直接选中的有效图片进入批次，其余对象作为跳过项一起报告；不递归任何容器。
 */
async function inspectSelection(): Promise<SelectionState> {
  const page = figma.currentPage;
  const selection = [...page.selection];
  if (selection.length === 0) return { state: 'empty', message: EMPTY_TEXT };
  if (selection.length === 1) {
    const inspection = await inspectNode(selection[0], true);
    if (!inspection.ok) {
      return { state: 'unsupported', reason: inspection.reason, message: UNSUPPORTED_TEXT[inspection.reason].prompt };
    }
    return {
      state: 'ready', sources: [inspection.source], skipped: [], total: 1,
      source: inspection.source, bytes: inspection.bytes
    };
  }
  const sources: SourceInfo[] = [];
  const skipped: SkippedEntry[] = [];
  for (const node of selection) {
    const inspection = await inspectNode(node, false);
    if (inspection.ok) sources.push(inspection.source);
    else skipped.push(makeSkip(node, inspection.reason));
  }
  if (sources.length === 0) {
    return {
      state: 'unsupported',
      reason: skipped[0].reason,
      message: `选中的 ${selection.length} 个对象都不能处理：` +
        skipped.map(entry => `「${entry.name}」${entry.message}`).join('；'),
      skipped
    };
  }
  return { state: 'ready', sources, skipped, total: selection.length };
}

async function sendSelectionToUI(): Promise<void> {
  const version = ++previewVersion;
  const page = figma.currentPage;
  // dynamic-page: the page selection is not reliable until it is loaded.
  try { await page.loadAsync(); } catch (error) { console.error('加载当前页失败', error); }
  if (version !== previewVersion || page !== figma.currentPage) return;
  const state = await inspectSelection();
  if (version !== previewVersion || page !== figma.currentPage) return;
  figma.ui.postMessage({ type: 'selection', ...state });
}

/** 批次开始前的整体失败（选区、页面、参数）：只提示原因，不算任何一项的结果。 */
function postRunFailure(message: string): void {
  figma.ui.postMessage({ type: 'done', ok: false, message });
}

/** 单项处理结论：成功／跳过／失败都带本批 token 与项序号，供面板逐项更新。 */
function postItemOutcome(
  batch: Batch, item: BatchItem, ok: boolean, message: string, extra: Record<string, unknown> = {}
): void {
  figma.ui.postMessage({
    type: 'done', token: batch.token, itemToken: item.itemToken, itemIndex: item.index,
    total: batch.total, ok, message, ...extra
  });
}

function postBatchDone(batch: Batch, stopped?: 'page'): void {
  figma.ui.postMessage({
    type: 'batch-done',
    token: batch.token,
    total: batch.total,
    succeeded: batch.succeeded,
    skippedCount: batch.skippedCount,
    failedCount: batch.failed,
    processed: batch.skippedCount + batch.succeeded + batch.failed,
    icons: batch.iconCount,
    tiles: batch.tileCount,
    ...(stopped ? { stopped } : {}),
    message: summaryText(batch)
  });
}

function summaryText(batch: Batch): string {
  const counts = [`成功 ${batch.succeeded} 张`];
  if (batch.skippedCount > 0) counts.push(`跳过 ${batch.skippedCount} 张`);
  if (batch.failed > 0) counts.push(`失败 ${batch.failed} 张`);
  const processed = batch.skippedCount + batch.succeeded + batch.failed;
  if (processed < batch.total) counts.push(`未处理 ${batch.total - processed} 个`);
  const split = batch.mode === 'split';
  const detail = split
    ? `，共拆出 ${batch.iconCount} 个图标` + (batch.tileCount > 0 ? `、${batch.tileCount} 个统一尺寸副本` : '')
    : '';
  const sourceLabel = split ? '原合图' : '原图';
  const head = `本批 ${batch.total} 个对象，已处理 ${processed} 个：${counts.join('，')}${detail}。`;
  if (batch.stopped === 'page') {
    return `已切换页面，本批在此停止；${head}已生成的结果保留在原页面，${sourceLabel}与已有结果未修改。`;
  }
  return `${head}${sourceLabel}与已有结果未修改。`;
}

/** 本插件创建的抠图结果：只看私有标记，不看图层名称，用户自建同名图层不算。 */
function isMattingResult(node: BaseNode): boolean {
  const candidate = node as BaseNode & { getPluginData?: (key: string) => string };
  if (typeof candidate.getPluginData !== 'function') return false;
  try {
    return candidate.getPluginData(RESULT_MARKER_KEY) === RESULT_MARKER_VALUE;
  } catch (error) {
    console.error('读取抠图结果标记失败', error);
    return false;
  }
}

/** 本插件创建的图标散图或统一尺寸副本：重试时让新块追加在它们下方，而不是盖住。 */
function isIconResult(node: BaseNode): boolean {
  const candidate = node as BaseNode & { getPluginData?: (key: string) => string };
  if (typeof candidate.getPluginData !== 'function') return false;
  try {
    const marker = candidate.getPluginData(RESULT_MARKER_KEY);
    return marker === ICON_MARKER_VALUE || marker === ICON_TILE_MARKER_VALUE;
  } catch (error) {
    console.error('读取图标拆分结果标记失败', error);
    return false;
  }
}

/**
 * 页面上已有的图标散图/副本块（页坐标）。重跑同一张合图时，新结果块会整体下移到
 * 这些块下方，保证「重试不覆盖已有结果」；不按名称判断，用户自建图层不参与。
 */
function existingIconBlocks(page: PageNode): Batch['blocks'] {
  const blocks: Batch['blocks'] = [];
  for (const child of page.children) {
    if (!isIconResult(child)) continue;
    try {
      blocks.push(pageBounds(child));
    } catch (error) {
      console.error('读取已有图标拆分结果位置失败', error);
    }
  }
  return blocks;
}

/**
 * 结果列里已有本插件结果的最低边缘（含间距）；没有则 -Infinity。
 * 左边缘默认必须与本批列 x 对齐（容差 0.5px），其他列或用户移动过的结果不参与；
 * 手动裁切的结果带保留区偏移，所以传 `maxX` 把同一条结果列内的偏移范围一起算进来，
 * 否则再次生成时会看不到上一次的结果而相互覆盖。
 */
function existingResultsBottom(page: PageNode, columnX: number, maxX = columnX): number {
  let bottom = -Infinity;
  for (const child of page.children) {
    if (!isMattingResult(child)) continue;
    try {
      const bounds = pageBounds(child);
      if (bounds.x < columnX - COLUMN_ALIGN_TOLERANCE
        || bounds.x > maxX + COLUMN_ALIGN_TOLERANCE) continue;
      bottom = Math.max(bottom, bounds.y + bounds.height + RESULT_GAP);
    } catch (error) {
      console.error('读取已有结果位置失败', error);
    }
  }
  return bottom;
}

/**
 * 界面显示的那批图片必须仍在直接选区里；操作开始时以当前选区快照为准，
 * 所以之后新选中的对象也属于本批（多选混入不支持对象时按项跳过）。
 */
function containsSelection(nodes: readonly SceneNode[], requested: readonly string[]): boolean {
  if (requested.length === 0) return true;
  if (requested.length > nodes.length) return false;
  const current = new Set(nodes.map(node => node.id));
  return requested.every(id => current.has(id));
}

/**
 * 解析高级选项里的统一尺寸副本参数。未传表示不输出副本；尺寸非法或形状未知时
 * 整批不开始（避免悄悄用错参数），圆角比例按 1%–50% 夹取。
 */
function parseSplitTiles(value: unknown): { ok: true; tiles?: SplitTiles } | { ok: false; message: string } {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== 'object') {
    return { ok: false, message: '统一尺寸副本参数无效：请重新勾选高级选项后再试。' };
  }
  const raw = value as SplitTilesPayload;
  if (typeof raw.size !== 'number' || !Number.isInteger(raw.size)
    || raw.size < ICON_TILE_MIN_SIZE || raw.size > ICON_TILE_MAX_SIZE) {
    return {
      ok: false,
      message: `统一尺寸副本的边长必须是 ${ICON_TILE_MIN_SIZE}–${ICON_TILE_MAX_SIZE} 的整数。`
    };
  }
  if (typeof raw.shape !== 'string' || !TILE_SHAPES.has(raw.shape)) {
    return { ok: false, message: '统一尺寸副本的形状只能是方形、圆形或圆角。' };
  }
  return {
    ok: true,
    tiles: {
      size: raw.size,
      shape: raw.shape as SplitTiles['shape'],
      radiusRatio: clampIconCornerRatio(raw.radiusRatio ?? ICON_TILE_DEFAULT_CORNER_RATIO)
    }
  };
}

/**
 * 解析手动裁切参数：四条边距都必须是原图内的非负整数，保留区至少 1 × 1；
 * 开启保留原尺寸时仍要校验保留区，避免用错误范围清空整张图。
 */
function parseCrop(
  value: unknown, width: number, height: number
): { ok: true; crop: CropRequest } | { ok: false; message: string } {
  if (!value || typeof value !== 'object') {
    return { ok: false, message: '裁切参数无效：请重新拖动标记线或输入边距后再试。' };
  }
  const raw = value as CropPayload;
  const edges = [raw.left, raw.right, raw.top, raw.bottom];
  if (edges.some(edge => typeof edge !== 'number' || !Number.isInteger(edge) || (edge as number) < 0)) {
    return { ok: false, message: '裁切边距必须是原图内的非负整数。' };
  }
  if ((raw.left as number) + (raw.right as number) >= width
    || (raw.top as number) + (raw.bottom as number) >= height) {
    return { ok: false, message: '裁切保留区至少需要 1 × 1 像素，请留出仍要保留的区域。' };
  }
  if (raw.keepSize !== undefined && typeof raw.keepSize !== 'boolean') {
    return { ok: false, message: '裁切输出方式无效：请重新选择是否保留原尺寸。' };
  }
  // 四条边都在原位时 UI 已禁用生成；主线程再挡一次，避免过期或伪造请求建一张
  // 与原图同尺寸的“裁切”结果。
  if (edges.every(edge => edge === 0)) {
    return { ok: false, message: '四条边都在原位，没有可裁切的范围；请先拖动标记线或输入边距。' };
  }
  return {
    ok: true,
    crop: {
      left: raw.left as number,
      right: raw.right as number,
      top: raw.top as number,
      bottom: raw.bottom as number,
      keepSize: raw.keepSize === true
    }
  };
}

/** 用户点击自动判断/黑底/白底/白底抠图/智能抠图/图标拆分/裁切：快照选区与参数，开始一批处理。 */
async function startRun(message: {
  sourceId?: string; sourceIds?: string[]; mode?: RunMode; defringeStrength?: number;
  rebuildAlpha?: boolean; trim?: boolean; splitMode?: string; tiles?: SplitTilesPayload;
  crop?: CropPayload;
}): Promise<void> {
  const mode = message.mode;
  if (mode !== 'auto' && mode !== 'black' && mode !== 'white' && mode !== 'smart'
    && mode !== 'white-bg' && mode !== 'split' && mode !== 'crop') {
    postRunFailure('未知的抠图方式，请重新选择自动判断、黑底、白底、白底抠图、智能抠图、图标拆分或裁切。');
    return;
  }
  // 新一次抠图不再保留大图编辑会话：先关掉它，窗口回到常态面板。
  if (editorSession) {
    closeEditor(editorSession.token, false, '已开始新的抠图，大图编辑已关闭；原图未修改。');
  }
  // 大图裁切也一样：开始新的处理时收起会话，且不写裁切图层。
  if (cropSession) {
    closeCropSession(cropSession.token, '已开始新的处理，大图裁切已收起；未生成裁切图层。',
      { cancelled: true });
  }
  const requestedDefringe = message.defringeStrength ?? 0;
  if (typeof requestedDefringe !== 'number' || !Number.isFinite(requestedDefringe)) {
    postRunFailure('去边强度必须是 0 到 1 之间的有限数值。');
    return;
  }
  const defringeStrength = Math.min(1, Math.max(0, requestedDefringe));
  const rebuildAlpha = message.rebuildAlpha === true;
  const trim = message.trim !== false;
  const splitMode: SplitMode = message.splitMode === undefined ? 'auto' : message.splitMode as SplitMode;
  if (mode === 'split' && !SPLIT_MODES.has(splitMode)) {
    postRunFailure('未知的图标拆分抠图方式，请重新选择自动、白底抠图或智能模型。');
    return;
  }
  let tiles: SplitTiles | undefined;
  if (mode === 'split') {
    const parsed = parseSplitTiles(message.tiles);
    if (!parsed.ok) {
      postRunFailure(parsed.message + '原合图未修改。');
      return;
    }
    tiles = parsed.tiles;
  }
  const page = figma.currentPage;
  // dynamic-page: 未加载的页面读不到可靠选区，与 sendSelectionToUI 保持一致。
  try {
    await page.loadAsync();
  } catch (error) {
    console.error('加载当前页失败', error);
    postRunFailure('无法加载当前页的选区，本次没有开始处理。请等页面显示完成后再运行插件；'
      + '若仍失败，请切换页面或重新打开文件后重试。原图未修改。');
    return;
  }
  if (page !== figma.currentPage) {
    postRunFailure('已切换页面，本次没有开始处理；原图未修改。');
    return;
  }
  const nodes = [...page.selection];
  if (nodes.length === 0) {
    postRunFailure(EMPTY_TEXT);
    return;
  }
  // 裁切以「一张完整图片」为输入；多选不拆批，避免把边距套到多张不同尺寸的图上。
  if (mode === 'crop' && nodes.length !== 1) {
    postRunFailure('裁切一次只处理一张图片：请在画布中只选中一张图片图层后再试。');
    return;
  }
  const requested = Array.isArray(message.sourceIds) && message.sourceIds.length > 0
    ? message.sourceIds.filter((id): id is string => typeof id === 'string')
    : (typeof message.sourceId === 'string' ? [message.sourceId] : []);
  if (requested.length > 0 && !containsSelection(nodes, requested)) {
    postRunFailure('画布选择已变化，请重新选中图片图层后再试。');
    return;
  }
  // 新的操作取代尚未结束的批次：旧批不再写入，晚到结果按失效处理。
  if (activeBatch) stopBatch(activeBatch, 'replaced');

  // 快照整批：结构不支持的项进入跳过清单，其余图片记住节点、页坐标与图片哈希。
  const items: BatchItem[] = [];
  const skipped: SkippedEntry[] = [];
  for (const node of nodes) {
    const inspection = await inspectNode(node, false);
    if (!inspection.ok) {
      skipped.push(makeSkip(node, inspection.reason));
      continue;
    }
    let bounds = { x: 0, y: 0, width: 0, height: 0 };
    try {
      bounds = pageBounds(node);
    } catch (error) {
      console.error('读取原图位置失败', error);
    }
    items.push({
      index: items.length,
      itemToken: 0,
      node,
      imageHash: inspection.imageHash,
      source: inspection.source,
      bounds
    });
  }
  if (page !== figma.currentPage) {
    postRunFailure('已切换页面，本次没有开始处理；原图未修改。');
    return;
  }
  if (items.length === 0) {
    postRunFailure(`选中的 ${nodes.length} 个对象都不能处理，没有开始任务：` +
      skipped.map(entry => `「${entry.name}」${entry.message}`).join('；'));
    return;
  }

  let crop: CropRequest | undefined;
  if (mode === 'crop') {
    const parsed = parseCrop(message.crop, items[0].source.imageWidth, items[0].source.imageHeight);
    if (!parsed.ok) {
      postRunFailure(parsed.message + '原图未修改。');
      return;
    }
    crop = parsed.crop;
  }

  // 列锚点用整批页坐标包围盒一次算出：之后原图移动也不会让结果互相重叠。
  let minY = Infinity;
  let maxRight = -Infinity;
  for (const item of items) {
    if (Number.isFinite(item.bounds.y)) minY = Math.min(minY, item.bounds.y);
    if (Number.isFinite(item.bounds.x + item.bounds.width)) {
      maxRight = Math.max(maxRight, item.bounds.x + item.bounds.width);
    }
  }
  if (!Number.isFinite(minY)) minY = 0;
  if (!Number.isFinite(maxRight)) maxRight = 0;
  const columnX = maxRight + RESULT_GAP;
  // 图标拆分每张合图各自成块（`planSplitLayout`），不使用抠图结果列，重跑保持
  // 「合图右侧」锚点只追加图层；其它模式继续把结果列追加到旧结果下方，避免重试覆盖。
  const existingBottom = mode === 'split'
    ? -Infinity
    : mode === 'crop'
      ? existingResultsBottom(page, columnX, columnX + items[0].source.imageWidth)
      : existingResultsBottom(page, columnX);
  const slotY = Number.isFinite(existingBottom) ? Math.max(minY, existingBottom) : minY;

  const token = ++runSequence;
  for (const item of items) item.itemToken = ++runSequence;
  const batch: Batch = {
    token, page, pageEpoch: pageVersion, mode,
    defringeStrength: mode === 'crop' ? 0 : defringeStrength,
    rebuildAlpha,
    trim: mode === 'crop' ? false : trim,
    splitMode: mode === 'split' ? splitMode : 'auto',
    tiles,
    crop,
    total: items.length + skipped.length, items, skipped,
    columnX, slotY,
    blocks: mode === 'split' ? existingIconBlocks(page) : [],
    cursor: 0, succeeded: 0, failed: 0, skippedCount: skipped.length,
    iconCount: 0, tileCount: 0, created: []
  };
  activeBatch = batch;
  figma.ui.postMessage({
    type: 'batch',
    token,
    mode,
    total: batch.total,
    items: items.map(item => ({
      index: item.index, name: item.source.name,
      imageWidth: item.source.imageWidth, imageHeight: item.source.imageHeight
    })),
    skipped: skipped.map(entry => ({ name: entry.name, message: entry.message, reason: entry.reason }))
  });
  await advanceBatch(batch);
}

/** 记一项失败并继续下一项；失败不会中断整批。 */
function recordFailure(batch: Batch, item: BatchItem, message: string): void {
  batch.failed += 1;
  batch.active = undefined;
  postItemOutcome(batch, item, false, message, { outcome: 'failed' });
}

/**
 * 派发下一项：逐项读取源图字节后交给 UI；读取失败只记该项失败。
 * 每项处理完由 applyResult 再次调用，因此同一时刻只有一张图片在 UI 里处理。
 */
async function advanceBatch(batch: Batch): Promise<void> {
  while (activeBatch === batch && !batch.stopped) {
    if (figma.currentPage !== batch.page || pageVersion !== batch.pageEpoch) {
      stopBatch(batch, 'page');
      return;
    }
    const item = batch.items[batch.cursor];
    if (!item) {
      finishBatch(batch);
      return;
    }
    batch.cursor += 1;
    batch.active = item;
    if (item.node.removed || !isOnPage(item.node, batch.page)) {
      recordFailure(batch, item, `「${item.source.name}」已被删除或移出当前页，未生成结果；继续处理其余图片。`);
      continue;
    }
    let bytes: Uint8Array | undefined;
    let failure = '';
    try {
      const image = figma.getImageByHash(item.imageHash);
      if (!image) throw new Error('图层引用的图片不存在');
      const read = await image.getBytesAsync();
      if (!read || read.length === 0) throw new Error('图片字节为空');
      const size = await image.getSizeAsync();
      if (!size || !isPositiveSize(size.width) || !isPositiveSize(size.height)) throw new Error('图片尺寸无效');
      if (size.width !== item.source.imageWidth || size.height !== item.source.imageHeight) {
        throw new Error('图片尺寸在批次开始后发生变化');
      }
      bytes = read;
    } catch (error) {
      console.error('读取图片原始像素失败', error);
      failure = `读取「${item.source.name}」的原始像素失败，未生成结果；继续处理其余图片。`;
    }
    if (failure) {
      recordFailure(batch, item, failure);
      continue;
    }
    if (activeBatch !== batch || batch.stopped) return;
    if (figma.currentPage !== batch.page || pageVersion !== batch.pageEpoch) {
      stopBatch(batch, 'page');
      return;
    }
    figma.ui.postMessage({
      type: 'process',
      token: batch.token,
      itemToken: item.itemToken,
      itemIndex: item.index,
      total: batch.total,
      mode: batch.mode,
      defringeStrength: batch.defringeStrength,
      rebuildAlpha: batch.rebuildAlpha,
      trim: batch.trim,
      ...(batch.mode === 'split'
        ? { splitMode: batch.splitMode, ...(batch.tiles ? { tiles: batch.tiles } : {}) }
        : {}),
      ...(batch.mode === 'crop' && batch.crop ? { crop: batch.crop } : {}),
      source: item.source,
      bytes
    });
    return;
  }
}

/** 整批处理完：只把视口滚到首个结果，不改变页面选区，然后报告汇总。 */
function finishBatch(batch: Batch): void {
  if (activeBatch !== batch || batch.stopped) return;
  activeBatch = undefined;
  batch.active = undefined;
  const editorRun = batch.mode === 'white-bg-holes';
  if (batch.created.length > 0 && batch.page === figma.currentPage) {
    try {
      figma.viewport.scrollAndZoomIntoView([batch.created[0]]);
    } catch (error) {
      console.error('滚动到抠图结果失败', error);
    }
  }
  postBatchDone(batch);
  // 点选去镂空只在生成完成后退出大图，窗口尺寸在结果已写回后才恢复。
  if (editorRun) closeEditor(batch.token, batch.succeeded > 0, editorFinishMessage(batch));
}

/** 大图编辑成功时的收尾文案：点名实际生成的图层，失败则说明未建图层。 */
function editorFinishMessage(batch: Batch): string {
  const created = batch.created.length > 0 ? batch.created[batch.created.length - 1].name : '';
  if (batch.succeeded > 0 && created) {
    return `✅ 已生成「${created}」，位于原图右侧；已恢复小窗，原图未修改。`;
  }
  if (batch.failed > 0) return '生成结果失败，未创建图层；原图未修改。';
  return summaryText(batch);
}

/** 切页或开始新批次时停止本批：不再派发后续项，晚到结果也不再回贴。 */
function stopBatch(batch: Batch, reason: 'page' | 'replaced'): void {
  if (batch.stopped) return;
  batch.stopped = reason;
  batch.active = undefined;
  if (activeBatch === batch) activeBatch = undefined;
  if (reason === 'page') {
    lastStoppedBatch = batch;
    postBatchDone(batch, 'page');
  }
}

/**
 * 单笔批次（点选去镂空、大图裁切）：会话已固定输入图层，批次只有一项，
 * 写回沿用 applyResult 的结果列、命名、私有标记、尺寸校验与切页保护。
 * 两处调用只在模式、裁切参数与 token 上不同，其余字段保持一致。
 */
function singleItemBatch(options: {
  token: number;
  page: PageNode;
  pageEpoch: number;
  mode: 'white-bg-holes' | 'crop';
  item: BatchItem;
  trim: boolean;
  crop?: CropRequest;
  columnX: number;
  slotY: number;
}): Batch {
  const batch: Batch = {
    token: options.token,
    page: options.page,
    pageEpoch: options.pageEpoch,
    mode: options.mode,
    defringeStrength: 0,
    rebuildAlpha: false,
    trim: options.trim,
    splitMode: 'auto',
    total: 1,
    items: [options.item],
    skipped: [],
    columnX: options.columnX,
    slotY: options.slotY,
    blocks: [],
    cursor: 1,
    succeeded: 0,
    failed: 0,
    skippedCount: 0,
    iconCount: 0,
    tileCount: 0,
    created: [],
    active: options.item
  };
  if (options.crop) batch.crop = options.crop;
  return batch;
}

/** 结果名称里的底色说明；自动模式会带上实际判出的黑底或白底。 */
function resultModeLabel(mode: UnmultMode, background?: 'black' | 'white'): string {
  if (mode === 'auto') {
    if (background === 'black') return '自动判断·黑底';
    if (background === 'white') return '自动判断·白底';
    return '自动判断';
  }
  return mode === 'black' ? '黑底' : '白底';
}

/** UI 回传单张透明 PNG 或跳过/失败原因：页面未变才创建该结果图层，然后派发下一项。 */
async function applyResult(message: {
  token?: number; itemToken?: number; width?: number; height?: number; bytes?: Uint8Array;
  offsetX?: number; offsetY?: number; trimEmpty?: boolean;
  background?: 'black' | 'white'; failed?: boolean; skipped?: boolean; reason?: string; message?: string;
  icons?: SplitIconPayload[];
}): Promise<void> {
  const batch = activeBatch;
  if (!batch || message.token !== batch.token) {
    if (lastStoppedBatch && message.token === lastStoppedBatch.token) {
      postRunFailure('已切换页面，本批结果不再回贴；原图未修改。');
    } else {
      postRunFailure('这次处理已经失效，请重新选中图片图层后再试。');
    }
    return;
  }
  const item = batch.active;
  if (!item || (message.itemToken != null && message.itemToken !== item.itemToken)) {
    postRunFailure('这次处理已经失效，请重新选中图片图层后再试。');
    return;
  }
  if (figma.currentPage !== batch.page || pageVersion !== batch.pageEpoch) {
    stopBatch(batch, 'page');
    return;
  }
  batch.active = undefined;

  // 单项失败统一走这里：记失败、派发下一项，各分支只负责给出原因。
  const failItem = async (reason: string): Promise<void> => {
    recordFailure(batch, item, reason);
    await advanceBatch(batch);
  };

  // 图标拆分的一项会回传多个图标，写回路径与单张抠图不同，先分流。
  if (batch.mode === 'split') {
    await applySplitResult(batch, item, message);
    return;
  }

  if (message.skipped) {
    // 智能抠图按原工具规则跳过（例如源图已有透明区域）：只说明原因，不建图层。
    batch.skippedCount += 1;
    const reasonText = message.message || '源图已满足跳过条件，未生成结果。';
    try {
      figma.notify(`⚠️ 已跳过「${item.source.name}」：${reasonText}`);
    } catch (error) { console.error('提示跳过结果失败', error); }
    postItemOutcome(batch, item, false, `已跳过「${item.source.name}」：${reasonText}`, {
      outcome: 'skipped', skipped: true, reason: message.reason ?? ''
    });
    await advanceBatch(batch);
    return;
  }
  if (message.failed) {
    await failItem(message.message || '像素处理失败，未生成图层；原图未修改。');
    return;
  }
  if (!isPositiveSize(message.width) || !isPositiveSize(message.height)) {
    await failItem('结果尺寸无效，未生成图层；原图未修改。');
    return;
  }
  // 裁边后的结果只占抠图原图的一部分：尺寸加偏移必须仍在原图范围内。
  const offsetX = message.offsetX == null ? 0 : message.offsetX;
  const offsetY = message.offsetY == null ? 0 : message.offsetY;
  if (!Number.isInteger(offsetX) || !Number.isInteger(offsetY) || offsetX < 0 || offsetY < 0
    || message.width + offsetX > item.source.imageWidth
    || message.height + offsetY > item.source.imageHeight) {
    await failItem('结果尺寸或偏移超出抠图原图范围，未生成图层；原图未修改。');
    return;
  }
  const bytes = message.bytes;
  if (!bytes || bytes.length === 0) {
    await failItem('没有收到透明图片数据，未生成图层；原图未修改。');
    return;
  }
  if (item.node.removed || !isOnPage(item.node, batch.page)) {
    await failItem('原图已被删除或移出当前页，未生成图层。');
    return;
  }

  const width = message.width;
  const height = message.height;
  let created: RectangleNode | undefined;
  try {
    const image = figma.createImage(bytes);
    created = figma.createRectangle();
    created.resize(width, height);
    created.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }];
    if (batch.mode === 'crop') {
      created.name = `${item.source.name} ${CROP_SUFFIX}`;
    } else if (batch.mode === 'smart') {
      created.name = `${item.source.name} ${SMART_SUFFIX}`;
    } else if (batch.mode === 'white-bg' || batch.mode === 'white-bg-holes') {
      created.name = `${item.source.name} ${WHITE_BG_SUFFIX}`;
    } else {
      created.name = `${item.source.name} ${RESULT_SUFFIX}（${resultModeLabel(batch.mode, message.background)}）`;
    }
    // 先写标记再上页：重试只认这个私有标记，名称变化或用户同名图层都不影响结果列。
    created.setPluginData(RESULT_MARKER_KEY, RESULT_MARKER_VALUE);
    batch.page.appendChild(created);
    // 固定槽位：批次开始时算好的列锚点，按结果高度 + 间距推进，结果之间不会重叠。
    // 裁边后加上抠掉的偏移，让结果仍停在它在原图里的相对位置。
    created.x = batch.columnX + offsetX;
    created.y = batch.slotY + offsetY;
    batch.slotY += offsetY + height + RESULT_GAP;
    batch.created.push(created);
    batch.succeeded += 1;
    try { figma.notify(`✅ 已生成「${created.name}」，原图未修改。`); } catch (error) { console.error('提示抠图结果失败', error); }
    postItemOutcome(batch, item, true,
      `✅ 已生成「${created.name}」，尺寸 ${width} × ${height}` +
      (message.trimEmpty ? '（整张几乎全透明，保留原尺寸）' : '') +
      '，位于原图右侧；原图未修改。', {
        outcome: 'success', name: created.name, width, height,
        ...(message.trimEmpty ? { trimEmpty: true } : {})
      });
  } catch (error) {
    console.error('生成抠图结果失败', error);
    if (created && !created.removed) {
      try { created.remove(); } catch (removeError) { console.error('清理抠图半成品失败', removeError); }
    }
    recordFailure(batch, item, '生成抠图结果失败，未修改原图；请查看插件控制台。');
  }
  await advanceBatch(batch);
}

type ValidSplitIcon = {
  x: number; y: number; width: number; height: number; bytes: Uint8Array; tile?: Uint8Array;
};

/**
 * 校验一个图标散图：尺寸、合图内坐标与 PNG 字节都必须合法。
 * 坐标是合图像素坐标，用来在结果区按原合图相对位置摆放，不能越出源图。
 * 副本字节只校验非空；边长为批次参数，由 UI 按它编码。
 */
function validSplitIcon(icon: SplitIconPayload, source: SourceInfo): ValidSplitIcon | undefined {
  if (!icon || typeof icon !== 'object') return undefined;
  const { x, y, width, height, bytes, tile } = icon;
  if (!isPositiveSize(width) || !isPositiveSize(height)) return undefined;
  if (!Number.isInteger(x) || !Number.isInteger(y) || (x as number) < 0 || (y as number) < 0) {
    return undefined;
  }
  if ((x as number) + width > source.imageWidth || (y as number) + height > source.imageHeight) {
    return undefined;
  }
  if (!bytes || bytes.length === 0) return undefined;
  // 跨 realm 的 Uint8Array 不能用 instanceof 判断；这里只要求是可读的二进制字节。
  const validTile = tile && typeof tile === 'object' && typeof tile.byteLength === 'number'
    && tile.byteLength > 0 ? tile as Uint8Array : undefined;
  return { x: x as number, y: y as number, width, height, bytes, ...(validTile ? { tile: validTile } : {}) };
}

/**
 * 图标拆分写回：每张合图各自规划结果块（`planSplitLayout`），散图 = 块左上 + 合图内坐标，
 * 名称 `原合图名 001` 行优先三位补零、带 `myfigma.matting=icon`；勾选高级选项时，
 * 统一尺寸副本排在散图块右侧、保持行列关系，名称 `原合图名 001 · 128`、
 * 带 `myfigma.matting=icon-tile`。任一步写入失败会清掉本项已建图层，避免留下半套结果。
 */
async function applySplitResult(
  batch: Batch,
  item: BatchItem,
  message: { failed?: boolean; message?: string; icons?: SplitIconPayload[]; singleBlock?: boolean }
): Promise<void> {
  const failItem = async (reason: string): Promise<void> => {
    recordFailure(batch, item, reason);
    await advanceBatch(batch);
  };
  if (message.failed) {
    await failItem(message.message || '图标拆分失败，未生成图层；原合图未修改。');
    return;
  }
  if (item.node.removed || !isOnPage(item.node, batch.page)) {
    await failItem('原合图已被删除或移出当前页，未生成图层。');
    return;
  }
  const payloads = Array.isArray(message.icons) ? message.icons : [];
  if (payloads.length === 0) {
    await failItem('没有收到拆出的图标数据，未生成图层；原合图未修改。');
    return;
  }
  const icons: ValidSplitIcon[] = [];
  for (const payload of payloads) {
    const icon = validSplitIcon(payload, item.source);
    if (!icon) {
      await failItem('拆分结果无效（尺寸、坐标或图片数据不合法），未生成图层；原合图未修改。');
      return;
    }
    icons.push(icon);
  }
  if (batch.tiles && icons.some(icon => !icon.tile)) {
    await failItem('统一尺寸副本数据无效或缺失，未生成图层；原合图未修改。');
    return;
  }

  const boxes: IconBox[] = icons.map(icon => ({
    x: icon.x, y: icon.y, width: icon.width, height: icon.height
  }));
  // 合图图层可能被缩放（图层 472 × 606 显示 1024 × 1024 源图）：散图偏移与结果尺寸
  // 按「图层 ÷ 源图」换算，画布上的相对位置才与合图一致；图片字节仍是原始像素。
  const scaleX = item.source.layerWidth / item.source.imageWidth;
  const scaleY = item.source.layerHeight / item.source.imageHeight;
  const plan = planSplitLayout(
    { bounds: item.bounds, icons: boxes },
    {
      gap: RESULT_GAP, occupied: batch.blocks, scaleX, scaleY,
      ...(batch.tiles ? { tileSize: batch.tiles.size } : {})
    }
  );

  const layers: RectangleNode[] = [];
  try {
    for (let index = 0; index < icons.length; index += 1) {
      const icon = icons[index];
      const placed = plan.scatter[index];
      const image = figma.createImage(icon.bytes);
      const layer = figma.createRectangle();
      layer.resize(placed.width, placed.height);
      layer.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }];
      layer.name = `${item.source.name} ${String(index + 1).padStart(3, '0')}`;
      // 图标散图用独立标记值，既表明来源，也不参与抠图结果列的避让。
      layer.setPluginData(RESULT_MARKER_KEY, ICON_MARKER_VALUE);
      batch.page.appendChild(layer);
      layer.x = placed.x;
      layer.y = placed.y;
      layers.push(layer);
    }
    if (batch.tiles) {
      for (const tile of plan.tiles) {
        const bytes = icons[tile.iconIndex].tile;
        if (!bytes) throw new Error('缺少统一尺寸副本数据');
        const image = figma.createImage(bytes);
        const layer = figma.createRectangle();
        layer.resize(tile.size, tile.size);
        layer.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: 'FILL' }];
        layer.name = `${item.source.name} ${String(tile.iconIndex + 1).padStart(3, '0')} · ${tile.size}`;
        // 副本用第二个标记值，便于与散图区分；同样不参与抠图结果列。
        layer.setPluginData(RESULT_MARKER_KEY, ICON_TILE_MARKER_VALUE);
        batch.page.appendChild(layer);
        layer.x = tile.x;
        layer.y = tile.y;
        layers.push(layer);
      }
    }
  } catch (error) {
    console.error('生成图标拆分结果失败', error);
    for (const layer of layers) {
      if (layer.removed) continue;
      try { layer.remove(); } catch (removeError) { console.error('清理图标拆分半成品失败', removeError); }
    }
    await failItem('生成图标拆分结果失败，未修改原合图；请查看插件控制台。');
    return;
  }

  batch.created.push(...layers);
  batch.blocks.push(plan.block);
  if (plan.tileBlock) batch.blocks.push(plan.tileBlock);
  batch.iconCount += icons.length;
  batch.tileCount += plan.tiles.length;
  batch.succeeded += 1;
  const tileText = plan.tiles.length > 0 ? `、${plan.tiles.length} 个统一尺寸副本` : '';
  // 只剩一个超过 300px 的大块也照常输出：它可能就是一张大底板。尺寸判不出「一个大图标」
  // 和「多个图标粘连」，所以把不确定写进提示，让设计者自己核对。
  const singleBlockText = message.singleBlock === true
    ? `；只拆出 1 个图标，如果合图里有多个图标，请先补白缝再重试`
    : '';
  try {
    figma.notify(`✅ 已从「${item.source.name}」拆出 ${icons.length} 个图标${tileText}${singleBlockText}，原合图未修改。`);
  } catch (error) { console.error('提示图标拆分结果失败', error); }
  postItemOutcome(batch, item, true,
    `✅ 已从「${item.source.name}」拆出 ${icons.length} 个图标${tileText}，位于合图右侧；原合图未修改${singleBlockText}。`, {
      outcome: 'success',
      icons: icons.length,
      tiles: plan.tiles.length,
      names: layers.map(layer => layer.name)
    });
  await advanceBatch(batch);
}

/**
 * 打开大图编辑（#70）：把当前单张选区固定成会话，临时放大同一个插件窗口。
 *
 * 会话记住节点、图片哈希、原图字节与打开时的页面版本；查图会在同页改选后照旧使用
 * 这些快照，不重新读选区。窗口放大失败时不建会话，避免 UI 与窗口尺寸错位。
 */
async function openEditor(sourceId: unknown): Promise<void> {
  if (editorSession) {
    postEditorOpenFailure('已经有一个大图编辑会话，请先取消或生成结果。');
    return;
  }
  if (cropSession) {
    postEditorOpenFailure('大图裁切还开着，请先收起它再打开点选去镂空。');
    return;
  }
  if (activeBatch) {
    postEditorOpenFailure('正在处理上一批图片，请等本批完成后再打开大图。');
    return;
  }
  const page = figma.currentPage;
  try {
    await page.loadAsync();
  } catch (error) {
    console.error('加载当前页失败', error);
    postEditorOpenFailure('无法加载当前页的选区，大图编辑没有打开；原图未修改。');
    return;
  }
  if (page !== figma.currentPage) {
    postEditorOpenFailure('已切换页面，大图编辑没有打开；原图未修改。');
    return;
  }
  const node = typeof sourceId === 'string'
    ? page.selection.find(candidate => candidate.id === sourceId)
    : undefined;
  if (!node) {
    postEditorOpenFailure('画布选择已变化，请重新选中要编辑的图片图层后再打开大图；原图未修改。');
    return;
  }
  const inspection = await inspectNode(node, true);
  if (!inspection.ok) {
    postEditorOpenFailure(UNSUPPORTED_TEXT[inspection.reason].prompt);
    return;
  }
  const bytes = inspection.bytes;
  if (!bytes || bytes.length === 0) {
    postEditorOpenFailure(UNSUPPORTED_TEXT.unreadable.prompt);
    return;
  }
  if (page !== figma.currentPage) {
    postEditorOpenFailure('已切换页面，大图编辑没有打开；原图未修改。');
    return;
  }

  // 大图只从界面进入：从完整面板进来的退回完整面板；从快捷条进来的退回快捷条。
  const previousView: 'quick' | 'panel' = uiView === 'quick' ? 'quick' : 'panel';
  const previousSize = viewSize(previousView);
  let previousPosition: { x: number; y: number } | undefined;
  try {
    const position = figma.ui.getPosition();
    previousPosition = { x: position.windowSpace.x, y: position.windowSpace.y };
  } catch (error) {
    // getPosition 在部分版本里会抛错；位置未改动时仍然满足“退出恢复位置”。
    console.error('读取插件窗口位置失败', error);
    previousPosition = undefined;
  }
  try {
    figma.ui.resize(EDITOR_WIDTH, EDITOR_HEIGHT);
  } catch (error) {
    console.error('放大插件窗口失败', error);
    postEditorOpenFailure('无法放大插件窗口，大图编辑没有打开；原图未修改。');
    return;
  }
  // 先读位置再放大，然后把左上角放回同一坐标（#77）：大图不会因加高而向上／向下跳。
  if (previousPosition) {
    try {
      figma.ui.reposition(previousPosition.x, previousPosition.y);
    } catch (error) {
      console.error('恢复插件窗口位置失败', error);
    }
  }
  uiView = 'editor';
  const session: EditorSession = {
    token: ++runSequence,
    node,
    imageHash: inspection.imageHash,
    source: inspection.source,
    bytes,
    page,
    pageEpoch: pageVersion,
    previousView,
    previousSize,
    ...(previousPosition ? { previousPosition } : {})
  };
  editorSession = session;
  figma.ui.postMessage({
    type: 'editor-ready', token: session.token, source: session.source, bytes
  });
}

function postEditorOpenFailure(message: string): void {
  figma.ui.postMessage({ type: 'editor-open-failed', message });
}

/**
 * 关闭大图编辑：恢复小窗尺寸与打开时的位置，再告知 UI。
 * 成功、取消、切页与非法参数共用它，保证这四条路径都会还原窗口；
 * `cancelled` 让 UI 把取消显示成中性结果，而不是成功或失败。
 */
function closeEditor(
  token: number | undefined, ok: boolean, message: string, cancelled = false
): void {
  const session = editorSession;
  if (!session) return;
  if (token != null && token !== session.token) return;
  editorSession = undefined;
  // 即使宿主 resize 抛错，视图状态也要回到进入大图前的常态，避免后续开合被卡住。
  uiView = session.previousView;
  try {
    figma.ui.resize(session.previousSize.width, session.previousSize.height);
  } catch (error) {
    console.error('恢复面板尺寸失败', error);
  }
  if (session.previousPosition) {
    try {
      figma.ui.reposition(session.previousPosition.x, session.previousPosition.y);
    } catch (error) {
      console.error('恢复插件窗口位置失败', error);
    }
  }
  figma.ui.postMessage({ type: 'editor-closed', token: session.token, ok, cancelled, message });
}

/** 点选坐标必须是原图内的整数像素；空数组表示沿用不点的基准结果。 */
function validHoles(value: unknown, source: SourceInfo): value is { x: number; y: number }[] {
  if (!Array.isArray(value) || value.length > EDITOR_MAX_HOLES) return false;
  return value.every((hole) => {
    if (!hole || typeof hole !== 'object') return false;
    const point = hole as { x?: unknown; y?: unknown };
    return Number.isInteger(point.x) && Number.isInteger(point.y)
      && (point.x as number) >= 0 && (point.y as number) >= 0
      && (point.x as number) < source.imageWidth && (point.y as number) < source.imageHeight;
  });
}

/**
 * 「生成结果」（#70）：只为打开会话时的那一张图开一个单项链批次，把锁定的原图字节、
 * 裁边选项与点选坐标交给 UI；像素处理与裁边编码在 UI，写回沿用 applyResult 的
 * 结果列、命名、私有标记、尺寸偏移校验与切页保护。
 */
async function generateFromEditor(message: {
  token?: number; holes?: unknown; trim?: boolean;
}): Promise<void> {
  const session = editorSession;
  if (!session) {
    figma.ui.postMessage({
      type: 'editor-closed', token: message.token, ok: false, cancelled: false,
      message: EDITOR_EXPIRED_MESSAGE
    });
    return;
  }
  if (message.token !== session.token) {
    figma.ui.postMessage({
      type: 'editor-closed', token: message.token, ok: false, cancelled: false,
      message: EDITOR_EXPIRED_MESSAGE
    });
    return;
  }
  if (!validHoles(message.holes, session.source)) {
    closeEditor(session.token, false, '点选坐标无效（必须是原图内的整数像素），本次未生成图层；原图未修改。');
    return;
  }
  if (figma.currentPage !== session.page || pageVersion !== session.pageEpoch) {
    closeEditor(session.token, false, EDITOR_PAGE_CHANGED_MESSAGE);
    return;
  }
  if (session.node.removed || !isOnPage(session.node, session.page)) {
    closeEditor(session.token, false, '抠图原图已被删除或移出当前页，未生成图层。');
    return;
  }
  const fill = visibleFills(session.node).find((entry): entry is ImagePaint => entry.type === 'IMAGE');
  if (!fill || fill.imageHash !== session.imageHash) {
    closeEditor(session.token, false, '抠图原图的图片填充已变化，未生成图层；请重新打开大图后再试。');
    return;
  }
  if (activeBatch) {
    closeEditor(session.token, false, '正在处理上一批图片，本次编辑未生成图层；请稍后再试。');
    return;
  }

  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  try {
    bounds = pageBounds(session.node);
  } catch (error) {
    console.error('读取抠图原图位置失败', error);
  }
  const columnX = bounds.x + bounds.width + RESULT_GAP;
  const existingBottom = existingResultsBottom(session.page, columnX);
  const item: BatchItem = {
    index: 0,
    itemToken: ++runSequence,
    node: session.node,
    imageHash: session.imageHash,
    source: session.source,
    bounds
  };
  const batch = singleItemBatch({
    token: session.token,
    page: session.page,
    pageEpoch: session.pageEpoch,
    mode: 'white-bg-holes',
    item,
    trim: message.trim !== false,
    columnX,
    slotY: Number.isFinite(existingBottom) ? Math.max(bounds.y, existingBottom) : bounds.y
  });
  activeBatch = batch;
  figma.ui.postMessage({
    type: 'process',
    token: batch.token,
    itemToken: item.itemToken,
    itemIndex: 0,
    total: 1,
    mode: batch.mode,
    defringeStrength: batch.defringeStrength,
    rebuildAlpha: batch.rebuildAlpha,
    trim: batch.trim,
    holes: message.holes,
    source: session.source,
    bytes: session.bytes
  });
}

/**
 * 打开大图裁切（#81）：与点选去镂空同一种宿主能力——把当前唯一选中的图片固定成会话、
 * 读源图字节、记住进入前的视图与位置，再把同一个插件窗口临时放大。
 *
 * 草稿键 = 页版本 + 页 id + 图层 id + 图片哈希：同页同一图层同一源图才能恢复保留区与视野，
 * 换图、切页（即使切回）或图片填充被替换时键不同，UI 不会把旧框套到新图。
 */
async function openCropSession(sourceId: unknown): Promise<void> {
  if (cropSession) {
    postCropOpenFailure('已经有一个大图裁切会话，请先收起或生成结果。');
    return;
  }
  if (editorSession) {
    postCropOpenFailure('点选去镂空的大图还开着，请先完成或取消它再进入裁切。');
    return;
  }
  if (activeBatch) {
    postCropOpenFailure('正在处理上一批图片，请等本批完成后再进入裁切大图。');
    return;
  }
  const page = figma.currentPage;
  try {
    await page.loadAsync();
  } catch (error) {
    console.error('加载当前页失败', error);
    postCropOpenFailure('无法加载当前页的选区，裁切大图没有打开；原图未修改。');
    return;
  }
  if (page !== figma.currentPage) {
    postCropOpenFailure('已切换页面，裁切大图没有打开；原图未修改。');
    return;
  }
  const selection = [...page.selection];
  if (selection.length !== 1) {
    postCropOpenFailure('裁切大图一次只处理一张图片：请在画布中只选中一张图片图层后再试。');
    return;
  }
  const node = typeof sourceId === 'string'
    ? selection.find(candidate => candidate.id === sourceId)
    : undefined;
  if (!node) {
    postCropOpenFailure('画布选择已变化，请重新选中要裁切的图片图层后再进入大图；原图未修改。');
    return;
  }
  const inspection = await inspectNode(node, true);
  if (!inspection.ok) {
    postCropOpenFailure(UNSUPPORTED_TEXT[inspection.reason].prompt);
    return;
  }
  const bytes = inspection.bytes;
  if (!bytes || bytes.length === 0) {
    postCropOpenFailure(UNSUPPORTED_TEXT.unreadable.prompt);
    return;
  }
  if (page !== figma.currentPage) {
    postCropOpenFailure('已切换页面，裁切大图没有打开；原图未修改。');
    return;
  }

  // 从快捷条进来的退回快捷条，从完整面板裁切 Tab 进来的退回那个 Tab。
  const previousView: 'quick' | 'panel' = uiView === 'quick' ? 'quick' : 'panel';
  const previousSize = viewSize(previousView);
  let previousPosition: { x: number; y: number } | undefined;
  try {
    const position = figma.ui.getPosition();
    previousPosition = { x: position.windowSpace.x, y: position.windowSpace.y };
  } catch (error) {
    // 位置读不到时只保证尺寸能恢复，不阻断进入大图。
    console.error('读取插件窗口位置失败', error);
    previousPosition = undefined;
  }
  try {
    figma.ui.resize(EDITOR_WIDTH, EDITOR_HEIGHT);
  } catch (error) {
    console.error('放大插件窗口失败', error);
    postCropOpenFailure('无法放大插件窗口，裁切大图没有打开；原图未修改。');
    return;
  }
  // 与点选去镂空一致：放大后把左上角放回进入前的位置（#77）。
  if (previousPosition) {
    try {
      figma.ui.reposition(previousPosition.x, previousPosition.y);
    } catch (error) {
      console.error('恢复插件窗口位置失败', error);
    }
  }
  uiView = 'crop';
  const session: CropSession = {
    token: ++runSequence,
    node,
    imageHash: inspection.imageHash,
    source: inspection.source,
    bytes,
    page,
    pageEpoch: pageVersion,
    previousView,
    previousSize,
    ...(previousPosition ? { previousPosition } : {})
  };
  cropSession = session;
  figma.ui.postMessage({
    type: 'crop-ready',
    token: session.token,
    source: session.source,
    bytes,
    draftKey: `${pageVersion}:${page.id}:${node.id}:${inspection.imageHash}`,
    view: previousView
  });
}

function postCropOpenFailure(message: string): void {
  figma.ui.postMessage({ type: 'crop-open-failed', message });
}

/**
 * 收起大图裁切：恢复进入前的视图尺寸与位置，告知 UI；`toQuick` 用于从大图直接转去快捷
 * 执行（先回快捷条再跑当前选区）。本会话尚未完成的裁切批次一并作废，不写任何图层。
 */
function closeCropSession(
  token: number | undefined, message: string,
  options: { cancelled?: boolean; toQuick?: boolean } = {}
): void {
  const session = cropSession;
  if (!session) return;
  if (token != null && token !== session.token) return;
  cropSession = undefined;
  if (session.batchToken != null && activeBatch && activeBatch.token === session.batchToken) {
    // 收起即放弃这次生成：晚到的结果按失效处理，不会贴到画布。
    stopBatch(activeBatch, 'replaced');
  }
  const target: 'quick' | 'panel' = options.toQuick === true ? 'quick' : session.previousView;
  uiView = target;
  try {
    figma.ui.resize(viewSize(target).width, viewSize(target).height);
  } catch (error) {
    console.error('恢复面板尺寸失败', error);
  }
  if (session.previousPosition) {
    try {
      figma.ui.reposition(session.previousPosition.x, session.previousPosition.y);
    } catch (error) {
      console.error('恢复插件窗口位置失败', error);
    }
  }
  figma.ui.postMessage({
    type: 'crop-closed', token: session.token, ok: false,
    cancelled: options.cancelled === true, view: target, message
  });
}

/**
 * 「生成裁切结果」在大图里（#81）：只为会话固定的那张图开一个单项裁切批次，
 * 边距、写回、命名、私有标记、切页保护与失败隔离全部沿用现有裁切路径；
 * 生成后不关会话，便于继续微调再生成。
 */
async function generateFromCrop(message: { token?: number; crop?: CropPayload }): Promise<void> {
  const session = cropSession;
  if (!session || message.token !== session.token) {
    figma.ui.postMessage({
      type: 'crop-generate-failed', token: message.token,
      message: '这次大图裁切已经失效，请重新进入后再生成；原图未修改。'
    });
    return;
  }
  const parsed = parseCrop(message.crop, session.source.imageWidth, session.source.imageHeight);
  if (!parsed.ok) {
    // 参数不对时留在大图让设计者改边距，不拆掉会话。
    figma.ui.postMessage({
      type: 'crop-generate-failed', token: session.token, message: parsed.message + '原图未修改。'
    });
    return;
  }
  if (figma.currentPage !== session.page || pageVersion !== session.pageEpoch) {
    closeCropSession(session.token, EDITOR_PAGE_CHANGED_MESSAGE);
    return;
  }
  if (session.node.removed || !isOnPage(session.node, session.page)) {
    closeCropSession(session.token, '裁切原图已被删除或移出当前页，未生成图层。');
    return;
  }
  const fill = visibleFills(session.node).find((entry): entry is ImagePaint => entry.type === 'IMAGE');
  if (!fill || fill.imageHash !== session.imageHash) {
    closeCropSession(session.token, '裁切原图的图片填充已变化，未生成图层；请重新进入大图后再试。');
    return;
  }
  if (activeBatch) {
    figma.ui.postMessage({
      type: 'crop-generate-failed', token: session.token,
      message: '正在处理上一批图片，本次裁切未生成图层；请稍后再试。'
    });
    return;
  }

  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  try {
    bounds = pageBounds(session.node);
  } catch (error) {
    console.error('读取裁切原图位置失败', error);
  }
  const columnX = bounds.x + bounds.width + RESULT_GAP;
  const existingBottom = existingResultsBottom(
    session.page, columnX, columnX + session.source.imageWidth
  );
  const item: BatchItem = {
    index: 0,
    itemToken: ++runSequence,
    node: session.node,
    imageHash: session.imageHash,
    source: session.source,
    bounds
  };
  const token = ++runSequence;
  const batch = singleItemBatch({
    token,
    page: session.page,
    pageEpoch: session.pageEpoch,
    mode: 'crop',
    item,
    trim: false,
    crop: parsed.crop,
    columnX,
    slotY: Number.isFinite(existingBottom) ? Math.max(bounds.y, existingBottom) : bounds.y
  });
  activeBatch = batch;
  session.batchToken = token;
  figma.ui.postMessage({
    type: 'process',
    token,
    itemToken: item.itemToken,
    itemIndex: 0,
    total: 1,
    mode: 'crop',
    crop: parsed.crop,
    trim: false,
    defringeStrength: 0,
    rebuildAlpha: false,
    source: session.source,
    bytes: session.bytes
  });
}

/** 配对令牌只写在 figma.clientStorage；请求带 requestId，UI 按它取回复。 */
async function handlePairing(message: PluginMessage): Promise<void> {
  if (message.type !== 'pairing-load' && message.type !== 'pairing-save' && message.type !== 'pairing-clear') return;
  const requestId = message.requestId;
  if (!Number.isInteger(requestId)) return;
  const reply = (result: unknown, error?: string) =>
    figma.ui.postMessage({ type: 'pairing', requestId, result, error });
  try {
    if (message.type === 'pairing-load') {
      const stored = await figma.clientStorage.getAsync(PAIRING_KEY);
      reply(validPairing(stored) ? stored : null);
      return;
    }
    if (message.type === 'pairing-save') {
      if (!validPairing(message.pairing)) throw new Error('配对信息无效：请检查助手地址与 64 位令牌。');
      await figma.clientStorage.setAsync(PAIRING_KEY, message.pairing);
      reply(true);
      return;
    }
    await figma.clientStorage.deleteAsync(PAIRING_KEY);
    reply(true);
  } catch (error) {
    reply(null, error instanceof Error ? error.message : '配对信息保存失败');
  }
}

/**
 * 当前抠图方式（#79）只存在 figma.clientStorage；读不到或值不合法时回 null，
 * 由 UI 回退白底抠图。UI 侧也校验一次，保存值不合法不会阻断执行。
 */
function validMattingMode(value: unknown): MattingMode | null {
  return typeof value === 'string' && (MATTING_MODES as readonly string[]).includes(value)
    ? value as MattingMode
    : null;
}

/** 跨 realm 的宿主错误不一定是本 realm 的 Error 实例；只取可用的 message。 */
function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const text = String((error as { message?: unknown }).message ?? '');
    if (text) return text;
  }
  return fallback;
}

async function handleMattingMode(message: PluginMessage): Promise<void> {
  if (message.type !== 'matting-mode-load' && message.type !== 'matting-mode-save') return;
  const requestId = message.requestId;
  if (!Number.isInteger(requestId)) return;
  const reply = (result: unknown, error?: string) =>
    figma.ui.postMessage({ type: 'matting-mode', requestId, result, error });
  try {
    if (message.type === 'matting-mode-load') {
      const stored = await figma.clientStorage.getAsync(MATTING_MODE_KEY);
      reply(validMattingMode(stored));
      return;
    }
    const mode = validMattingMode(message.mode);
    if (!mode) throw new Error('抠图方式无效：只支持白底抠图、特效抠图或智能抠图。');
    await figma.clientStorage.setAsync(MATTING_MODE_KEY, mode);
    reply(true);
  } catch (error) {
    reply(null, errorMessage(error, '抠图方式保存失败'));
  }
}

/**
 * 方式菜单（#79／#77）需要临时加高同一个窗口：收起状态只有 56px，菜单放不下就会被裁切。
 * 加高时把窗口左上角向上平移同样的高度，让快捷条在屏幕上的位置保持不动、菜单在它上方展开
 * （窗口的底部刚好是原来那条快捷条）；屏幕上方空间不足时 y 夹到 0，仍然保证窗口加高。
 * 只改高度与 y，宽度与当前视图状态不变；关闭时按当前视图恢复高度并回到加高前的位置。
 */
function applyModeMenuResize(message: PluginMessage): void {
  // 大图编辑期间界面占满窗口，与开合一样不能被菜单拆掉。
  if (uiView === 'editor' || uiView === 'crop') return;
  const current = viewSize(uiView === 'panel' ? 'panel' : 'quick');
  if (message.type === 'mode-menu-open') {
    const requested = Math.round(Number(message.height));
    if (!Number.isFinite(requested)) return;
    // 菜单只要求「够放」：不把窗口缩到比当前视图更小，也不超过防护性上限。
    const limit = Math.max(current.height, MODE_MENU_MAX_HEIGHT);
    const height = Math.min(Math.max(requested, current.height), limit);
    if (height <= current.height) return;
    let position: { x: number; y: number } | undefined;
    try {
      const current2 = figma.ui.getPosition();
      position = { x: current2.windowSpace.x, y: current2.windowSpace.y };
    } catch (error) {
      // 读不到位置时仍允许加高，只是无法保证快捷条的屏幕位置不动。
      console.error('读取插件窗口位置失败', error);
      position = undefined;
    }
    try {
      figma.ui.resize(current.width, height);
    } catch (error) {
      console.error('调整方式菜单窗口高度失败', error);
      return;
    }
    if (!position) return;
    modeMenuRestore = position;
    try {
      figma.ui.reposition(position.x, Math.max(0, position.y - (height - current.height)));
    } catch (error) {
      console.error('上移插件窗口失败', error);
    }
    return;
  }
  const restore = modeMenuRestore;
  modeMenuRestore = undefined;
  try {
    figma.ui.resize(current.width, current.height);
  } catch (error) {
    console.error('恢复方式菜单窗口高度失败', error);
  }
  if (!restore) return;
  try {
    figma.ui.reposition(restore.x, restore.y);
  } catch (error) {
    // 位置恢复失败只是快捷条可能移动，不影响菜单关闭。
    console.error('恢复插件窗口位置失败', error);
  }
}

figma.on('selectionchange', () => { void sendSelectionToUI(); });
figma.on('currentpagechange', () => {
  ++pageVersion;
  // 切页立即停止本批：不再派发后续项，晚到结果也会被拒绝；已贴好的结果保留。
  if (activeBatch) stopBatch(activeBatch, 'page');
  // 大图编辑也随切页作废：不把旧页的会话语到新页，并恢复小窗。
  if (editorSession) closeEditor(editorSession.token, false, EDITOR_PAGE_CHANGED_MESSAGE);
  if (cropSession) closeCropSession(cropSession.token, EDITOR_PAGE_CHANGED_MESSAGE);
  void sendSelectionToUI();
});
void sendSelectionToUI();

figma.ui.onmessage = async (message: PluginMessage) => {
  if (!message) return;
  if (message.type === 'ui-ready') { await sendSelectionToUI(); return; }
  if (message.type === 'start') { await startRun(message); return; }
  if (message.type === 'result') { await applyResult(message); return; }
  if (message.type === 'editor-open') { await openEditor(message.sourceId); return; }
  if (message.type === 'editor-generate') { await generateFromEditor(message); return; }
  if (message.type === 'editor-close') {
    closeEditor(message.token, false, EDITOR_CANCELLED_MESSAGE, true);
    return;
  }
  if (message.type === 'crop-open') { await openCropSession(message.sourceId); return; }
  if (message.type === 'crop-generate') { await generateFromCrop(message); return; }
  if (message.type === 'crop-close') {
    closeCropSession(message.token, '已收起大图裁切，未生成图层。',
      { cancelled: true, toQuick: message.toQuick === true });
    return;
  }
  if (message.type === 'panel-expand') { applyUiView('panel'); return; }
  if (message.type === 'panel-collapse') { applyUiView('quick'); return; }
  if (message.type === 'mode-menu-open' || message.type === 'mode-menu-close') {
    applyModeMenuResize(message);
    return;
  }
  if (message.type === 'matting-mode-load' || message.type === 'matting-mode-save') {
    await handleMattingMode(message);
    return;
  }
  if (message.type === 'pairing-load' || message.type === 'pairing-save' || message.type === 'pairing-clear') {
    await handlePairing(message);
    return;
  }
};

