# 选区导出 HTML 插件

独立的 Figma 开发插件：选中**恰好一个 Frame**，在面板点「导出」，得到一个**单文件自包含 HTML**，双击即可打开、无需联网、无需本地服务器。导出稿有固定设计尺寸的 stage、等比缩放居中、可在 1:1 与适应窗口之间切换、顶部固化提示词、页面内默认折叠的中文说明浮层，以及文件末尾的 JSON 元数据。

本插件从 [#60](https://github.com/leiyihai/MyFigma/issues/60) 的骨架起步；[#62](https://github.com/leiyihai/MyFigma/issues/62) 把导出稿从「纯色块」提升到可按图层树还原设计观感：纯色／线性渐变／径向渐变、描边（含虚线）、逐角圆角、投影与模糊、图层旋转、父级裁剪、隐藏层保留结构、颜色变量化与嵌套坐标换算。图片素材仍只带 hash，真实文本与字体内嵌留给 [#64](https://github.com/leiyihai/MyFigma/issues/64)，整块贴图判定留给 [#65](https://github.com/leiyihai/MyFigma/issues/65)。规格见[选区导出 HTML 规格 #59](https://github.com/leiyihai/MyFigma/issues/59)。

## 构建、测试与导入

依赖安装在本插件目录（不在 `tools/figma-tools/node_modules`），首次安装需要联网。

```sh
npm ci
npm run build
npm run typecheck
npm test
```

- `npm run build`（`build.mjs`）：esbuild 打包 `code.ts` 为 `dist/code.js`；把 `src/generator.ts` 这份唯一的 HTML 拼装源码打两份——IIFE 注入 `ui.html` 的 `<!--__EXPORT_CORE__-->`（UI 线程拼 HTML），CJS 写成 `dist/generator.cjs`（Node 测试直接 `require` 同一份实现）；再复制出带缓存破坏后缀的 `dist/code-v1.js` 与 `dist/ui-v1.html`，并删掉 `dist/manifest.json`。
- `npm test` = `npm run build && node --test tests/*.test.cjs && playwright test`；Node 测试用内置 test runner，浏览器测试用 Playwright 自带的 Chromium。

Figma 桌面端通过「开发插件 → 导入」选择本目录的 **`manifest.json`**；其中 `main`／`ui` 指向构建后的 `dist/code-v1.js` 与 `dist/ui-v1.html`，因此必须先构建。manifest 固定 `id: "figma-project-assets-selection-html"`、`name: "选区导出 HTML"`、`api: "1.0.0"`、`documentAccess: "dynamic-page"`、`editorType: ["figma"]`、`networkAccess.allowedDomains: ["none"]`。Figma 会按 `main`／`ui` 路径缓存旧 bundle：更新构建产物后请重新导入 `manifest.json`，必要时移除该开发插件或重启 Figma。

## 使用

1. 在画布上**只选中一个 Frame**。不要选组、组件、实例、Section 或普通图层，也不要多选——插件不做包围盒合成，也不递归找 Frame。
2. 面板显示「已选中 Frame「名字」 · 宽 × 高」并启用「导出」；选区不合法时只提示「请只选一个 Frame」，导出按钮保持禁用。
3. 点「导出」。面板显示基础摘要：**图层数**、**文件体积**、Frame 名称与尺寸。
4. 点「下载 HTML」保存为 `Frame名-导出稿.html`。
5. 双击打开导出稿：默认等比缩放并居中；右下角「适应窗口 / 1:1」切换真实像素与适应窗口；右上角「说明与协作须知」浮层默认折叠，展开可读七段中文说明。
6. 每个图层元素都带 `data-layer`（Figma 图层名）与 `data-node-id`（Figma 节点 ID），位置与尺寸是写死的 px，可对着设计稿逐个定位；渐变、圆角、描边、投影与旋转按设计稿换算，颜色集中在样式表顶部声明为 `--color-NN`。
7. Figma 里隐藏的图层会保留结构但默认不显示，带 `data-hidden="1"`；移除该属性即可在导出稿里打开它。
8. 导出不修改 Figma 文件：不写 plugin data、不创建或修改任何对象、不改选区。可以反复导出。

## 当前能力与边界

- **导出单位**：选区必须恰好是一个 Frame。空选、多选、Group、组件／实例／普通图层都以同一句「请只选一个 Frame」停止，不产出文件。
- **结构（多屏已预留）**：一屏一个 `section.screen`，`data-screen-index="1"`；屏切换器只在存在多屏时渲染，当前只产出一屏。每个 screen 里是一个 stage，宽高等于 Frame 尺寸。
- **stage 与缩放**：stage 的几何写死在行内样式里，`--design-width`／`--design-height` 记录这一屏的设计尺寸；外层按窗口等比缩放（`Math.min` 取两边比例，不设上限）并居中，1:1 时恢复真实像素、超出窗口可滚动。
- **图层与坐标**：按几何渲染成绝对定位 `div`，坐标相对父图层；`position／left／top／width／height` 全部写死 px，刻意不用流式布局。三层及以上嵌套也逐级相对，不做绝对坐标摊平。
- **旋转**：读取 Figma 的 `rotation`（−180～180，逆时针为正），换算成 CSS `rotate(-rotation)`，`transform-origin: 0 0` 与 Figma 的左上角原点一致。画布根节点不旋转。
- **填充**：支持纯色、线性渐变、径向渐变，多个可见填充按 Figma 数组顺序（先画的在下）叠成 CSS 背景层。
  - 线性渐变取 `gradientTransform` 第一行 `t = a·u + b·v + c`，按像素空间方向换算 CSS 角度，并把色标位置映射到盒内渐变线范围；`gradientTransform` 的平移因此也会体现在色标百分比上。
  - 径向渐变反转 `gradientTransform`，得到圆心、椭圆两轴半径与旋转角。轴对齐椭圆直接写 `radial-gradient(ellipse …)`；单个旋转椭圆用一层被圆角裁切的独立填充元素还原，避免 CSS 径向渐变不能旋转的限制（与其它填充叠放时退化为轴对齐近似）。
  - 填充自身不透明度乘进每个色标的 alpha；图片填充只把 `imageHash` 与 `imageScaleMode` 带进快照、不渲染（#63）；角度／菱形渐变暂不支持，用首个色标兜底为纯色。
- **描边**：只还原第一条可见**纯色**描边。线宽、`INSIDE／OUTSIDE／CENTER` 用 `box-shadow` 表达（不占布局、不挤动子层坐标、跟随圆角）；`dashPattern` 非空时改用 SVG 描边路径，路径按圆角矩形生成，并保留线宽与虚线间隔。逐边不同线宽取四边平均值；渐变描边不还原。
- **圆角**：逐角半径写进 `border-radius`（左上／右上／右下／左下），四角相同时退化成单值。`cornerSmoothing`（超椭圆）不还原。
- **裁剪**：Frame 的 `clipsContent` 写成 `overflow: hidden`，子层超出容器的部分被裁掉；圆角容器的裁剪也跟随圆角。
- **隐藏层**：`visible=false` 的图层保留在 DOM 结构里、带 `data-layer`／`data-node-id`／`data-hidden="1"`，默认 `display: none`；移除 `data-hidden` 即可显示。隐藏层仍计入图层数，并单独记入报告 `hiddenLayers`。
- **效果**：投影与内阴影换算成 `box-shadow`（Figma 的 offset／blur／spread 与 CSS 同量级）；图层模糊写成 `filter: blur()`，背景模糊写成 `backdrop-filter: blur()`。噪点、纹理、玻璃、着色器、渐进模糊与混合模式不还原，按 #59 的规则留给 #65 整块贴图。
- **颜色变量**：这一屏用到的设计颜色在样式表顶部的 `:root` 里声明为 `--color-01`、`--color-02`……，同一个 RGBA 只声明一次；检查器、描边、渐变、投影都只引用变量。画布边框等界面自身的颜色也用变量集中声明，样式表其余位置不出现裸色值。
- **范围外（后续票）**：整块贴图判定与混合模式（#65）、图片素材内嵌（#63）、真实文本与字体子集化（#64）、复杂蒙版与可编辑矢量、面板报告里的整块贴图／降采样／未匹配字族清单、「复制提示词」按钮。
- **图层数口径**：等于带 `data-node-id` 的元素数，**含选区帧本身与隐藏层**（面板摘要与元数据用同一口径）。
- **固化提示词**：七段中文说明写两处——HTML 顶部注释（给 AI）与页面内浮层（给人），内容同源；版本号 `v1` 同时写进元数据。改文案必须升版本号，否则旧文件无法追溯。
- **元数据**：文件末尾的 `<script type="application/json" id="export-metadata">` 记录 `schemaVersion`、`promptVersion`、源文件显示名、页面名、Frame 名称与尺寸、导出时间、图层数；**不含 Figma URL**（对拿到文件的人是死链）。JSON 里的 `<` 转义为 `\u003c`，不会提前闭合标签。
- **自包含**：无 CDN、无外链字体、无远程图片、无任何网络请求；HTML 内脚本只做三件事——适应窗口、1:1 切换、说明浮层开关（浮层默认折叠，用 `aria-expanded` 表达展开状态）。
- **转义**：图层名、页面名、Frame 名都是用户内容，拼进属性前一律 HTML 转义；说明浮层的正文也走同一套转义，不存在 `innerHTML` 直拼未转义内容。
- **线程分工**：主线程只读 Figma 并产出可序列化快照（`NodeSnapshot`）；HTML 拼装、渐变换算、颜色去重、提示词、元数据与报告在 UI 线程的纯函数生成器里完成，因此可在 Node 直接单测，生成器不调用任何 Figma API。

## 验证

`npm test` 覆盖三条接缝，当前为 **Node 25 项 + Playwright 8 项**：

- `tests/generator.test.cjs`（生成器纯函数接缝）：单屏结构与 stage 固定尺寸、绝对定位几何与三层嵌套相对坐标、纯色填充、线性／径向渐变的 transform 与色标换算、旋转椭圆填充、描边内／外／居中与虚线 SVG、逐角圆角、裁剪、投影／内阴影／模糊、隐藏层结构、颜色变量去重、图层名 HTML 转义（含 `<script>` 注入）、顶部七段固化提示词与页面内浮层默认折叠、末尾元数据与报告计数、不可见图层的报告。
- `tests/plugin.test.cjs`（主线程接缝）：用 `node:vm` 加载 `dist/code-v1.js` + 伪造 `figma`，通过 `figma.ui.onmessage` 驱动；覆盖 `figma.showUI` 以 360 × 620 打开、空选／多选／Group／普通图层四种非法选区、合法选区的快照与导出上下文回包、渐变／描边／逐角圆角／效果／旋转／裁剪字段进入可序列化快照，以及「导出只读画布」——图层属性 setter、`setPluginData`、`appendChild`、`remove`、`resize` 全被记录，断言一次都没被调用。
- `tests/browser/export.spec.cjs`（产物接缝）：Playwright 打开真实生成的 HTML 文件，断言加载过程无任何 http(s) 请求、单屏与 `data-layer`／`data-node-id`、缩放与 1:1、浮层开关、元数据解析；保真夹具在 Chromium 里核对渐变、投影、旋转矩阵、逐角圆角、裁剪后的命中测试、三层嵌套坐标、虚线间隔、隐藏层与颜色变量只声明一次；面板部分在 360 × 620 视口里断言四种非法选区都不出现下载入口，合法选区导出后能**真实下载**文件且内容与生成器输出逐字节一致。
- `tests/manifest.test.cjs`：清单 `id`／`name`／`api`／`documentAccess`／`editorType`／`networkAccess`，以及 `main`／`ui` 指向存在的缓存破坏产物。

实际执行的命令、通过数与未验证项见[验证记录](VALIDATION.md)。

## 未验证项与遗留风险

- **没有在真实 Figma 客户端验收**：本轮只验证了主线程替身（`node:vm` + 伪造 `figma`）与 Chromium 里的构建产物。以下都没有在客户端核对：导入后能否打开面板、真实选区里 `type` 的判定（Frame／Group／组件实例）、真实 Frame 子树的遍历（auto-layout、实例展开、嵌套 Group）、`showUI` 360 × 620 的实际观感、下载按钮在 Figma iframe 里触发的保存对话框。
- **观感一致度**：渐变、圆角、投影、旋转与虚线的数值换算都有单测和 Chromium 断言，但没有与真实 Figma 设计稿做并排像素比对；混合模式、模糊和背景模糊的实际观感也没有人工核对。
- **auto-layout 与嵌套坐标**：子图层坐标取 `node.x`／`node.y`（相对父图层）。auto-layout Frame 内的最终坐标理应一致，但没有在真实稿上比对过。
- **旋转图层的 x／y 语义**：按图元左上角为原点、`x／y` 为未旋转时的相对位置处理；没有在真实旋转稿上核对 `relativeTransform` 是否有额外位移。
- **渐变的边界情况**：CSS 色标位置允许超出 0–100%，但把 Figma 的极端 transform（强烈剪切、负缩放、色标越界）导出后没有逐像素比对；角度／菱形渐变只做首色标兜底，不保证观感。
- **描边的边界情况**：逐边不同线宽取平均值；渐变描边不还原；自身 `clipsContent` 的层如果又有外扩虚线描边，SVG 外扩部分会被这层自己的 `overflow: hidden` 裁掉（实线用 `box-shadow` 不受影响）。
- **模糊与效果**：图层模糊用 CSS `filter`、背景模糊用 `backdrop-filter`，与 Figma 的半径量级按经验对齐，没有做像素级核对；噪点／纹理／玻璃／着色器效果与混合模式留给 #65。
- **文本与图片**：文本图层只渲染成同尺寸的空 `div`（不写文字、不带字体）；图片填充只带 hash 不渲染。两者都要等 #64／#63。
- **规模**：未实测上万个节点的 Frame；快照是一次性 `postMessage`，没有分批，超大设计稿的消息体积与耗时未知。
- **导出报告的完整性标记**：本票报告字段齐全但只用得上 `screens／layers／assets／bytes／hiddenLayers`；`flatLayers／downscaled／missingFonts／skippedLayers` 恒为空，等后续票填充。「这次是完整导出还是有缺项」的判定也还没有入口。
- **字体授权**：字体文件内嵌等于对外分发字体子集，商用字体可能有授权限制（#64 起才有内嵌；本票不涉及）。
