import { PROMPT_SECTIONS, PROMPT_VERSION } from './prompt';

export { PROMPT_SECTIONS, PROMPT_VERSION };
export type { PromptSection } from './prompt';

/** 图层快照的节点类型；本票只渲染几何、图层名与纯色填充。 */
export type NodeKind = 'FRAME' | 'GROUP' | 'TEXT' | 'IMAGE' | 'VECTOR' | 'FLAT';

export type SnapshotColor = { r: number; g: number; b: number };

export type SnapshotFill = {
  type: 'SOLID';
  color: SnapshotColor;
  /** 填充自身的不透明度，0–1，缺省 1。 */
  opacity?: number;
};

/**
 * 一个图层及其子树的可序列化快照（#59 数据契约）。
 * 本票只填 id／name／kind／x／y／w／h／visible／fill／imageHash／children，
 * 其余字段留给 #62 起的保真扩展。
 */
export type NodeSnapshot = {
  id: string;
  name: string;
  kind: NodeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  fill?: SnapshotFill | null;
  imageHash?: string;
  imageScaleMode?: string;
  rotation?: number;
  isFlat?: boolean;
  flatReason?: string;
  stroke?: unknown;
  cornerRadius?: number;
  effects?: unknown[];
  text?: unknown;
  children: NodeSnapshot[];
};

/** 导出报告（#59 数据契约）：本票填 screens／layers／assets／bytes／hiddenLayers。 */
export type ExportReport = {
  screens: number;
  layers: number;
  assets: number;
  bytes: number;
  flatLayers: { name: string; reason: string }[];
  downscaled: { name: string; from: string; to: string }[];
  missingFonts: { family: string; usedBy: string }[];
  hiddenLayers: string[];
  skippedLayers: string[];
};

/** 一次导出需要的设计稿上下文；时间由调用方注入，保证生成器是纯函数。 */
export type ExportMeta = {
  sourceName: string;
  pageName: string;
  exportedAt: string;
  promptVersion: string;
};

export type GenerateInput = {
  root: NodeSnapshot;
  meta: ExportMeta;
};

export type GeneratedExport = { html: string; report: ExportReport };

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/** 图层名、页面名都是用户内容，拼进标签前一律转义。 */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => HTML_ESCAPES[character]);
}

/** 坐标与尺寸写死 px，最多保留两位小数，去掉无意义的尾零。 */
function px(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function colorChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value * 255)));
}

/** 纯色填充转 CSS 颜色；alpha 为 1 时用 rgb()，否则 rgba()。 */
function formatColor(fill: SnapshotFill): string {
  const alpha = Math.max(0, Math.min(1, fill.opacity ?? 1));
  const channels = [fill.color.r, fill.color.g, fill.color.b].map(colorChannel).join(', ');
  if (alpha >= 1) return `rgb(${channels})`;
  return `rgba(${channels}, ${Math.round(alpha * 1000) / 1000})`;
}

/** 几何写死在行内样式里：位置尺寸一律 px，不做流式布局。 */
function layerStyle(node: NodeSnapshot): string {
  const parts = [
    'position:absolute',
    `left:${px(node.x)}px`,
    `top:${px(node.y)}px`,
    `width:${px(node.w)}px`,
    `height:${px(node.h)}px`
  ];
  if (node.fill) parts.push(`background-color:${formatColor(node.fill)}`);
  return parts.join(';');
}

type RenderState = {
  /** 实际写进 HTML 的图层元素数（含 stage 本身）。 */
  layers: number;
  /** 保留在快照里但不显示的图层；本票直接跳过并记录，显示控制留给 #62。 */
  hiddenLayers: string[];
};

function renderLayer(node: NodeSnapshot, depth: number, state: RenderState): string {
  if (!node.visible) {
    state.hiddenLayers.push(node.name);
    return '';
  }
  state.layers += 1;
  const indent = '  '.repeat(depth);
  const opening = `${indent}<div class="layer" data-layer="${escapeHtml(node.name)}" data-node-id="${escapeHtml(node.id)}" style="${layerStyle(node)}">`;
  if (node.children.length === 0) return `${opening}</div>`;
  const children = node.children
    .map(child => renderLayer(child, depth + 1, state))
    .filter(child => child.length > 0);
  return [opening, ...children, `${indent}</div>`].join('\n');
}

/** 一屏：固定设计尺寸的 stage 加它下面的全部图层。 */
function renderStage(root: NodeSnapshot, state: RenderState): string {
  state.layers += 1;
  const opening = [
    '    <div class="stage"',
    `      data-layer="${escapeHtml(root.name)}"`,
    `      data-node-id="${escapeHtml(root.id)}"`,
    `      style="${layerStyle({ ...root, x: 0, y: 0 })}">`
  ].join('\n');
  const children = root.children
    .map(child => renderLayer(child, 3, state))
    .filter(child => child.length > 0);
  return [opening, ...children, '    </div>'].join('\n');
}

/** 顶部注释：给 AI 的同一份七段说明。注释里不能出现两个连续连字符。 */
function renderPromptComment(version: string): string {
  const lines = [`<!-- ================ 固化提示词 ${version} 开始 ================ -->`];
  for (const section of PROMPT_SECTIONS) {
    lines.push(`<!-- 【${section.title}】 -->`);
    for (const line of section.lines) lines.push(`<!-- ${line} -->`);
    lines.push('<!-- -->');
  }
  lines.push(`<!-- ================ 固化提示词 ${version} 结束 ================ -->`);
  return lines.join('\n');
}

/** 页面内浮层：同一份说明，默认折叠，给人看。 */
function renderPromptOverlay(version: string): string {
  const sections = PROMPT_SECTIONS.map(section => [
    '      <section class="prompt-section">',
    `        <h2>${escapeHtml(section.title)}</h2>`,
    '        <ul>',
    ...section.lines.map(line => `          <li>${escapeHtml(line)}</li>`),
    '        </ul>',
    '      </section>'
  ].join('\n'));
  return [
    '  <div class="prompt" id="prompt-overlay">',
    '    <button type="button" class="prompt-toggle" id="prompt-toggle" aria-expanded="false" aria-controls="prompt-body">',
    `      <span>说明与协作须知（固化提示词 ${escapeHtml(version)}）</span>`,
    '    </button>',
    '    <div class="prompt-body" id="prompt-body" hidden>',
    ...sections,
    '    </div>',
    '  </div>'
  ].join('\n');
}

/** 末尾元数据：只写文件自身的事实，不写 Figma 链接。 */
function renderMetadata(root: NodeSnapshot, meta: ExportMeta, layers: number): string {
  const metadata = {
    schemaVersion: 1,
    promptVersion: meta.promptVersion,
    sourceName: meta.sourceName,
    pageName: meta.pageName,
    frame: { name: root.name, width: root.w, height: root.h },
    exportedAt: meta.exportedAt,
    layers
  };
  // JSON 里把 < 转义，避免出现 </script> 提前结束标签。
  const json = JSON.stringify(metadata, null, 2).replace(/</g, '\\u003c');
  const indented = json.split('\n').map(line => `  ${line}`).join('\n');
  return `  <script type="application/json" id="export-metadata">\n${indented}\n  </script>`;
}

function styleSheet(width: number, height: number): string {
  return `
  :root {
    color-scheme: dark;
    /* 设计尺寸：这一屏的基准分辨率，缩放脚本按它换算。 */
    --design-width: ${px(width)}px;
    --design-height: ${px(height)}px;
    --canvas: #17171a;
    --ink: #f2f2f4;
    --muted: #a3a3ac;
    --panel: rgba(22, 22, 26, .94);
    --line: rgba(255, 255, 255, .16);
    --accent: #80caff;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body {
    background: var(--canvas);
    color: var(--ink);
    font: 13px/1.5 system-ui, "Microsoft YaHei", "PingFang SC", sans-serif;
  }
  /* 画布：等比缩放后的 stage 在窗口内居中；1:1 时超出可滚动。 */
  .viewport { position: fixed; inset: 0; display: flex; overflow: auto; padding: 16px; }
  .screen { position: relative; flex: none; margin: auto; }
  .stage {
    position: absolute; top: 0; left: 0; transform-origin: 0 0;
    /* 画布底色和页面底色可能很接近，用一圈描边标出设计稿边界（阴影不占布局）。 */
    box-shadow: 0 0 0 1px rgba(255, 255, 255, .08), 0 18px 48px rgba(0, 0, 0, .35);
  }
  /* 右下角工具条：只负责「适应窗口」与「1:1」，不生成任何业务交互。 */
  .toolbar {
    position: fixed; right: 16px; bottom: 16px; display: flex; gap: 6px;
    padding: 5px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel);
  }
  .toolbar button {
    min-height: 28px; padding: 0 10px; border: 1px solid transparent; border-radius: 6px;
    background: transparent; color: var(--ink); font: inherit; cursor: pointer;
  }
  .toolbar button:hover { background: rgba(255, 255, 255, .1); }
  .toolbar button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
  /* 说明浮层：默认折叠，展开后在浮层内部滚动，不遮住整块设计稿。 */
  .prompt {
    position: fixed; top: 16px; right: 16px; z-index: 2;
    display: flex; flex-direction: column; width: min(560px, calc(100vw - 32px));
    max-height: calc(100vh - 32px); overflow: hidden;
    border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: var(--ink);
  }
  .prompt-toggle {
    display: flex; align-items: center; gap: 8px; width: 100%; min-height: 0;
    padding: 8px 12px; border: 0; background: transparent; color: inherit;
    font: inherit; font-weight: 650; text-align: left; cursor: pointer;
  }
  .prompt-toggle::before {
    content: ''; flex: none; width: 6px; height: 6px;
    border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg);
  }
  .prompt-toggle[aria-expanded="true"] { border-bottom: 1px solid var(--line); }
  .prompt-toggle[aria-expanded="true"]::before { transform: rotate(45deg); }
  .prompt-toggle:hover { background: rgba(255, 255, 255, .06); }
  .prompt-body {
    flex: 1 1 auto; min-height: 0; overflow: auto;
    padding: 2px 16px 14px; font-size: 12px; scrollbar-width: thin;
  }
  .prompt-body h2 { margin: 14px 0 6px; font-size: 12px; color: var(--accent); }
  .prompt-body ul { margin: 0; padding-left: 18px; }
  .prompt-body li { margin: 3px 0; }
`;
}

const SCRIPT = `
(function () {
  var FIT = 'fit';
  var ACTUAL = 'actual';
  var viewport = document.getElementById('viewport');
  var buttons = {
    fit: document.getElementById('scale-fit'),
    actual: document.getElementById('scale-actual')
  };
  var screens = Array.prototype.slice.call(document.querySelectorAll('.screen'));
  var mode = FIT;

  function availableSize() {
    var style = window.getComputedStyle(viewport);
    return {
      width: viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      height: viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    };
  }

  function fitScale(width, height) {
    var available = availableSize();
    var scale = Math.min(available.width / width, available.height / height);
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }

  function layout() {
    screens.forEach(function (screen) {
      var stage = screen.querySelector('.stage');
      if (!stage) return;
      var width = stage.offsetWidth || 1;
      var height = stage.offsetHeight || 1;
      var scale = mode === ACTUAL ? 1 : fitScale(width, height);
      screen.style.width = width * scale + 'px';
      screen.style.height = height * scale + 'px';
      stage.style.transform = 'scale(' + scale + ')';
    });
    buttons.fit.setAttribute('aria-pressed', String(mode === FIT));
    buttons.actual.setAttribute('aria-pressed', String(mode === ACTUAL));
  }

  function setMode(next) {
    mode = next;
    layout();
  }

  buttons.fit.addEventListener('click', function () { setMode(FIT); });
  buttons.actual.addEventListener('click', function () { setMode(ACTUAL); });
  window.addEventListener('resize', function () { if (mode === FIT) layout(); });
  layout();

  // 说明浮层默认折叠；展开后浮层内部滚动，可随时收起。
  var promptToggle = document.getElementById('prompt-toggle');
  var promptBody = document.getElementById('prompt-body');
  function setPromptOpen(open) {
    promptBody.hidden = !open;
    promptToggle.setAttribute('aria-expanded', String(open));
  }
  promptToggle.addEventListener('click', function () {
    setPromptOpen(promptToggle.getAttribute('aria-expanded') !== 'true');
  });
})();
`.trim();

export function generateExport(input: GenerateInput): GeneratedExport {
  const { root, meta } = input;
  const state: RenderState = { layers: 0, hiddenLayers: [] };
  const version = meta.promptVersion || PROMPT_VERSION;

  const html = [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(root.name)} · 选区导出 HTML</title>`,
    renderPromptComment(version),
    `<style>\n${styleSheet(root.w, root.h)}\n</style>`,
    '</head>',
    '<body>',
    '  <main class="viewport" id="viewport">',
    `    <section class="screen" data-screen-name="${escapeHtml(root.name)}" data-screen-index="1">`,
    renderStage(root, state),
    '    </section>',
    '  </main>',
    renderPromptOverlay(version),
    '  <nav class="toolbar" id="toolbar">',
    '    <button type="button" id="scale-fit" data-scale="fit" aria-pressed="true">适应窗口</button>',
    '    <button type="button" id="scale-actual" data-scale="actual" aria-pressed="false">1:1</button>',
    '  </nav>',
    '  <!-- ================ 变更记录（每次改动追加一条：日期 / 改了什么 / 为什么） ================ -->',
    `  <!-- ${version} / ${meta.exportedAt} / 由「选区导出 HTML」插件从 Figma 首次导出。 -->`,
    `<script>\n${SCRIPT}\n</script>`,
    renderMetadata(root, meta, state.layers),
    '</body>',
    '</html>',
    ''
  ].join('\n');

  return {
    html,
    report: {
      screens: 1,
      layers: state.layers,
      assets: 0,
      bytes: new TextEncoder().encode(html).length,
      flatLayers: [],
      downscaled: [],
      missingFonts: [],
      hiddenLayers: state.hiddenLayers,
      skippedLayers: []
    }
  };
}
