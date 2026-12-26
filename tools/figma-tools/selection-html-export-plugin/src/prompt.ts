/**
 * 固化提示词：随每份导出稿写入的说明，分八段。
 * 同一份文案写两处——HTML 顶部注释（给 AI，页面上不可见）、
 * 元数据里的版本号。改文案必须升版本号，否则旧文件无法追溯。
 *
 * 正文里不能出现两个连续连字符，否则顶部注释会被提前截断；测试会守住这条。
 */
export type PromptSection = { title: string; lines: string[] };

export const PROMPT_VERSION = 'v6';

/**
 * 固化提示词的纯文本形态：面板「复制提示词」与导出稿顶部注释都直接用它，
 * 因此复制出来的内容与文件里固化的那段说明逐字一致，不需要在两处各写一份文案。
 * 八段标题与正文都来自 `PROMPT_SECTIONS`，改文案仍然只改一处。
 */
export function promptText(version: string = PROMPT_VERSION): string {
  const lines = [`固化提示词 ${version}`];
  for (const section of PROMPT_SECTIONS) {
    lines.push('', `【${section.title}】`);
    lines.push(...section.lines);
  }
  return lines.join('\n');
}

export const PROMPT_SECTIONS: readonly PromptSection[] = [
  {
    title: '1. 这是什么',
    lines: [
      '从 Figma 选区导出的单文件离线静态视觉基准：内联样式、素材、字体与脚本，零外部请求，双击可开。',
      '用于直接预览，或由 AI 在此底稿上叠加交互与高质感特效，产出交付下游研发参考的交互原型稿。'
    ]
  },
  {
    title: '2. 硬约束（不许做什么）',
    lines: [
      '视觉基准锁定：颜色、字号、间距、圆角、层级与写死的 px 尺寸严格忠于设计稿，不改为流式或百分比布局。',
      '结构身份锁定：保留 section.screen、.stage、图层嵌套与 data-node-id／data-layer 等属性，不重写为组件库。',
      '单文件离线自包含：零外部框架、CDN、外链字体、远程图片与网络请求；若文件已内联离线特效运行时（见 window.PIXI 与元数据 vfxRuntime），可直接在预留特效层使用。',
      '保留顶部固化提示词注释，每次改动在文末变更记录区追加一条。',
      '设计意图不明确时先向用户确认，不自行猜测业务规则。'
    ]
  },
  {
    title: '3. 结构怎么读',
    lines: [
      '多屏结构：每屏一个 section.screen（data-screen-index／data-screen-name），内含 .canvas 与 .stage；非当前屏带 hidden 且自动暂停 3D 渲染，多屏由右侧切屏按钮与键盘左右键切换。',
      '比例与约束：工具区比例按钮同步改变 canvas 与 stage 尺寸，并按 data-ch／data-cv（MIN／CENTER／MAX／STRETCH／SCALE，缺省按左上）重排子层；data-kind="GROUP" 整体缩放子层。',
      '图层定位：每个图层绝对定位（坐标相对父层），带 data-layer 与 data-node-id；隐藏层带 data-hidden="1"，移除即可显示。',
      '混合、蒙版与 3D：混合层带 data-blend 与 mix-blend-mode（勿在祖先加 isolation／opacity／transform 以免切断底图混合）；Alpha 蒙版为静态容器 .layer-mask（data-mask-id／data-mask-layer／data-mask-type，布尔或提升另带 data-mask-op／data-mask-blend）；3D 层带 data-model="1" 与 data-model-state（pending／playing／static／error），失败态保留降级预览与 .model-diagnostic。',
      '特效挂载与只读桥：每屏 .stage 内预留 .vfx-layer-bg[data-vfx-layer="bg"] 与 .vfx-layer-fg[data-vfx-layer="fg"]（默认 pointer-events: none、空态隐藏、随比例自动同步尺寸）；window.__EXPORT_VFX__ 提供 getScreens、getActiveScreen、getAssetVar、getAssetUrl、loadImage、getLayerRect、onStageChange、onScreenChange。'
    ]
  },
  {
    title: '4. 加交互与动画的约定',
    lines: [
      '增量叠加与图层编排：首屏静态画面与设计稿完全一致（弹窗／次级态默认隐藏）；保留既有缩放脚本，新增逻辑分块写在同一脚本内；编排动效按 data-node-id／data-layer／data-blend 改 transform／opacity，保持 .layer-mask 静态不动只动其内部子层。',
      '双轨物理节奏与色偏（全程非 linear）：常规反馈与面板进出场用快出慢进（轻反馈 120–160ms、弹窗 200–260ms、转场 280–360ms；进入 cubic-bezier(0.16, 1, 0.3, 1)，退出 cubic-bezier(0.4, 0, 1, 1)）；核心强调与爆发态用三段物理 Juice 状态机——蓄力（easeIn，如 0–80ms 微缩）→ 爆发过冲（easeOutBack／弹性）→ 阻尼余韵（easeOutCubic 稳住），爆发帧高光偏冷白／青白，衰减时回归主色调并降饱和度。',
      '三层合成（锐利主体 + 氛围 + 高光）：DOM 主体层保持文字与小图标锐利可读；.vfx-layer-bg 承载低透明氛围辉光（如 KawaseBlurFilter）；.vfx-layer-fg 以 blendMode="add"／"screen" 承载核心高光、扫光与粒子。需要对单个卡牌／按钮做瞬时色散或冲击波时，通过 window.__EXPORT_VFX__.loadImage 与 getLayerRect 将目标纹理在 Pixi 层短暂演播并临时隐藏 DOM 本体，结束后切回锐利 DOM。',
      'PixiJS v8 滤镜、Shader 与必防陷阱：有 window.PIXI 时优先用 PIXI.filters 的 AdvancedBloomFilter 或低 outerStrength 的 GlowFilter 柔和叠加；冲击／爆发瞬间允许 <= 100ms 的 RGBSplitFilter 或 ShockwaveFilter 并平滑归零；扫光／流光一律用 Filter.from({ gl: { vertex: PIXI.defaultFilterVert, fragment }, resources }) 写自定义 GLSL ES 3.0 羽化倾斜 Shader（声明 out vec4 finalColor、uniform sampler2D uTexture、uniform highp vec4 uInputSize／uOutputFrame／uInputClamp，归一化局部坐标用 vTextureCoord * uInputSize.xy / uOutputFrame.zw，保持预乘 alpha，通过 filter.resources.<group>.uniforms.<name> 更新参数）。v8 写法须用 const app = new PIXI.Application(); await app.init({ width, height, backgroundAlpha: 0, preference: "webgl", autoStart: false })，图片先经 loadImage 再 PIXI.Texture.from(img)，container.filters 变更须重赋新数组，ticker 回调读取 ticker.deltaMS／deltaTime。无 window.PIXI 时用原生 CSS／Canvas 2D／WebGL2 遵循同等三层与羽化扫光原则。',
      '清晰度与零空耗生命周期：保持 Filter.defaultOptions.resolution = "inherit"；带滤镜父容器显式设置 filterArea 与足够 padding；静止态关闭滤镜（filter.enabled = false 或 filters = null）并暂停空闲 ticker；订阅 onStageChange 调用 app.renderer.resize(width, height)，订阅 onScreenChange 暂停隐藏屏特效。',
      '常见游戏 UI 场景原语速查：抽卡／开箱／奖励（蓄力→过冲→三层光效→短时色散／冲击波→粒子与稀有度色阶）；按钮／技能就绪／角标（弹性按压、倾斜羽化 Shader 扫光、微呼吸）；弹窗／多屏转场（弹性进出、遮罩聚焦、列表错峰 stagger）；3D 联动（配合 data-model="1" 底座光阵与切换高亮）；数值／进度／货币（充能爆发、滚数强调、贝塞尔飞入与落点微震）；养成／合成／解锁（能量汇聚吸入、节点连线点亮、成功爆发 vs 失败抖动退色）；引导／红点／警告（聚光波纹、急促呼吸微震、轻提示）。'
    ]
  },
  {
    title: '5. 怎么自查',
    lines: [
      '离线与控制台：断网双击打开，Network 零请求、Console 零报错。',
      '布局与多比例：缩放窗口 stage 始终居中无滚动条；依次切换 16:9 / 21:9 / 4:3 与多屏标签，DOM 约束重排与 Pixi 特效画布坐标持续对齐，再点当前档位可还原。',
      '视觉基准：按 data-layer 核对无多缺图层，与原始导出稿并排对比时仅预期交互区域有差异。',
      '动效与性能：触发交互确认三层层次清晰、文字与图标始终锐利、瞬时色散／冲击波 <= 100ms 平滑归零；回到静止态或切屏隐藏后无空转 ticker 与常驻耗 GPU 滤镜。'
    ]
  },
  {
    title: '6. 变更记录',
    lines: [
      '每次改动在文末变更记录区追加一条（日期／改了什么／为什么）；推翻旧方案时新增说明，保留历史记录。'
    ]
  },
  {
    title: '7. 元数据指引',
    lines: [
      '文末 JSON（#export-metadata）记录源文件、页面、Frame／screens 尺寸、图层数、提示词版本与 vfxRuntime／vfxFilters（可用离线滤镜清单）。',
      '接手前先核对元数据中的 blendLayers、maskLayers、modelLayers、flatLayers 与 compatIssues／issues，确认哪些动态层已保留、哪些已整块贴图或存在兼容缺项。'
    ]
  },
  {
    title: '8. 右侧工具区',
    lines: [
      'aside#tool-rail 为调试辅助区，不占用展示区且可收起；[data-rail="meta"] 保留给比例与切屏按钮。',
      '所有新增的状态切换、开关与辅助触发控件一律放进 [data-rail="tools"]，不浮在画布上，并确保工具区收起时完全隐藏。'
    ]
  }
];
