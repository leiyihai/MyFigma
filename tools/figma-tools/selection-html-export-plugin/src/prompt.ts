/**
 * 固化提示词：随每份导出稿写入的说明，分八段。
 * 同一份文案写两处——HTML 顶部注释（给 AI，页面上不可见）、
 * 元数据里的版本号。改文案必须升版本号，否则旧文件无法追溯。
 *
 * 正文里不能出现两个连续连字符，否则顶部注释会被提前截断；测试会守住这条。
 */
export type PromptSection = { title: string; lines: string[] };

export const PROMPT_VERSION = 'v5';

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
      '这是一份从 Figma 选区导出的单文件静态还原稿：包含一个或多个选区帧，位置与尺寸按设计稿像素写死。',
      '样式、缩放脚本与这份说明全部内联在文件里，没有任何外部请求；双击即可打开，不需要联网，也不需要本地服务器。',
      '它是视觉基准：可以发给别人看效果，也可以交给 AI 在这个静态稿上补交互与动画。'
    ]
  },
  {
    title: '2. 硬约束（不许做什么）',
    lines: [
      '不改视觉：颜色、字号、间距、圆角、层级与尺寸都按设计稿写死，不要为了好实现而调整。',
      '不重构结构：保留 section.screen、stage 与图层的嵌套关系及 data 属性，不要改成组件库或语义化重写。',
      '不引外部依赖：不加框架、CDN、外链字体、远程图片，也不新增任何网络请求；文件必须保持单文件自包含。',
      '不删说明：文件顶部的固化提示词要保留（它只是注释，页面上看不到），改动追加到文末的变更记录区。',
      '辅助控件只进工具区：右侧 [data-rail="tools"] 是留给后续交互的落点，不要把调试按钮放到展示区，也不要浮在画布上。',
      '拿不准就先问：设计意图不明确时不要猜，先确认再动手。'
    ]
  },
  {
    title: '3. 结构怎么读',
    lines: [
      '一屏一个 section.screen（带 data-screen-index 与 data-screen-name）；多屏导出稿在右侧工具区顶部渲染屏切换器，并支持键盘左右方向键切屏（工具区收起时同样生效），非当前屏带 hidden 属性且默认暂停 3D 模型渲染。',
      '每个 screen 里是 canvas：宽高由 canvas 的两个 CSS 变量（canvas-width、canvas-height）决定，代表当前比例下的画布；canvas 里是 stage，承载这一屏的全部图层。',
      '工具区的比例按钮会把 canvas 与 stage 一起改成目标尺寸，并按每个图层自己的约束重排子层，等价于在设计稿里改根节点尺寸。',
      '约束写在图层的 data-ch／data-cv 上：MIN 保持左边距、CENTER 保持中心、MAX 保持右边距、STRETCH 跟着拉伸、SCALE 按比例缩放；没有这两个属性的图层按左上对齐，位置与尺寸不变。',
      '带 data-kind="GROUP" 的组按 Figma 的行为整体缩放子层，而不是逐个套约束。',
      '每个图层是一个绝对定位元素，带 data-layer（Figma 图层名）与 data-node-id（Figma 节点 ID）；子图层坐标相对父图层。',
      '混合模式图层带 data-blend（如 color-dodge、screen、plus-lighter）与对应 mix-blend-mode；不要随意在祖先元素加 isolation、opacity 或 transform，以免切断子层对外部底图的混合。',
      '矢量与布尔 Alpha 蒙版以静态容器 .layer-mask（带 data-mask-id、data-mask-layer、data-mask-type，布尔组合或混合提升时另带 data-mask-op／data-mask-blend）包住后续同级；蒙版节点自身不画成前景，也不带 data-node-id。',
      '3D 模型层带 data-model="1" 与 data-model-state（pending／playing／static／error），内含 .model-canvas 与降级预览图／.model-diagnostic；加载失败层会明确标 error，不当成正常静态模型。',
      '位置与尺寸一律写死的 px，不用流式布局，也不要换成百分比。',
      '根元素上声明了设计宽度与设计高度两个 CSS 自定义属性，缩放脚本按它们换算。'
    ]
  },
  {
    title: '4. 加交互与动画的约定',
    lines: [
      '只在这份静态稿上叠加交互：按钮态、页签、弹窗可以先做成默认不显示，但首屏渲染必须与设计稿一致。',
      '动效时长参考：轻量反馈 120–160 ms；面板与弹窗 200–260 ms；页面级转场 280–360 ms。',
      '缓动参考：进入用 ease-out（cubic-bezier(0.16, 1, 0.3, 1)），退出用 ease-in（cubic-bezier(0.4, 0, 1, 1)），位移与缩放不要用线性。',
      '不要改写已有的等比缩放逻辑；新增交互写在同一段脚本里，按功能分块并加注释。',
      '编排动效（移动门扇、调整光效透明度、旋转边框高光旋转点）时，按 data-node-id、data-layer 或 data-blend 定位目标图层并改其 transform／opacity；保持 .layer-mask 静态不动，只动其内部子层，不要破坏源嵌套与 data-node-id。'
    ]
  },
  {
    title: '5. 怎么自查',
    lines: [
      '断网打开文件，确认界面完整，开发者工具的 Network 里没有任何请求。',
      '缩放浏览器窗口，确认 stage 始终等比缩放并居中，界面不出现滚动条。',
      '依次点工具区的 16:9 / 21:9 / 4:3，确认画布与内容一起按约束重排、没有溢出或错位，再点一次当前档位回到原始尺寸。',
      '按 data-layer 逐个核对设计稿图层，确认没有多出或缺失的元素。',
      '把改动后的稿与原始导出稿并排对比，视觉差异只应出现在被要求修改的地方。'
    ]
  },
  {
    title: '6. 变更记录',
    lines: [
      '每次改动都在文末的变更记录区追加一条：日期、改了什么、为什么改。',
      '不要删除别人的记录；要推翻时新增一条说明，保留原有记录。'
    ]
  },
  {
    title: '7. 元数据指引',
    lines: [
      '文件末尾的 JSON 元数据（id 为 export-metadata）记录源文件显示名、页面名、Frame 名称与尺寸、screens 多屏清单、导出时间、图层数与提示词版本。',
      '元数据同时列出 blendLayers、maskLayers、modelLayers、flatLayers 与按层 compatIssues／issues，接手前先核对哪些动态层已保留、哪些已整块贴图或存在兼容缺项。',
      '元数据里没有 Figma 链接：拿到文件的人通常没有源文件权限，链接对他们没有意义。',
      '追溯旧文件时先看元数据里的导出时间与提示词版本，再对照文末的变更记录。'
    ]
  },
  {
    title: '8. 右侧工具区',
    lines: [
      '右侧 aside#tool-rail 是调试辅助区，不属于设计展示；展示区任何情况下都不被工具区占用。',
      '后续要加的状态切换、开关、辅助按钮，一律写进 [data-rail="tools"]，不要放进展示区，也不要浮动在画布上。',
      '可以调整工具区内部的排版与控件，但不要改工具区宽度，也不要让工具区遮挡 canvas。',
      '画布比例由 [data-rail="meta"] 里的按钮控制；新增控件不要和它抢位置。',
      '工具区可以收起，收起后展示区占满窗口；新增控件要保证收起状态下不残留在页面上。'
    ]
  }
];
