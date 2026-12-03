# 图片抠图插件

独立的 Figma 开发插件，用于单张特效抠图：直接选中一个图片填充图层，选择黑底或白底，插件处理该图层引用的**整张源图**，在原图右侧生成同像素尺寸的透明图片图层。不依赖抠图助手、图集导入器或 Power-Slice，也不需要联网。

规格见[图片抠图规格 #47](https://github.com/leiyihai/MyFigma/issues/47)，本次实现范围为[单张特效抠图 #48](https://github.com/leiyihai/MyFigma/issues/48)。

## 独立构建与导入

构建与测试依赖工具箱共享的 `tools/figma-tools/node_modules`（本插件目录不单独安装依赖）：

```sh
node build.mjs
node ../node_modules/typescript/bin/tsc --noEmit
node --test tests/*.test.cjs
node ../node_modules/playwright/cli.js test
```

`build.mjs` 用 esbuild 打包 `code.ts` 为 `dist/code.js`，把 `../packages/image-matting` 的纯函数打成 IIFE 注入 `ui.html` 的 `<!--__MATTING_CORE__-->` 占位符，并生成带缓存破坏后缀的 `dist/code-v1.js` 与 `dist/ui-v1.html`。

Figma 桌面端通过「开发插件 → 导入」选择本目录的 **`manifest.json`**；其中 `main`／`ui` 指向构建后的 `dist/code-v1.js` 与 `dist/ui-v1.html`，因此必须先构建。manifest 固定 `id: "figma-project-assets-image-matting"`，`networkAccess.allowedDomains` 为 `["none"]`。

Figma 可能按 `main`／`ui` 路径缓存旧 bundle：更新构建产物后请重新导入 `manifest.json`，必要时移除该开发插件或重启 Figma。

## 使用

1. 在画布上**直接选中**一个只有一张可见图片填充的图片图层；不要选中组、Frame、组件或实例（插件不会进入它们内部查找图片）。
2. 面板显示所选图片预览、图层名与「源图 宽 × 高 · 图层 宽 × 高」。
3. 点击「去黑底」或「去白底」。面板依次显示准备、处理、完成状态。
4. 完成后插件在当前页、原图右侧 40px 处新建矩形图层：
   - 名称：`原图层名 特效抠图（黑底）` 或 `原图层名 特效抠图（白底）`；
   - 宽高等于**源图像素尺寸**（例如源图 `1280 × 720`、画布图层 `472 × 606`，结果仍是 `1280 × 720`）；
   - 图片填充为 `FILL`，内容是新生成的透明 PNG；
   - 自动选中并滚动到视图。
5. 原图、原图所在容器和已有结果都不修改，也不使用系统剪贴板。

## 当前能力与边界

- **只处理单张**：多选、非图片图层、容器、多个可见填充、遮罩、读不到原图时，面板给出中文说明，不创建结果。
- **整张源图**：输入取自 `fill.imageHash → figma.getImageByHash → getBytesAsync`，不是画布可见区域；结果不继承原容器的裁剪、自动布局或图层变形。
- **结果落在当前页根层**：不进入原图层容器，因此不受其 clipping／auto-layout 影响。
- **页面守卫**：点击操作时记录起始页；`currentpagechange` 后本批不再写入（晚到结果会被拒绝并说明原因），已生成结果保留。
- **算法**：RGBA8 直通（非预乘）。黑底 `alpha = max(r,g,b)`、颜色 `c / alpha`；白底 `alpha = 1 - min(r,g,b)`、颜色 `(c - (1 - alpha)) / alpha`。alpha 阈值严格 `> 1/255`，等于 1/255 时颜色置 0。输入 alpha 全为 255 时忽略它并按底色重估，否则逐像素沿用输入 alpha。中间量按 float32 计算，量化使用 round-half-to-even（与 numpy `np.round` 一致）。
- **未实现（后续票）**：批量、自动判底、去边、重建 Alpha、智能抠图。核心选项对象已预留这些字段；当前传入非 0 去边或 `rebuildAlpha: true` 会明确报错，不会静默忽略。

## 验证

```sh
node build.mjs
node ../node_modules/typescript/bin/tsc --noEmit
node --test tests/*.test.cjs
node ../node_modules/playwright/cli.js test
```

- `tests/plugin.test.cjs`：用 `vm` 加载构建后的主线程产物，在 Figma API 替身边界从 `figma.ui.onmessage` 驱动，覆盖选区读取、空选区、容器／多填充／不可读、创建图层的名称／尺寸／页面坐标位置、原图不变、切页后不写入、过期 token、尺寸不一致。
- `tests/browser/ui.spec.cjs`：Playwright 用 `https://www.figma.com` 伪造宿主 + bridge iframe + 插件 UI 的三层嵌套拓扑，加载构建后的 `ui-v1.html`，用真实 Canvas/WebGL 解码、真实 PNG 编码验证「解码 → 处理 → 回传 PNG」以及按钮与状态文案；另覆盖陌生来源被忽略和不支持选区的提示。
- 纯算法由 `packages/image-matting` 的 Node 测试覆盖（固定小样期望值独立于实现手算），浏览器测试不替代算法测试。

## 未验证项与遗留风险

- **真实 Figma 桌面端未验收**：本次没有导入真实客户端、没有点击真实按钮、没有读回真实节点或导出像素。现有证据只有 Figma API 替身与浏览器构建产物，不能声称真实 Figma 已验收。
- **与 ArtistToolkit Rust/Python 的位级一致性范围**：核心按 float32 + ties-even 复刻公式，固定小样与 numpy 参考实现一致；但没有运行 Rust 录制用例（291 条），理论上仍可能存在 ±1 LSB 差异，不能声称全量位级一致。
- **浏览器色彩管理**：解码使用 `createImageBitmap(..., { premultiplyAlpha: 'none' })` 并以 WebGL 直读、`bitmaprenderer` 直写，规避预乘舍入；但浏览器 ICC/sRGB 色彩转换对源图字节的影响未实测，若需严格复现应固定画布色彩空间。
- **真实大图与传输**：未实测 1280×720 以上图片的 `postMessage` 大字节数组开销、内存峰值与处理耗时。
- **主线程只做字节搬运**：不校验 PNG 内容本身，只校验尺寸与字节非空；异常像素由核心与浏览器编码边界兜底。
