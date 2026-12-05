# 选区导出 HTML 插件

独立的 Figma 开发插件：选中**恰好一个 Frame**，在面板点「导出」，得到一个**单文件自包含 HTML**，双击即可打开、无需联网、无需本地服务器。导出稿有固定设计尺寸的 stage、等比缩放居中、可在 1:1 与适应窗口之间切换、顶部固化提示词、页面内默认折叠的中文说明浮层，以及文件末尾的 JSON 元数据。

本插件从 #60 起步：只还原**几何、图层名与纯色填充**。渐变、描边、圆角、阴影、旋转、裁剪与隐藏层显示控制留给 [#62](https://github.com/leiyihai/MyFigma/issues/62)，图片素材与字体内嵌留给 [#64](https://github.com/leiyihai/MyFigma/issues/64)。规格见[选区导出 HTML 规格 #59](https://github.com/leiyihai/MyFigma/issues/59)，本票为[骨架与最小单文件导出 #60](https://github.com/leiyihai/MyFigma/issues/60)。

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
6. 每个图层元素都带 `data-layer`（Figma 图层名）与 `data-node-id`（Figma 节点 ID），位置与尺寸是写死的 px，可对着设计稿逐个定位。
7. 导出不修改 Figma 文件：不写 plugin data、不创建或修改任何对象、不改选区。可以反复导出。

## 当前能力与边界

- **导出单位**：选区必须恰好是一个 Frame。空选、多选、Group、组件／实例／普通图层都以同一句「请只选一个 Frame」停止，不产出文件。
- **结构（多屏已预留）**：一屏一个 `section.screen`，`data-screen-index="1"`；屏切换器只在存在多屏时渲染，当前只产出一屏。每个 screen 里是一个 stage，宽高等于 Frame 尺寸。
- **stage 与缩放**：stage 的几何写死在行内样式里，`--design-width`／`--design-height` 记录这一屏的设计尺寸；外层按窗口等比缩放（`Math.min` 取两边比例，不设上限）并居中，1:1 时恢复真实像素、超出窗口可滚动。
- **图层**：按几何渲染成绝对定位 `div`，坐标相对父图层；`position／left／top／width／height` 全部写死 px，刻意不用流式布局。
- **填充**：只渲染第一个可见**纯色**填充（含填充自身透明度，`rgba()`／`rgb()`）。图片填充只把 `imageHash` 与 `imageScaleMode` 带进快照、不渲染；渐变与其它填充类型忽略。这些属于 #62／#64。
- **范围外（后续票）**：渐变、描边、圆角、阴影、旋转、裁剪／蒙版、隐藏层的显示控制、整块贴图判定、图片素材内嵌、真实文本与字体子集化、报告里的整块贴图／降采样／未匹配字族清单、「复制提示词」按钮。
- **隐藏层**：不可见图层不进 HTML，但会记入导出报告的 `hiddenLayers`。
- **图层数口径**：等于带 `data-node-id` 的元素数，**含选区帧本身**（面板摘要与元数据用同一口径）。
- **固化提示词**：七段中文说明写两处——HTML 顶部注释（给 AI）与页面内浮层（给人），内容同源；版本号 `v1` 同时写进元数据。改文案必须升版本号，否则旧文件无法追溯。
- **元数据**：文件末尾的 `<script type="application/json" id="export-metadata">` 记录 `schemaVersion`、`promptVersion`、源文件显示名、页面名、Frame 名称与尺寸、导出时间、图层数；**不含 Figma URL**（对拿到文件的人是死链）。JSON 里的 `<` 转义为 `\u003c`，不会提前闭合标签。
- **自包含**：无 CDN、无外链字体、无远程图片、无任何网络请求；HTML 内脚本只做三件事——适应窗口、1:1 切换、说明浮层开关（浮层默认折叠，用 `aria-expanded` 表达展开状态）。
- **转义**：图层名、页面名、Frame 名都是用户内容，拼进属性前一律 HTML 转义；说明浮层的正文也走同一套转义，不存在 `innerHTML` 直拼未转义内容。
- **线程分工**：主线程只读 Figma 并产出可序列化快照（`NodeSnapshot`）；HTML 拼装、提示词、元数据与报告在 UI 线程的纯函数生成器里完成，因此可在 Node 直接单测。

## 验证

`npm test` 覆盖三条接缝：

- `tests/generator.test.cjs`（生成器纯函数接缝）：单屏结构与 stage 固定尺寸、绝对定位几何（含子图层相对坐标）、纯色填充与半透明填充、图层名 HTML 转义（含 `<script>` 注入）、顶部七段固化提示词与页面内浮层默认折叠、末尾元数据（源文件／页面／Frame／导出时间／图层数、无 Figma 链接）与报告计数、不可见图层的报告。
- `tests/plugin.test.cjs`（主线程接缝）：用 `node:vm` 加载 `dist/code-v1.js` + 伪造 `figma`，通过 `figma.ui.onmessage` 驱动；覆盖 `figma.showUI` 以 360 × 620 打开、空选／多选／Group／普通图层四种非法选区、合法选区的快照与导出上下文回包，以及「导出只读画布」——图层属性 setter、`setPluginData`、`appendChild`、`remove`、`resize` 全被记录，断言一次都没被调用。
- `tests/browser/export.spec.cjs`（产物接缝）：Playwright 打开真实生成的 HTML 文件，断言加载过程无任何 http(s) 请求、单屏与 `data-layer`／`data-node-id`、默认缩放下等比且居中、1:1 与适应窗口往返、浮层默认折叠可展开可收起、元数据能在浏览器里解析；面板部分在 360 × 620 视口里断言四种非法选区都不出现下载入口，合法选区导出后能**真实下载**文件且内容与生成器输出逐字节一致。
- `tests/manifest.test.cjs`：清单 `id`／`name`／`api`／`documentAccess`／`editorType`／`networkAccess`，以及 `main`／`ui` 指向存在的缓存破坏产物。

实际执行的命令、通过数与未验证项见[验证记录](VALIDATION.md)。

## 未验证项与遗留风险

- **没有在真实 Figma 客户端验收**：本轮只验证了主线程替身（`node:vm` + 伪造 `figma`）与 Chromium 里的构建产物。以下都没有在客户端核对：导入后能否打开面板、真实选区里 `type` 的判定（Frame／Group／组件实例）、真实 Frame 子树的遍历（auto-layout、实例展开、嵌套 Group）、`showUI` 360 × 620 的实际观感、下载按钮在 Figma iframe 里触发的保存对话框。
- **auto-layout 与嵌套坐标**：子图层坐标取 `node.x`／`node.y`（相对父图层）。auto-layout Frame 内的最终坐标理应一致，但没有在真实稿上比对过。
- **旋转与翻转**：本票不处理旋转，旋转图层的 `x`／`y` 与视觉位置可能不一致（属于 #62）。
- **文本与图片**：文本图层只渲染成同尺寸的空 `div`（不写文字、不带字体）；图片填充只带 hash 不渲染。两者都要等 #64。
- **规模**：未实测上万个节点的 Frame；快照是一次性 `postMessage`，没有分批，超大设计稿的消息体积与耗时未知。
- **导出报告的完整性标记**：本票报告字段齐全但只用得上 `screens／layers／assets／bytes／hiddenLayers`；`flatLayers／downscaled／missingFonts／skippedLayers` 恒为空，等后续票填充。「这次是完整导出还是有缺项」的判定也还没有入口。
- **字体授权**：字体文件内嵌等于对外分发字体子集，商用字体可能有授权限制（#64 起才有内嵌；本票不涉及）。
