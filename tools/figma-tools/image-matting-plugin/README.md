# 图片抠图插件

独立的 Figma 开发插件，用于单张特效抠图：直接选中一个图片填充图层，选择自动判断、黑底或白底，可调去边强度并选择是否重建 Alpha；插件处理该图层引用的**整张源图**，在原图右侧生成同像素尺寸的透明图片图层。不依赖抠图助手、图集导入器或 Power-Slice，也不需要联网。

规格见[图片抠图规格 #47](https://github.com/leiyihai/MyFigma/issues/47)，已实现范围为[单张特效抠图 #48](https://github.com/leiyihai/MyFigma/issues/48)与[自动判底、去边与重建 Alpha #49](https://github.com/leiyihai/MyFigma/issues/49)。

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
3. 在「背景模式」中选择并立即运行：默认的**自动判断**（按四边亮度判黑底／白底）、**去黑底**或**去白底**。同一组选项作用于本次运行：
   - **去边强度**：`0`（关闭）到 `1`，默认 `0`；非零时清理半透明边缘的底色混色，不改变 Alpha。
   - **重建 Alpha**：默认关闭，沿用输入自带的 Alpha 参与颜色反解；勾选后忽略输入 Alpha，按底色重新计算并同步反解颜色。
4. 面板依次显示准备、处理、完成状态。自动判断无法确定底色时，该项失败并提示改选黑底或白底；改选手动模式后可对同一选区重试，不会生成猜测结果。
5. 完成后插件在当前页、原图右侧 40px 处新建矩形图层：
   - 名称：`原图层名 特效抠图（黑底）`、`（白底）` 或自动模式的 `（自动判断·黑底）`／`（自动判断·白底）`；
   - 宽高等于**源图像素尺寸**（例如源图 `1280 × 720`、画布图层 `472 × 606`，结果仍是 `1280 × 720`）；
   - 图片填充为 `FILL`，内容是新生成的透明 PNG；
   - 自动选中并滚动到视图。
6. 原图、原图所在容器和已有结果都不修改，也不使用系统剪贴板。

## 当前能力与边界

- **只处理单张**：多选、非图片图层、容器、多个可见填充、遮罩、读不到原图时，面板给出中文说明，不创建结果。
- **整张源图**：输入取自 `fill.imageHash → figma.getImageByHash → getBytesAsync`，不是画布可见区域；结果不继承原容器的裁剪、自动布局或图层变形。
- **结果落在当前页根层**：不进入原图层容器，因此不受其 clipping／auto-layout 影响。
- **页面守卫**：点击操作时记录起始页；`currentpagechange` 后本批不再写入（晚到结果会被拒绝并说明原因），已生成结果保留。
- **自动判底**：上下各 5 行、左右各 5 列（角像素重复采样）的 RGB float32 均值，`< 32/255` 黑底、`> 223/255` 白底，其余判不出来；不猜底色、不产出结果。
- **算法**：RGBA8 直通（非预乘）。黑底 `alpha = max(r,g,b)`、颜色 `c / alpha`；白底 `alpha = 1 - min(r,g,b)`、颜色 `(c - (1 - alpha)) / alpha`。alpha 阈值严格 `> 1/255`，等于 1/255 时颜色置 0。输入 alpha 全为 255 时忽略它并按底色重估，否则逐像素沿用输入 alpha；开启重建 Alpha 时无条件按底色重算。去边对 `0.02 < alpha < 0.98` 的像素做 3×3 alpha 加权颜色平均并按强度混合，不修改 Alpha。中间量按 float32 计算，量化使用 round-half-to-even（与 numpy `np.round` 一致）。
- **未实现（后续票）**：批量、智能抠图。

## 验证

```sh
node build.mjs
node ../node_modules/typescript/bin/tsc --noEmit
node --test tests/*.test.cjs
node ../node_modules/playwright/cli.js test
```

- `tests/plugin.test.cjs`：用 `vm` 加载构建后的主线程产物，在 Figma API 替身边界从 `figma.ui.onmessage` 驱动，覆盖选区读取、空选区、容器／多填充／不可读、创建图层的名称／尺寸／页面坐标位置、原图不变、切页后不写入、过期 token、尺寸不一致、自动模式与去边／重建 Alpha 选项透传、自动判底失败不建图层及手动重试。
- `tests/browser/ui.spec.cjs`：Playwright 用 `https://www.figma.com` 伪造宿主 + bridge iframe + 插件 UI 的三层嵌套拓扑，加载构建后的 `ui-v1.html`，用真实 Canvas/WebGL 解码、真实 PNG 编码验证「解码 → 自动判底／去边／重建 Alpha → 回传 PNG」、选项控件默认值与请求内容、自动判底失败后的手动重试，以及按钮与状态文案；另覆盖陌生来源被忽略和不支持选区的提示。
- 纯算法由 `packages/image-matting` 的 Node 测试覆盖（固定小样期望值来自 ArtistToolkit 参考实现），浏览器测试不替代算法测试。

## 未验证项与遗留风险

- **真实 Figma 桌面端未验收**：本次没有导入真实客户端、没有点击真实按钮、没有读回真实节点或导出像素。现有证据只有 Figma API 替身与浏览器构建产物，不能声称真实 Figma 已验收。
- **与 ArtistToolkit Rust/Python 的位级一致性范围**：核心按 float32 + ties-even 复刻公式，固定小样与 numpy 参考实现一致；自动判底的均值按逐像素 float32 累加，numpy 使用成对求和，极端混合色下可能有 ±1 ULP 差异。没有运行 Rust 录制用例（291 条），理论上仍可能存在 ±1 LSB 差异，不能声称全量位级一致。
- **浏览器色彩管理**：解码使用 `createImageBitmap(..., { premultiplyAlpha: 'none' })` 并以 WebGL 直读、`bitmaprenderer` 直写，规避预乘舍入；但浏览器 ICC/sRGB 色彩转换对源图字节的影响未实测，若需严格复现应固定画布色彩空间。
- **真实大图与传输**：未实测 1280×720 以上图片的 `postMessage` 大字节数组开销、内存峰值与处理耗时；去边为逐像素 3×3 遍历，大图耗时未实测。
- **主线程只做字节搬运**：不校验 PNG 内容本身，只校验尺寸与字节非空；异常像素由核心与浏览器编码边界兜底。
