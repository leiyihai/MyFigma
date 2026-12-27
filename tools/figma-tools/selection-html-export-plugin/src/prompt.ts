/**
 * 固化提示词：随每份导出稿写入的说明，分八段。
 * 同一份文案写两处——HTML 顶部注释（给 AI，页面上不可见）、
 * 元数据里的版本号。改文案必须升版本号，否则旧文件无法追溯。
 *
 * 正文里不能出现两个连续连字符，否则顶部注释会被提前截断；测试会守住这条。
 */
export type PromptSection = { title: string; lines: string[] };

export const PROMPT_VERSION = 'v9';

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
      '从 Figma 选区导出的单文件离线静态视觉基准：内联样式、素材、字体、关联组件库与脚本，零外部请求，双击可开。',
      '用于直接预览，或由 AI 在此底稿上新增独立交互体验屏并叠加高质感特效与动态光感层，产出交付下游研发参考的交互原型稿。'
    ]
  },
  {
    title: '2. 硬约束（不许做什么）',
    lines: [
      '原屏只读隔离：所有原始导出屏作为静态视觉基准完整保留，严禁原地修改；交互与特效一律在新增的独立「交互体验」屏中实现（调用 window.__EXPORT_VFX__.createInteractiveScreen() 克隆基底创建并默认激活）。',
      '原稿素材优先、零自绘替代：卡牌底与卡背、品质角标、宝箱状态、红点、勾选、按钮与弹窗框体一律克隆 <template id="export-components"> 组件库或原屏原生图层；克隆变体放入目标位时按 Math.min(targetW/srcW, targetH/srcH) 等比缩放居中，严禁非等比拉伸压扁图标或红点；承载克隆底图的包装容器保持透明无装饰（background:none;border:0;box-shadow:none），严禁叠加自绘 CSS 渐变底板或纯字母／字符图标。',
      '视觉与结构身份锁定：颜色、字号、描边、间距、圆角、层级与写死的 px 尺寸严格忠于设计稿；保留 section.screen、.stage、图层嵌套与 data-node-id／data-layer 等属性，不改为流式布局或重写为组件库。',
      '单文件离线自包含：零外部框架、CDN、外链字体、远程图片与网络请求；若文件已内联离线特效运行时（见 window.PIXI 与元数据 vfxRuntime），可直接在预留特效层与动态光感层使用。',
      '保留顶部固化提示词注释，每次改动在文末变更记录区追加一条；设计意图不明确时先向用户确认，不自行猜测业务规则。'
    ]
  },
  {
    title: '3. 结构怎么读',
    lines: [
      '多屏结构：每屏一个 section.screen（data-screen-index／data-screen-name），内含 .canvas 与 .stage；非当前屏带 hidden 且自动暂停 3D 渲染，右侧切屏按钮与键盘左右键切换。',
      '比例与约束：工具区比例按钮同步改变 canvas 与 stage 尺寸，并按 data-ch／data-cv（MIN／CENTER／MAX／STRETCH／SCALE，缺省按左上）重排子层；data-kind="GROUP" 整体缩放子层。',
      '图层定位与组件库：每个图层绝对定位（坐标相对父层），带 data-layer 与 data-node-id；隐藏层带 data-hidden="1"，移除即可显示；惰性组件库 <template id="export-components"> 收录了选区实例关联的主组件与同族变体（含未在静态屏出场的品质与状态变体）。',
      '混合、蒙版与 3D：混合层带 data-blend 与 mix-blend-mode（严禁在含 data-blend 后代的祖先上加 isolation／opacity／transform／filter／backdrop-filter／will-change，以免切断底图混合露出黑块；hover 高亮改用独立叠加层或 Pixi 特效层）；Alpha 蒙版为静态容器 .layer-mask（data-mask-id／data-mask-layer／data-mask-type，布尔或提升另带 data-mask-op／data-mask-blend）；3D 层带 data-model="1" 与 data-model-state（pending／playing／static／error），失败态保留降级预览与 .model-diagnostic。',
      '特效挂载、动态光感层与只读桥：每屏 .stage 内预留 .vfx-layer-bg[data-vfx-layer="bg"]、.vfx-layer-fg[data-vfx-layer="fg"] 与顶层动态光感层 .vfx-layer-light[data-vfx-layer="light"]（mix-blend-mode: screen、默认 pointer-events: none、空态隐藏）；window.__EXPORT_VFX__ 提供 createInteractiveScreen、listAssets、listComponents、cloneComponent、getScreens、getActiveScreen、getAssetVar、getAssetUrl、loadImage、getLayerRect、onStageChange、onScreenChange 及动态光感引擎 light（configure／setPreset／setEnabled／register／pulse／unregister／list／highlight）。'
    ]
  },
  {
    title: '4. 加交互与动画的约定',
    lines: [
      '盘点与独立建屏：动工前先调用 listAssets()／listComponents() 或读取 #export-metadata 的 assetIndex 与 components 盘点全部原生素材与变体；用 createInteractiveScreen({ baseScreenIndex: 1, name: "交互体验" }) 克隆首屏作为默认激活屏，原 1..N 屏保持只读对照；通过 cloneComponent(...) 或跨屏克隆原稿图层组装翻牌面、洗牌展示牌、宝箱状态与红点，保留唯一原稿底板不叠双层；编排动效按 data-node-id／data-layer 改 transform／opacity，保持 .layer-mask 静态不动只动其内部子层。',
      '动态光感层接入与增量维护（Oniric 风格多阶光学辉光）：有 window.__EXPORT_VFX__.light 时，严禁按全屏明度泛光或手写重复光晕 Shader，而是把所有动画与动态特效（可领取呼吸宝箱、翻牌脉冲、充能进度条、奖励弹框、以及 .vfx-layer-fg 的 Pixi 画布 canvas）按唯一语义 id 登记到动态光感层——常驻动效用 light.register(id, { target, color, intensity, pulseSpeed, dynamicEnergy })，瞬时爆发用 light.pulse(id, { target, color, intensity, duration })（内置蓄力→过冲→阻尼余韵包络并自动回收）。在脚本内集中维护带锚点注释 /* === VFX_LIGHT_CONFIG === */（默认预设 subtle／gacha／cinematic 与可回填调参 JSON）和 /* === VFX_EMITTERS === */（全部动态发光体清单），中途二次增改动画或新加特效时只在同一清单增删改条目，重复 id 自动幂等覆盖不叠双层。',
      '静态光效交由 Pixi 程序化接管（严禁在透明画布直接画黑底图）：交互屏中用于“可领取／呼吸提示／放射光”等带 data-blend 的黑底静态光效贴图，在 DOM 中隐藏；严禁把这些不透明黑底 PNG 直接加载到透明背景（backgroundAlpha: 0）的 Pixi 画布上（即使设 blendMode="add"，黑底不透明像素仍会在画布写出半透明黑块遮挡 DOM），改用 Canvas 2D 径向渐变或 PIXI.Graphics 生成真透明 Alpha 射线与粒子纹理（或经亮度转 Alpha Shader 去黑底），再将 .vfx-layer-fg 的 canvas 登记进 light.register("fg-vfx", { target: fgApp.canvas }) 统一获得多阶物理光感。',
      '双轨物理节奏与色偏（全程非 linear）：常规反馈与面板进出场用快出慢进（轻反馈 120–160ms、弹窗 200–260ms、转场 280–360ms；进入 cubic-bezier(0.16, 1, 0.3, 1)，退出 cubic-bezier(0.4, 0, 1, 1)）；核心强调与爆发态用三段物理 Juice 状态机：蓄力（easeIn，如 0–80ms 微缩）→ 爆发过冲（easeOutBack／弹性）→ 阻尼余韵（easeOutCubic 稳住），爆发帧高光偏冷白／青白，衰减时回归主色调并降饱和度。',
      '三层合成（锐利主体 + 氛围 + 高光）：DOM 主体层保持文字、描边与小图标锐利可读；.vfx-layer-bg 承载低透明氛围辉光（如 KawaseBlurFilter）；.vfx-layer-fg 以 blendMode="add"／"screen" 承载核心高光、扫光与粒子；.vfx-layer-light 仅对已登记的动态发光体施加 4 阶反平方光晕与镜头拉丝。需要对单个卡牌／按钮做瞬时色散或冲击波时，通过 window.__EXPORT_VFX__.loadImage 与 getLayerRect 将目标纹理在 Pixi 层短暂演播并临时隐藏 DOM 本体，结束后切回锐利 DOM。',
      'PixiJS v8 滤镜、Shader 与必防陷阱：有 window.PIXI 时优先用 PIXI.filters 的 AdvancedBloomFilter 或低 outerStrength 的 GlowFilter 柔和叠加；冲击／爆发瞬间允许 <= 100ms 的 RGBSplitFilter 或 ShockwaveFilter 并平滑归零；扫光／流光一律用 Filter.from({ gl: { vertex: PIXI.defaultFilterVert, fragment }, resources }) 写自定义 GLSL ES 3.0 羽化倾斜 Shader（声明 out vec4 finalColor、uniform sampler2D uTexture、uniform highp vec4 uInputSize／uOutputFrame／uInputClamp，归一化局部坐标用 vTextureCoord * uInputSize.xy / uOutputFrame.zw，保持预乘 alpha，通过 filter.resources.<group>.uniforms.<name> 更新参数）。v8 写法须用 const app = new PIXI.Application(); await app.init({ width, height, backgroundAlpha: 0, preference: "webgl", autoStart: false })，图片先经 loadImage 再 PIXI.Texture.from(img)，container.filters 变更须重赋新数组，ticker 回调读取 ticker.deltaMS／deltaTime。无 window.PIXI 时用原生 CSS／Canvas 2D／WebGL2 遵循同等三层与羽化扫光原则。',
      '清晰度与零空耗生命周期：保持 Filter.defaultOptions.resolution = "inherit"；带滤镜父容器显式设置 filterArea 与足够 padding；静止态关闭滤镜（filter.enabled = false 或 filters = null）并暂停空闲 ticker；订阅 onStageChange 调用 app.renderer.resize(width, height)，订阅 onScreenChange 暂停隐藏屏特效。',
      '常见游戏 UI 场景原语速查：抽卡／开箱／奖励（蓄力→过冲→三层光效→短时色散／冲击波→粒子与稀有度色阶）；按钮／技能就绪／角标（弹性按压、倾斜羽化 Shader 扫光、微呼吸）；弹窗／多屏转场（弹性进出、遮罩聚焦、列表错峰 stagger）；3D 联动（配合 data-model="1" 底座光阵与切换高亮）；数值／进度／货币（充能爆发、滚数强调、贝塞尔飞入与落点微震）；养成／合成／解锁（能量汇聚吸入、节点连线点亮、成功爆发 vs 失败抖动退色）；引导／红点／警告（聚光波纹、急促呼吸微震、轻提示）。'
    ]
  },
  {
    title: '5. 怎么自查',
    lines: [
      '离线与控制台：断网双击打开，Network 零请求、Console 零报错。',
      '原屏只读隔离：默认进入独立「交互体验」屏；依次切回原始 1..N 屏，确认画面与原始导出稿完全一致、未被交互逻辑污染。',
      '布局与多比例：缩放窗口 stage 始终居中无滚动条；依次切换 16:9 / 21:9 / 4:3 与多屏标签，交互屏与原屏的 DOM 约束重排和 Pixi／光感画布坐标持续对齐，再点当前档位可还原。',
      '素材保真与混合态：核对全部品质角标、卡面、红点、宝箱状态均来自原稿或组件库且等比未变形（无 CSS 伪造卡片、无双层叠底）；鼠标悬停与可领取呼吸态下 data-blend 与 .vfx-layer-fg 区域无旋转黑方块或黑边溢出。',
      '动态光感与性能：静态文字与未登记 UI 零误糊；触发交互与爆发态确认光感层次清晰、右侧「光感增强」面板可一键开关对比并列出全部动态发光体；回到静止态或切屏隐藏后无空转 ticker 与常驻耗 GPU 滤镜。'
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
      '文末 JSON（#export-metadata）记录源文件、页面、Frame／screens 尺寸、图层数、提示词版本、assetIndex（语义素材索引）、componentLibrary／components（关联组件与变体目录）与 vfxRuntime／vfxFilters。',
      '接手前先核对 assetIndex、components 以及 blendLayers、maskLayers、modelLayers、flatLayers 与 compatIssues／issues，确认可复用组件变体与动态层现状。'
    ]
  },
  {
    title: '8. 右侧工具区',
    lines: [
      'aside#tool-rail 为调试辅助区，不占用展示区且可收起；[data-rail="meta"] 保留给比例、切屏与光感增强调试面板。',
      '所有新增的业务状态切换、开关与辅助触发控件一律放进 [data-rail="tools"]，不浮在画布上，并确保工具区收起时完全隐藏。'
    ]
  }
];
