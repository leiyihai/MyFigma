# 选区导出 HTML 插件

独立的 Figma 开发插件：选中**恰好一个 Frame**，在面板点「导出」，得到一个**单文件自包含 HTML**，双击即可打开、无需联网、无需本地服务器。导出稿有固定设计尺寸的 stage、等比缩放居中、可在 1:1 与适应窗口之间切换、顶部固化提示词、页面内默认折叠的中文说明浮层，以及文件末尾的 JSON 元数据。

本插件从 [#60](https://github.com/leiyihai/MyFigma/issues/60) 的骨架起步；[#62](https://github.com/leiyihai/MyFigma/issues/62) 把导出稿从「纯色块」提升到可按图层树还原设计观感：纯色／线性渐变／径向渐变、描边（含虚线）、逐角圆角、投影与模糊、图层旋转、父级裁剪、隐藏层保留结构、颜色变量化与嵌套坐标换算。[#63](https://github.com/leiyihai/MyFigma/issues/63) 补上图片填充：图片字节从主线程按 hash 去重取出、分批交给 UI，以 data URI 集中声明成 `--asset-NN`，四种缩放模式按设计稿语义换算，超过 Figma 像素上限的图片降采样并记入报告。[#64](https://github.com/leiyihai/MyFigma/issues/64) 让文本变成**真实可选文本**：原文、字号、行高、字重、字距、对齐与字色按设计稿还原，始终带 `data-text`；字体在构建期从插件目录的 `fonts/` 读入并打进插件产物，导出期按本屏实际用到的字符子集化后内嵌；匹配不上的字族用兜底字体渲染并标 `data-font-missing`。[#65](https://github.com/leiyihai/MyFigma/issues/65) 补上**整块贴图层**：混合模式、复杂蒙版、噪点／图案／纹理等 CSS 无法可靠还原的图层，从最近的可完整渲染祖先开始整块导出为**不透明位图**，走 #63 的素材管线内嵌；图层名后缀 `#flat`／`#dom` 可强制覆盖，实例子树超过 400 个节点自动贴图，报告与元数据列出每个被贴图的图层及触发原因。规格见[选区导出 HTML 规格 #59](https://github.com/leiyihai/MyFigma/issues/59)。

## 构建、测试与导入

依赖安装在本插件目录（不在 `tools/figma-tools/node_modules`），首次安装需要联网。字体文件不入库，需要自己放到 `fonts/`。

```sh
npm ci
npm run build
npm run typecheck
npm test
```

- `npm run build`（`build.mjs`）：esbuild 打包 `code.ts` 为 `dist/code.js`；把 `src/generator.ts` 这份唯一的 HTML 拼装源码打两份——IIFE 注入 `ui.html` 的 `<!--__EXPORT_CORE__-->`（UI 线程拼 HTML），CJS 写成 `dist/generator.cjs`（Node 测试直接 `require` 同一份实现）；把字体运行时（`src/font-runtime.ts` + fontkit）打成 IIFE 注入 UI；把构建期读到的字体包 JSON 注入 `<script id="font-packs">`；再复制出带缓存破坏后缀的 `dist/code-v1.js` 与 `dist/ui-v1.html`，并删掉 `dist/manifest.json`。
- `npm test` = `npm run build && node --test tests/*.test.cjs && playwright test`；Node 测试用内置 test runner，浏览器测试用 Playwright 自带的 Chromium。

### 字体怎么放、怎么构建

1. 在插件目录新建 `fonts/`，把要内嵌的字体文件放进去，支持 `.ttf`／`.otf`／`.ttc`／`.woff`／`.woff2`。字体文件已在 `.gitignore` 里，**不会进版本库**；clone 仓库后需要自备字体才能导出带字体的 HTML。
2. 约定：`fonts/` 里 **family 名或文件名含 `fallback`** 的字体是兜底字体（建议命名为 `fallback-*.ttf` 便于识别）。文本节点的 family 匹配不上时，用它渲染并标出原字族名。
3. 构建时用 fontkit 读出每个字体的 family/style，逐个打印，例如：
   ```
   字体：fallback-simhei.ttf → SimHei / Regular · 9.29 MB（兜底）
   插件产物：13.25 MB（code 0.01 MB + ui 13.23 MB），字体 1 个字面，上限 40.00 MB。
   ```
4. 插件产物 = `dist/code.js` + `dist/ui.html`（带版本后缀的副本内容相同，不重复计入）。**超过 40MB 构建直接失败**，并列出占用最大的字体文件，避免 Figma 加载时卡死。
5. `fonts/` 不存在或为空时构建仍成功，导出稿里的文本用系统字体名渲染，报告会列出未匹配字族。
6. 字体在**导出期**才子集化：UI 线程按这一屏文本实际用到的字符调用 fontkit，只把用到的字形写进 `@font-face`（缺的字形会被跳过，交给浏览器逐字回退）。CFF/OTF 暂不支持子集化，构建期跳过并提示。
7. 字体授权由使用者判断：内嵌字体子集等于对外分发字体文件，商用字体可能有授权限制。本插件定位是设计参考稿，不做拦截。

`FONTS_DIR`／`DIST_DIR`／`FONT_LIMIT_BYTES` 三个环境变量只给测试覆盖用（默认 `fonts`／`dist`／40MB）。

Figma 桌面端通过「开发插件 → 导入」选择本目录的 **`manifest.json`**；其中 `main`／`ui` 指向构建后的 `dist/code-v1.js` 与 `dist/ui-v1.html`，因此必须先构建。manifest 固定 `id: "figma-project-assets-selection-html"`、`name: "选区导出 HTML"`、`api: "1.0.0"`、`documentAccess: "dynamic-page"`、`editorType: ["figma"]`、`networkAccess.allowedDomains: ["none"]`。Figma 会按 `main`／`ui` 路径缓存旧 bundle：更新构建产物后请重新导入 `manifest.json`，必要时移除该开发插件或重启 Figma。

## 使用

1. 在画布上**只选中一个 Frame**。不要选组、组件、实例、Section 或普通图层，也不要多选——插件不做包围盒合成，也不递归找 Frame。
2. 面板显示「已选中 Frame「名字」 · 宽 × 高」并启用「导出」；选区不合法时只提示「请只选一个 Frame」，导出按钮保持禁用。
3. 点「导出」。面板显示摘要：**图层数**、**素材数**、**文件体积**、Frame 名称与尺寸、**内嵌字体与未匹配字族数**；有图层被整块贴图时多一行「整块贴图」（显示数量与图层名，悬停可看每个图层的触发原因），有图片被降采样时多一行「降采样」（记录原尺寸与降采样后尺寸），有素材取不到字节时多一行「缺项」并说明是哪张图，有未匹配字族时多一行「未匹配字族」并列出「字族（用它的图层）」。
4. 点「下载 HTML」保存为 `Frame名-导出稿.html`。
5. 双击打开导出稿：默认等比缩放并居中；右下角「适应窗口 / 1:1」切换真实像素与适应窗口；右上角「说明与协作须知」浮层默认折叠，展开可读七段中文说明。
6. 每个图层元素都带 `data-layer`（Figma 图层名）与 `data-node-id`（Figma 节点 ID），位置与尺寸是写死的 px，可对着设计稿逐个定位；渐变、圆角、描边、投影与旋转按设计稿换算，颜色集中在样式表顶部声明为 `--color-NN`，图片集中在样式表顶部声明为 `--asset-NN`，元素只引用变量。
7. 被整块贴图的图层带 `data-flat="1"` 与 `data-flat-reason="触发原因"`，内部不再有子元素（已经烘进位图），改代码只能整体替换这张位图；文件末尾元数据的 `flatLayers` 列同一份清单。
7. 文本是真实文字，可直接选中、复制：字号、行高、字重、字距、对齐与字色按设计稿还原；每个文本节点都带 `data-text` 原文，改结构后仍能还原文案。字体族名匹配不上时，该节点带 `data-font-missing="原字族名"`，用兜底字体渲染。
8. Figma 里隐藏的图层会保留结构但默认不显示，带 `data-hidden="1"`；移除该属性即可在导出稿里打开它。
9. 导出不修改 Figma 文件：不写 plugin data、不创建或修改任何对象、不改选区。可以反复导出。

## 当前能力与边界

- **导出单位**：选区必须恰好是一个 Frame。空选、多选、Group、组件／实例／普通图层都以同一句「请只选一个 Frame」停止，不产出文件。
- **结构（多屏已预留）**：一屏一个 `section.screen`，`data-screen-index="1"`；屏切换器只在存在多屏时渲染，当前只产出一屏。每个 screen 里是一个 stage，宽高等于 Frame 尺寸。
- **stage 与缩放**：stage 的几何写死在行内样式里，`--design-width`／`--design-height` 记录这一屏的设计尺寸；外层按窗口等比缩放（`Math.min` 取两边比例，不设上限）并居中，1:1 时恢复真实像素、超出窗口可滚动。
- **图层与坐标**：按几何渲染成绝对定位 `div`，坐标相对父图层；`position／left／top／width／height` 全部写死 px，刻意不用流式布局。三层及以上嵌套也逐级相对，不做绝对坐标摊平。
- **旋转**：读取 Figma 的 `rotation`（−180～180，逆时针为正），换算成 CSS `rotate(-rotation)`，`transform-origin: 0 0` 与 Figma 的左上角原点一致。画布根节点不旋转。
- **填充**：支持纯色、线性渐变、径向渐变，多个可见填充按 Figma 数组顺序（先画的在下）叠成 CSS 背景层。
  - 线性渐变取 `gradientTransform` 第一行 `t = a·u + b·v + c`，按像素空间方向换算 CSS 角度，并把色标位置映射到盒内渐变线范围；`gradientTransform` 的平移因此也会体现在色标百分比上。
  - 径向渐变反转 `gradientTransform`，得到圆心、椭圆两轴半径与旋转角。轴对齐椭圆直接写 `radial-gradient(ellipse …)`；单个旋转椭圆用一层被圆角裁切的独立填充元素还原，避免 CSS 径向渐变不能旋转的限制（与其它填充叠放时退化为轴对齐近似）。
  - 填充自身不透明度乘进每个色标的 alpha；图片填充单独成一层（见下）；角度／菱形渐变暂不支持，用首个色标兜底为纯色。
- **图片填充（#63）**：图片按来源 hash 去重——同一张图在同一份导出稿里只内嵌一次，只声明一个 `--asset-NN` 变量，多处引用共用同一个变量。
  - 字节来源是主线程的 `figma.getImageByHash(hash).getBytesAsync()`：主线程按遍历顺序去重，把 `Uint8Array` 连同像素尺寸分批（每批不超过 2MB 或 16 张）发给 UI，单张取字节失败只记缺项。
  - UI 收到字节后嗅探格式、转成 base64，作为 data URI 写进样式表顶部的 `:root`；图层只写 `background-image:var(--asset-NN)`，行内样式里不会出现 base64。小图按原始字节内嵌（PNG 仍是 PNG），不做任何有损压缩或重编码。
  - 缩放模式按设计稿语义换算：`FILL` → `background-size: cover` 居中；`FIT` → `contain` 居中；`CROP` → 按 `imageTransform`（图层归一化坐标 → 图片归一化坐标）反算 `background-size` 与 `background-position`，遇到矩阵里的旋转／镜像／剪切改用被裁切的内层元素 + `transform:matrix()` 精确还原；`TILE` → 按原始像素 × `scalingFactor`（缺省 1）平铺。
  - 图片旋转（`FILL`／`FIT`／`TILE`，90 的倍数）用内层元素绕中心旋转，内层保持图片原始宽高比，等比缩放因此不拉伸。
  - 图片填充元素带与图层一致的圆角，父级 `clipsContent` 的裁剪照常生效；图片层在纯色／渐变背景之上、子图层之下。
  - 超过 4096×4096 的图片在 UI 线程用 canvas 等比降采样并重编码为 PNG，报告 `downscaled` 记录原尺寸与降采样后尺寸；`assets` 计数是真正内嵌的张数（不是引用次数）。
  - 单张素材取不到字节（`getImageByHash` 返回空、字节为空、抛出异常、降采样失败）只把这一项记入报告 `missingAssets`，该图层不写图片背景，其余图片照常内嵌，整次导出仍然产出文件。
  - 不还原图片的 `filters`（曝光／对比度等）、填充不透明度与混合模式；同一图层里多张图片填充只取第一张。
- **描边**：只还原第一条可见**纯色**描边。线宽、`INSIDE／OUTSIDE／CENTER` 用 `box-shadow` 表达（不占布局、不挤动子层坐标、跟随圆角）；`dashPattern` 非空时改用 SVG 描边路径，路径按圆角矩形生成，并保留线宽与虚线间隔。逐边不同线宽取四边平均值；渐变描边不还原。
- **圆角**：逐角半径写进 `border-radius`（左上／右上／右下／左下），四角相同时退化成单值。`cornerSmoothing`（超椭圆）不还原。
- **裁剪**：Frame 的 `clipsContent` 写成 `overflow: hidden`，子层超出容器的部分被裁掉；圆角容器的裁剪也跟随圆角。
- **隐藏层**：`visible=false` 的图层保留在 DOM 结构里、带 `data-layer`／`data-node-id`／`data-hidden="1"`，默认 `display: none`；移除 `data-hidden` 即可显示。隐藏层仍计入图层数，并单独记入报告 `hiddenLayers`。
- **文本（#64）**：文本节点导出为真实文字（`div.layer-text`，正文即原文），可直接选中、复制。字号写 px；行高支持 `PIXELS`／`PERCENT`／`AUTO`（`normal`）；字距像素直出、百分比按字号换算成 px；字重从 Figma 的 fontStyle 解析（Thin 100…Black 900），斜体写 `font-style: italic`；水平对齐 `LEFT／CENTER／RIGHT／JUSTIFIED`、垂直对齐 `TOP／CENTER／BOTTOM`、大小写 `textCase` 都换算成 CSS；字色走 `--color-NN` 变量。`data-text` 始终保留原文（HTML 转义，换行用 `white-space: pre-wrap` 保留，不改写成 `<br>`），文本节点的 `fills` 只当字色、不当盒背景。混合字体／混合字号的文本取第一段样式，不逐段还原。
- **字体匹配（#64）**：文本节点的 family 名与 `fonts/` 里的 family 比较（忽略大小写与首尾空白）；同一 family 优先 style 精确匹配，其次 Regular，再退到该 family 的第一张。匹配不上时用 family 名或文件名含 `fallback` 的兜底字体，并在节点上写 `data-font-missing="原字族名"`。**字体目录为空或没有兜底字体时导出仍能完成**：文本用系统字体名渲染，报告 `missingFonts` 列出未匹配字族与使用它的图层（同族合并）。
- **字体子集化（#64）**：构建期把字体字节以 base64 打进 UI 产物；导出时 UI 线程按本屏文本实际用到的字符分组，用 fontkit 子集化，只把用到的字形写进 `@font-face`（同一字面只子集化一次）。子集输出补回 `cmap`／`name`／`OS/2`／`post` 并重算 sfnt 校验和，浏览器能直接加载；字体在三处集中：`--font-NN` 变量、`font-family` 引用、`@font-face` 声明。字体目录为空时产物里没有 `@font-face`，文本退回 `"系统字体名", sans-serif`。
- **效果**：投影与内阴影换算成 `box-shadow`（Figma 的 offset／blur／spread 与 CSS 同量级）；普通图层模糊写成 `filter: blur()`，背景模糊写成 `backdrop-filter: blur()`——**模糊本身不触发贴图**，只有与混合模式或蒙版叠加、或是渐进模糊这类 CSS 明显还原不了的情况才按下一节的规则整块贴图。噪点、纹理、玻璃效果、复杂蒙版与混合模式都走整块贴图。
- **颜色变量**：这一屏用到的设计颜色在样式表顶部的 `:root` 里声明为 `--color-01`、`--color-02`……，同一个 RGBA 只声明一次；检查器、描边、渐变、投影都只引用变量。画布边框等界面自身的颜色也用变量集中声明，样式表其余位置不出现裸色值。
- **范围外（后续票）**：可编辑矢量与路径级拆分、复杂蒙版的 DOM 级还原、面板「复制提示词」按钮。图片素材内嵌已在 #63 落地，真实文本与字体子集化已在 #64 落地，整块贴图已在 #65 落地。
- **图层数口径**：等于带 `data-node-id` 的元素数，**含选区帧本身与隐藏层**（面板摘要与元数据用同一口径），整块贴图层按 1 个元素计（内部不再展开）；**素材数口径**等于样式表里 `--asset-NN` 的声明条数，即去重后真正内嵌的图片张数。隐藏层引用的图片与文本同样会内嵌（重新显示时不用回 Figma 重导）。
- **固化提示词**：七段中文说明写两处——HTML 顶部注释（给 AI）与页面内浮层（给人），内容同源；版本号 `v1` 同时写进元数据。改文案必须升版本号，否则旧文件无法追溯。
- **元数据**：文件末尾的 `<script type="application/json" id="export-metadata">` 记录 `schemaVersion`、`promptVersion`、源文件显示名、页面名、Frame 名称与尺寸、导出时间、图层数、素材数、整块贴图层清单（`flatLayers`，name／reason）与字体清单（family／style／是否兜底）；**不含 Figma URL**（对拿到文件的人是死链）。JSON 里的 `<` 转义为 `\u003c`，不会提前闭合标签。
- **自包含**：无 CDN、无外链字体、无远程图片、无任何网络请求；字体以 `data:font/ttf;base64` 内嵌；HTML 内脚本只做三件事——适应窗口、1:1 切换、说明浮层开关（浮层默认折叠，用 `aria-expanded` 表达展开状态）。
- **转义**：图层名、页面名、Frame 名、文本正文与 `data-text` 都是用户内容，拼进属性前一律 HTML 转义；说明浮层的正文也走同一套转义，不存在 `innerHTML` 直拼未转义内容。
- **线程分工**：主线程只读 Figma 并产出可序列化快照（`NodeSnapshot`，文本带 `text` 字段，整块贴图带 `isFlat`／`flatReason`），另外负责按 hash 取图片字节（`getImageByHash` + `getBytesAsync`）、跑整块贴图判定（`src/flat.ts`）并用 `exportAsync` 导出位图，分批把 `Uint8Array` 发给 UI；UI 线程先按本屏字符把字体子集化成「family/style → base64」，把整块位图合成为不透明 PNG，再和图片字节一起交给纯函数生成器。HTML 拼装、渐变换算、颜色／素材去重、字体匹配、提示词、元数据与报告都在生成器里完成，因此可在 Node 直接单测，生成器不读文件、不调 Figma API。图片的解码、降采样与 base64 编码需要浏览器能力（canvas），也在 UI 线程完成。

### 整块贴图判定规则（#65）

主线程把图层压成判定事实（可见性、节点类型、混合模式、蒙版标记、填充类型、效果类型、是否不透明背景、子树节点数），判定本身是纯函数（`src/flat.ts`），可逐条核对：

**一、触发条件**（图层自己命中任意一条就参与判定；不可见图层不参与，也不产生多余位图）

1. 混合模式不是 `PASS_THROUGH`／`NORMAL`；原因写「图层混合模式「X」」。
2. 是图层蒙版（`isMask`），或节点类型是布尔组合形状（`BOOLEAN_OPERATION`）；原因「图层蒙版」「布尔组合形状」。
3. 可见效果里有 `NOISE`／`TEXTURE`／`GLASS`；原因「噪点效果」「纹理效果」「玻璃效果」。
4. 可见填充里有 `PATTERN`／`VIDEO`、角度／菱形渐变、图片滤镜（`ImagePaint.filters` 非空）、图片与其它填充叠加、多张图片填充、填充自身的混合模式非普通；原因逐项写明。
5. 模糊：普通 `LAYER_BLUR`／`BACKGROUND_BLUR` **不触发**（#62 已用 `filter`／`backdrop-filter` 还原）；只有 `blurType=PROGRESSIVE`（「渐进模糊」），或模糊与混合模式叠加（「模糊与混合模式叠加」）、模糊与蒙版叠加（「模糊与蒙版叠加」）才触发。

**二、粒度（最小可完整渲染的祖先）**

6. 从问题图层的父级开始向上找，取第一个同时满足下面条件的 Frame：
   - 可见；
   - 混合模式是 `PASS_THROUGH`／`NORMAL`，且不是蒙版；
   - 没有旋转（`rotation` 绝对值 ≤ 0.001）；
   - 有不透明背景：可见纯色填充的 `opacity ≥ 0.999`，或可见渐变的 `opacity ≥ 0.999` 且全部色标 alpha ≥ 0.999。
7. 找不到这样的 Frame 就用选区帧（根）；整块位图的尺寸就是该祖先的宽高。
8. 同一个祖先被多个问题图层命中时只贴一次，原因用「；」合并、相同原因去重。

**三、设计者覆盖**（优先级高于普通触发）

9. 图层名以 `#flat` 结尾：该图层自身整块贴图，不再向上找祖先；原因写「图层名后缀 #flat 强制整块」。
10. 图层名以 `#dom` 结尾：取消该图层自己的触发并保持 DOM；被忽略的原因留在判定结果里（当前尚未写进导出报告）。
11. 路径上有 `#dom` 祖先时，问题图层不再向上越过它，改为把问题图层自身贴成位图——保证被点名的祖先仍是 DOM。
12. 同时带 `#flat` 与 `#dom` 时按 `#dom` 处理。

**四、实例规模保护**

13. 可见 `INSTANCE` 的单棵子树（含自己）节点数 > 400 时，以实例自身为整块目标，原因写「实例子树 N 个节点超过 400 阈值」；恰好 400 不触发。
14. 实例已经整块时，内部图层的触发条件合并到实例这一张位图的原因里，不再单独贴。

**五、位图与素材**

15. 位图用 `node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: 1 }, contentsOnly: false })` 导出：`contentsOnly: false` 让 Figma 连同同一区域的重叠图层（父级背景）一起导出，避免混合模式在透明位图上失真。
16. UI 线程再把位图画到 canvas 上：先用「父级链第一个可读填充色」铺满不透明底，没有就退到自身填充色，再没有才用导出稿画布底色 `#17171a`；然后画位图、重编码 PNG，超过 4096 像素时按 #63 的规则降采样。因此最终内嵌的一定是不透明 PNG。
17. 位图以 `flat:<节点 ID>` 的假 hash 混进 #63 的素材管线：与图片一样按 hash 去重、只声明一个 `--asset-NN`、元素只引用变量，行内样式不出现 base64。
18. 导出稿里的位图层是单个 `div.layer-flat`（根帧整块时是 `div.stage.stage-flat`），带 `data-flat="1"`、`data-flat-reason`，几何仍是设计稿 px；子层不再渲染。位图导出失败只记 `missingAssets`，图层与报告原因仍保留。

**六、报告**

19. 面板「整块贴图」行显示 `N 个 · 图层名…`，悬停看每个图层的原因；导出报告 `flatLayers` 是 `{name, reason}` 数组；末尾元数据同样写入 `flatLayers`，接手的人由此知道哪些元素内部不可拆。
20. 没有触发条件的界面不产生 flat 素材、不写 `data-flat`，`flatLayers` 为空数组。

## 验证

`npm test` 覆盖三条接缝，当前为 **Node 102 项 + Playwright 20 项**：

- `tests/generator.test.cjs`（生成器纯函数接缝）：单屏结构与 stage 固定尺寸、绝对定位几何与三层嵌套相对坐标、纯色填充、线性／径向渐变的 transform 与色标换算、旋转椭圆填充、描边内／外／居中与虚线 SVG、逐角圆角、裁剪、投影／内阴影／模糊、隐藏层结构、颜色变量去重、图层名 HTML 转义（含 `<script>` 注入）、顶部七段固化提示词与页面内浮层默认折叠、末尾元数据与报告计数、不可见图层的报告。
- `tests/assets.test.cjs`（生成器纯函数接缝，#63）：图片按 hash 只声明一次、元素只引用 `var(--asset-NN)`、无图片时不产生素材声明、`FILL／FIT／CROP／TILE` 四种缩放模式的换算、CROP 的平移与矩阵两种路径（含等比不拉伸断言）、FILL 90° 旋转的内层等比、TILE 按原始像素 × `scalingFactor` 平铺、超尺寸降采样写入 `downscaled`、单张缺项不中断、素材数只算真正内嵌的张数、行内样式不含 base64／data URI，以及 `planDownscale`／`mimeTypeOf`／`bytesToBase64` 三个纯函数助手。
- `tests/text.test.cjs`（生成器文本接缝，#64）：真实文本与 `data-text`、字号／行高（px、%、AUTO）／字重／字距（px、%）／水平与垂直对齐／大小写／字色变量、原文与 data-text 的 HTML 转义与换行保留、family 匹配与 `data-font-missing`、兜底字体、未引用字体不进产物、只有 Regular 时 Bold 仍按 700 渲染、字体清单写入元数据。
- `tests/flat.test.cjs`（整块贴图判定纯函数，#65）：阈值常量 400、`#flat`／`#dom` 后缀识别、混合模式／蒙版／布尔组合／噪点／纹理／玻璃／图案／视频／角度渐变／图片滤镜／填充混合模式／图片与其它填充叠加／多张图片／渐进模糊／模糊叠加各触发条件、普通模糊不触发、不可见图层不触发、最近不透明 Frame 边界与根回退、旋转 Frame 不作边界、`#flat` 强制自身、`#dom` 取消自身、`#dom` 祖先压回自身、实例 401 vs 400、实例规模优先于内部混合模式、同一祖先合并去重、祖先目标吸收后代。
- `tests/flat-export.test.cjs`（生成器整块贴图接缝，#65）：位图层 `layer-flat`／`data-flat`／`data-flat-reason`、子层不再展开、位图走 `--asset-NN` 且同一张只声明一次、未触发时无位图无标记、根帧整块写进 stage、位图缺项仍保留图层与原因、原因和图层名转义、元数据 `flatLayers`。
- `tests/fonts.test.cjs`（字体匹配纯函数，#64）：family 大小写／空白归一、style 精确匹配与 Regular 回退、兜底约定、同族 missingFonts 合并与 usedBy 图层名、字体目录为空时的降级、字符分组只含用到的字、隐藏层字符也计入、样式名 → 字重／斜体。
- `tests/subset.test.cjs`（子集化，真实字体，#64）：子集只含用到的字符、补回 cmap 后能重新解析、体积远小于整包、缺字不中断、`.ttc` 按 PostScript 选面、空文本仍产出可解析字体；本机没有 `C:\Windows\Fonts\simhei.ttf`／`simsun.ttc` 时相应用例 skip。
- `tests/font-runtime.test.cjs`（UI 字体运行时，#64）：损坏字体包 JSON 退化为空包、按本屏字符分组子集化、未匹配字族归到兜底、单字面失败只记录不中断。
- `tests/build.test.cjs`（构建接缝，#64）：`fonts/` 进 `.gitignore` 且仓库无字体文件、字体目录为空仍构建成功且注入空字体包、构建日志打印 family 与体积、字体字节打进 UI 产物、超过体积上限构建失败并指出字体文件。
- `tests/plugin.test.cjs`（主线程接缝）：用 `node:vm` 加载 `dist/code-v1.js` + 伪造 `figma`，通过 `figma.ui.onmessage` 驱动；覆盖 `figma.showUI` 以 360 × 620 打开、空选／多选／Group／普通图层四种非法选区、合法选区的快照与导出上下文回包、渐变／描边／逐角圆角／效果／旋转／裁剪字段进入可序列化快照、文本原文与排版进入 `text` 快照（含混合样式取第一段），以及「导出只读画布」——图层属性 setter、`setPluginData`、`appendChild`、`remove`、`resize` 全被记录，断言一次都没被调用。新增图片部分（#63）：按 hash 去重取字节、消息顺序（快照 → 素材批次 → `assets-done`）、素材多时分批、单张取字节失败／素材不存在／字节为空只记缺项且快照照常、快照带 `imageTransform`／`imageScalingFactor`／`imageRotation`。新增整块贴图部分（#65）：混合模式命中最近不透明 Frame 后快照收成 `FLAT` 节点、`exportAsync` 设置（PNG／1x／`contentsOnly:false`）、素材带 `flat:true` 与父级合成底色、`#flat` 强制与 `#dom` 取消、401 节点实例整块且子树不展开、位图导出失败只记缺项、选区帧自身整块、不可见图层不触发。
- `tests/browser/export.spec.cjs`（产物接缝）：Playwright 打开真实生成的 HTML 文件，断言加载过程无任何 http(s) 请求、单屏与 `data-layer`／`data-node-id`、缩放与 1:1、浮层开关、元数据解析；保真夹具在 Chromium 里核对渐变、投影、旋转矩阵、逐角圆角、裁剪后的命中测试、三层嵌套坐标、虚线间隔、隐藏层与颜色变量只声明一次；面板部分在 360 × 620 视口里断言四种非法选区都不出现下载入口，合法选区导出后能**真实下载**文件且内容与生成器输出逐字节一致，并显示「未放置字体」。
- `tests/browser/assets.spec.cjs`（产物接缝，#63）：用真实可解码的 PNG 生成导出稿，在 Chromium 里断言 data URI 只出现在样式表、两张素材只声明两次、四个图层的 `background-size`／`background-position`／`background-repeat` 与设计稿语义一致（含 CROP 的 64×32 等比与 TILE 的 32×16）、data URI 能解码出正确像素尺寸、图层几何不被图片填充改变；面板部分真实回传图片字节，断言下载稿里小图字节级原样内嵌、4200×8 的图片被降采样成 4096×8（读 PNG IHDR 验证）并显示在报告里、缺项时面板显示缺图且导出稿不含素材声明。
- `tests/browser/text.spec.cjs`（文本与字体产物接缝，#64）：Chromium 里文本可选中复制、字号／行高／字重／字距／对齐／字色与设计稿一致、`data-text` 保留；子集字体真的加载并渲染真实字形（Canvas 度量与 fontkit advance 对照）；兜底字体渲染并标出原字族名；面板在字体目录为空时的说明；把真实字体包注入构建产物后，面板导出会按本屏字符子集化并内嵌字体（下载的 HTML 也能加载该字体）。
- `tests/browser/flat.spec.cjs`（整块贴图产物接缝，#65）：Chromium 里位图层带 `layer-flat`／`data-flat`／`data-flat-reason`、几何仍为设计稿尺寸、子层不展开、data URI 只在样式表、元数据 `flatLayers` 可解析；面板收到一张全透明 PNG 的整块位图后，下载稿里内嵌的是重编码后的不透明 PNG（逐像素最小 alpha 255、左上角等于父级底色 `#336699`），报告显示「1 个 · 叠加面板」；没有整块贴图时报告行隐藏。
- `tests/manifest.test.cjs`：清单 `id`／`name`／`api`／`documentAccess`／`editorType`／`networkAccess`，以及 `main`／`ui` 指向存在的缓存破坏产物。

实际执行的命令、通过数与未验证项见[验证记录](VALIDATION.md)。

## 未验证项与遗留风险

- **没有在真实 Figma 客户端验收**：本轮只验证了主线程替身（`node:vm` + 伪造 `figma`）与 Chromium 里的构建产物。以下都没有在客户端核对：导入后能否打开面板、真实选区里 `type` 的判定（Frame／Group／组件实例）、真实 Frame 子树的遍历（auto-layout、实例展开、嵌套 Group）、真实 `TextNode` 的 `fontName`／混合样式行为、真实混合模式／蒙版／噪点图层的 `blendMode`／`isMask`／效果读取、`node.exportAsync` 在真实节点上的返回尺寸与 `contentsOnly:false` 的实际合成范围、`showUI` 360 × 620 的实际观感、下载按钮在 Figma iframe 里触发的保存对话框，以及真实 Figma 沙箱里注入大字体包 UI 的加载耗时。
- **观感一致度**：渐变、圆角、投影、旋转、虚线与文本排版的数值换算都有单测和 Chromium 断言，但没有与真实 Figma 设计稿做并排像素比对；混合模式、模糊和背景模糊的实际观感也没有人工核对。
- **整块贴图的真实行为**：`contentsOnly:false` 是否真的只并入父级背景、会不会连同一区域的上层兄弟一起导出，没有在真实 Figma 里验证；界外阴影／外扩描边是否需要 `useAbsoluteBounds`、旋转节点被强制 `#flat` 时 `exportAsync` 的位图朝向、隐藏父级下的可见子层、遮罩图层的导出结果、导出 PNG 的实际 alpha 分布都没有核对。位图尺寸与快照宽高是否始终一致（Figma 对旋转／效果外扩的裁剪规则）也未验证。
- **整块贴图的判定边界**：蒙版只按 `isMask`／布尔组合识别，形状裁切（用裁切几何做的多重遮罩）与「填充组合」只覆盖了列出的几类；更多无法用 CSS 表达的填充组合可能仍然漏判。判定规则对 `#dom` 祖先、实例规模保护与 `#flat` 的优先级已写进 README，但没有真实稿可以验证这些组合的视觉结果。
- **整块贴图的体积与性能**：整帧或大面板整块贴图会让 HTML 体积接近一张整屏 PNG 的 1.33 倍；大位图在 UI 线程解码、合成、重编码的耗时与内存峰值没有压测，超过 4096 像素的降采样路径只按 #63 的逻辑推理过。
- **auto-layout 与嵌套坐标**：子图层坐标取 `node.x`／`node.y`（相对父图层）。auto-layout Frame 内的最终坐标理应一致，但没有在真实稿上比对过。
- **旋转图层的 x／y 语义**：按图元左上角为原点、`x／y` 为未旋转时的相对位置处理；没有在真实旋转稿上核对 `relativeTransform` 是否有额外位移。
- **渐变的边界情况**：CSS 色标位置允许超出 0–100%，但把 Figma 的极端 transform（强烈剪切、负缩放、色标越界）导出后没有逐像素比对；角度／菱形渐变已在 #65 改走整块贴图，不再依赖首色标兜底（位图导出失败时该层会留空并记缺项）。
- **描边的边界情况**：逐边不同线宽取平均值；渐变描边不还原；自身 `clipsContent` 的层如果又有外扩虚线描边，SVG 外扩部分会被这层自己的 `overflow: hidden` 裁掉（实线用 `box-shadow` 不受影响）。
- **模糊与效果**：图层模糊用 CSS `filter`、背景模糊用 `backdrop-filter`，与 Figma 的半径量级按经验对齐，没有做像素级核对；噪点／纹理／玻璃效果与混合模式不再尝试用 CSS 还原，已改走整块贴图（#65），但整块位图与设计稿的观感同样没有做像素级比对。
- **图片与真实设计稿的一致度**：图片的四种缩放模式、去重、降采样与缺项都有数值断言和 Chromium 断言，但没有与真实 Figma 设计稿并排比对；CROP 的公式（`imageTransform` 把图层归一化坐标映射到图片归一化坐标）依据公开的第三方实测实现推导，**没有在真实客户端核对**译文的裁切位置。
- **图片的边界情况**：`TILE` 的 `scalingFactor` 缺省按 1 处理（Figma 面板内通常写入具体倍数），平铺起点固定为左上角，没有与真实稿核对；`rotation` 按 Figma 的逆时针正值约定换算成 `rotate(-r)`，90° 档位的结果同样未在客户端核对；`TILE` 的旋转是把整块平铺层绕中心旋转的近似。图片的 `filters`（曝光／对比度等）、填充不透明度与图片填充自身的混合模式不逐层还原；同一图层多张图片填充、图片与其它填充叠加已在 #65 改为整块贴图，但位图观感没有与设计稿并排核对。
- **文本排版观感**：字号、行高、字距、对齐与字色有单测和 Chromium 断言，但没有与真实 Figma 设计稿逐像素比对；Figma 的文本自动换行、字符间距/字偶距微调与 CSS 的差异未核对。字重方面，字体包里只有 Regular 时 Bold 由浏览器合成粗体，未与 Figma 的真实 Bold 字面比对；垂直对齐用 flex 实现，与 Figma 基线的细微差异未核对。
- **字体的边界情况**：只支持 TrueType 轮廓（glyf）的 `.ttf`／`.ttc` 子集化，CFF/OTF 在构建期跳过；`.woff`／`.woff2` 与可变字体、彩色字体没有实测。`.ttc` 按 PostScript 名选面，`simsun.ttc` 的子集函数已验证，但 `msyh.ttc` 等多字面集合没有走完整 UI 链路。字体里没有字形的字符（emoji、生僻字）会被跳过并交给浏览器逐字回退，实际回退结果未逐字核对。
- **字体包体积与内存**：本机实测 9.29MB 的 SimHei 构建后插件产物 13.25MB、UI 解析并子集化约 1 秒；40MB 上限拦截有构建测试，但没有用接近上限的多套中文字体压测内存与 Figma UI 加载耗时。
- **体积**：图片按原始字节内嵌，base64 相对原始字节膨胀约 1.33 倍；未实测「整屏都是大图」时的 HTML 体积、UI 线程降采样的耗时与内存峰值，也未实测 Figma 插件消息的实际上限（单批按 2MB / 16 张切分只是保守取值）。
- **导出报告的完整性标记**：`flatLayers` 从 #65 起记录每个被整块贴图的图层与原因，`missingFonts`、`downscaled`、`missingAssets` 也有真实内容；但 `skippedLayers` 仍恒为空，#dom 覆盖与「这次是完整导出还是有缺项」还没有单独字段，只能人工判断。
- **字体授权**：字体文件内嵌等于对外分发字体子集，商用字体可能有授权限制；插件不加拦截，由使用者判断。
- **字体不入库的副作用**：别人 clone 仓库后必须自己往 `fonts/` 放字体才能导出带字体的 HTML；没有字体时导出会用系统字体名渲染，报告会列出未匹配字族。
