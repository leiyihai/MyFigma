# 图片抠图核心（`@myfigma/image-matting`）

图片抠图的纯像素核心，包含四种处理能力，输入、输出都是直通（非预乘）RGBA8，行优先，长度等于 `width * height * 4`：

- **特效抠图（UnMult）**：按黑底／白底反解透明度与前景色，入口 `estimateBackground`、`unmultRGBA`。
- **白底抠图（泛洪保洞，`#54`）**：从图片边框泛洪判定白底背景，用距离场生成软边并反解颜色，被围住的内部白色保留，入口 `estimateWhiteBackground`、`cutoutWhiteBackground`；`isUniformWhiteBackground` 判断合图边框能否按均匀白底处理。
- **图标拆分（`#55`）**：对已抠底的图标合图做连通域与白缝拆分，并按内容外接框裁出原始像素，入口 `segmentIconMontage`、`cropIcon`。
- **手动裁切（`#74`）**：按四条整数像素边距复制保留区，默认输出保留区尺寸，或保持原尺寸并只把框外 Alpha 清零；入口 `validateCropMargins`、`cropToMargins`。

模块不依赖 DOM、Canvas 或 Figma，也不做文件 IO；插件 UI 只负责解码和编码。

## API

```ts
import { estimateBackground, unmultRGBA } from '@myfigma/image-matting';

const background = estimateBackground(data, width, height);
// 'black' | 'white' | 'unknown'；unknown 时应让设计者改选黑底或白底。

const output: Uint8ClampedArray = unmultRGBA(data, width, height, {
  mode: 'black' | 'white',
  defringeStrength?: number, // 默认 0（关闭），计算时夹到 0..1
  rebuildAlpha?: boolean     // 默认 false，沿用输入 Alpha 的反解规则
});
```

```ts
import { cutoutWhiteBackground, estimateWhiteBackground, isUniformWhiteBackground } from '@myfigma/image-matting';

const background = estimateWhiteBackground(data, width, height);
// { r, g, b }：最外 3px 环丢弃最暗 25%、再按容差做两轮内点重估后的均值。

const uniform: boolean = isUniformWhiteBackground(data, width, height);
// 边框是否像均匀白底；false 时图标拆分不进入抠图，直接按失败处理。

const output: Uint8ClampedArray = cutoutWhiteBackground(data, width, height);
// 与输入同尺寸的直通 RGBA8；背景透明、边缘 0–1 软过渡、内部白色保留。
```

```ts
import { cropIcon, segmentIconMontage } from '@myfigma/image-matting';

const boxes = segmentIconMontage(data, width, height);
// 已抠底合图的图标外接框，按视觉行优先排序；拆不出时为空数组。
// { x, y, width, height } 均为源图像素，右下边界是开区间。

const icon = cropIcon(data, width, height, boxes[0]);
// { width, height, data }：只复制框内原始像素，不缩放、不统一尺寸。
```

```ts
import { cropToMargins, validateCropMargins } from '@myfigma/image-matting';

const margins = { left: 10, right: 20, top: 5, bottom: 5 };
validateCropMargins(margins, width, height);
// 四条边必须是非负整数，保留区至少 1 × 1；否则抛 RangeError。

const cropped = cropToMargins(data, width, height, margins);
// { width, height, data, offsetX, offsetY }：默认只输出保留区，偏移是左上角。

const kept = cropToMargins(data, width, height, margins, true);
// 保持原尺寸与坐标；框内像素及透明度不变，框外 Alpha 归零。
```

- `estimateBackground`：按 ArtistToolkit 的规则采样上、下各 5 行与左、右各 5 列（角像素重复采样），取 RGB 全通道 float32 均值：`< 32/255` 为黑底、`> 223/255` 为白底，其余 `unknown`。图片小于 5px 时行／列带会覆盖整张图；Alpha 不参与判底。
- `unmultRGBA` 的 `mode` 只接受确定底色 `'black'`／`'white'`；`'auto'` 在调用前由 `estimateBackground` 解析。其他值抛出 `RangeError`。
- `estimateWhiteBackground`：采样最外 3px 环（宽高不足时自动收窄，至少 1px），按亮度丢弃最暗的 25%，再按 {@link WHITE_BG_TOLERANCE} 做两轮内点重估（只用离当前均值不超过容差的环像素重算），最后四舍五入。两轮重估是为了压掉最外 1px 深色导出边框对均值的拉低。它只返回背景色，不做「是不是白底」的判断，也不猜底色。
- `cutoutWhiteBackground`：没有选项，固定使用产品常量 `WHITE_BG_RING_WIDTH = 3`、`WHITE_BG_TOLERANCE = 24`、`WHITE_BG_ERODE = 1`、`WHITE_BG_SOFTNESS = 1.2`、`WHITE_BG_ALPHA_FLOOR = 0.15`。
- `isUniformWhiteBackground`：与背景估计使用同一条 3px 环比与去暗规则；剩余环像素逐通道均值 `≥ 223` 且与均值的逐通道差 `≤ 24` 时返回 `true`。它不抠图，也不保证抠图后没有残留。
- `segmentIconMontage`：只做连通域、白缝与排序，输入应为已抠底图片；返回按行优先排序的内容外接框。拆不出任何块时返回空数组，由调用方按「疑似白缝不足」处理。
- `cropIcon`：按外接框复制原始像素；框必须是图片范围内的正整数区域，否则抛出 `RangeError`。
- `cropToMargins`：只复制保留区像素，不重采样、不按内容包围盒自动裁边；`keepFullSize` 为 `true` 时保持原尺寸，只把框外 Alpha 清零（颜色字节不动）。保留区全透明也照常输出。非法边距抛 `RangeError`。
- 尺寸必须为正整数，`data.length` 必须等于 `width * height * 4`。
- `defringeStrength` 必须为有限数；`rebuildAlpha` 必须为布尔或省略。
- 返回与输入同长度的 `Uint8ClampedArray`。

## 算法契约

数值域为 `uint8 / 255`，中间量按 **float32** 计算（`Math.fround` 模拟），量化使用 **round-half-to-even**（与 numpy `np.round` 一致），不使用 `Math.round`。

| 模式 | alpha | 颜色（`alpha > 1/255`） | 颜色（`alpha <= 1/255`） |
| --- | --- | --- | --- |
| 黑底 | `clamp01(max(r, g, b))` | `clamp01(c / alpha)` | `0` |
| 白底 | `clamp01(1 - min(r, g, b))` | `clamp01((c - (1 - alpha)) / alpha)` | `0` |

- alpha 阈值是模块常量 `UNMULT_EPSILON = 1 / 255`，比较使用严格大于；因此 alpha 字节为 1 的像素颜色会被丢弃，输出 `(0, 0, 0, 1)`。
- 输入 alpha 全图都 `>= 0.999`（即全部为 255）时忽略输入 alpha，按底色重估；只要有一个像素小于它（例如 254），整图沿用输入 alpha。
- `rebuildAlpha: true` 时无条件忽略输入 alpha，按底色重算 alpha，并用同一 alpha 反解颜色（不改变公式和量化方式）。
- `defringeStrength > 0` 时，对 `0.02 < alpha < 0.98` 的像素在反解后的颜色上做 3×3 alpha 加权邻域平均（含中心像素，边界复制边缘像素），按强度混合；**不修改 alpha**，强度为 0 时原样返回颜色。邻域权重就是邻域 alpha，累加顺序与 ArtistToolkit 一致。
- 输出 alpha 就是参与计算的 alpha 量化结果，不做二值化或羽化。
- 最终量化为 `clip(round(value * 255), 0, 255)`；先乘 255（float32）再舍入。

## 白底抠图算法契约

移植自 `tools/figma-tools/icon-cutout-plugin/src/core` 的自动模式，只保留白底图标需要的路径，不保留手动模式、去污染开关与置信度报告。固定常量见上文 `cutoutWhiteBackground`。

1. **背景估计**：取最外 3px 环（宽高不足时收窄到 `ceil(min(width, height) / 2)`），按亮度排序后丢弃最暗的 `floor(样本数 × 0.25)` 个像素，对剩余像素逐通道取均值；再以该均值为起点做两轮内点重估（只用离均值不超过 24 的环像素重算）。四舍五入后返回。
   - 两轮重估是给**最外 1px 深色导出边框**留的余量：它约占 3px 环的三分之一，超过「丢最暗 25%」的修剪量，只靠修剪会把估计拉暗十几到二十几个色阶，白底像素随即超出容差。
2. **背景判定**：最外 `WHITE_BG_ARTIFACT_RING = 1` 像素**无条件算背景**（导出伪影，与收边 1px 的判据一致）；其余种子取自整个采样环上通过「逐通道差 ≤ 24」检验的像素，按 4 邻接泛洪。只有与边框连通的区域成为背景，因此被前景围住、与边框不连通的同色区域不是背景——内部白色保留是这一步的副产品。
   - 这一条同时决定裁边能否生效：深色边框如果留在不透明层里，内容包围盒永远是整幅画布。
3. **距离场**：对「是否背景」做两遍 chamfer 近似欧氏变换（正交步 1、对角步 √2，正向再反向扫描）。背景像素距离 0，碰不到任何背景的像素为 `Infinity`。
4. **软边**：`alpha = clamp((d - 1) / 1.2, 0, 1)`；`alpha < 0.15` 时压到 0，蒙版按 float32 存放。
5. **落地为字节**：`byte = round(alpha × 255)`；`0 < byte < ceil(0.15 × 255) = 39` 一律写 0（0.15 取整后的 38 被挡掉）。`0 < byte < 255` 的像素按 `F = (C - (1-a)B) / a` 反解 RGB 并夹到 0–255；`byte = 0` 或 `255` 的像素原样透传源 RGB。
6. **输出**：与输入同尺寸的 8 位直通 RGBA，不改变宽高。

与 `icon-cutout-plugin` 的差异仅在入口与守卫：这里没有选项与手动模式，也不处理多图片填充；算法主体（采样环、裁暗、泛洪、chamfer、软边、反解、字节下限）逐行对应。开发期用独立构造的 6 组小样（软边、保洞、暗环、图标合图、非方形噪环、纯白）与 `icon-cutout` 的 `core()` 默认参数输出逐字节对比，全部 `maxByteDiff = 0`；这只覆盖这 6 组小样，不等于其黄金语料的完整回归。

## 图标拆分算法契约

移植自 ArtistToolkit `tools/icon_export/core.py` 的拆图阶段，只保留本插件需要的部分；不在这里抠图，不做统一尺寸，也不读取帧描述数据。

1. **连通域**：`alpha > 10` 是前景，按 4 邻接标记连通域；对角相邻不算连通。
2. **碎块过滤**：丢弃像素数 `< 500` 或 `< 最大连通块 2%` 的块。两个条件都是「小于」判定，恰好 500 px 与恰好 2% 的块保留。
3. **白缝再切分**：仅对外接框宽或高 `> 300 px` 的块，在块内按行、列投影找谷：
   - 分隔线前景数 `≤ max(1, 最忙方向峰值 × 2%)` 才算贯穿；
   - 谷的 prominence `≥ 该方向峰值 × 10%`，谷宽 `≥ 2` 个采样；
   - 连续相等的谷底按平台取中间一列；按行切分线 × 列切分线组合出子块，子块内像素数 `< 500` 的丢弃；
   - 子块外接框再取内容包围盒；任何子块都不满足阈值时该大块不产出图标。
4. **合并重叠框**：真正相交的框合并成并集；紧挨着但不相交的框保持独立。
5. **行优先排序**：以框中心聚类成行，行容差 = `max(4, 框高中位数 ÷ 2)`；行内按中心 `x` 从左到右。
6. **裁剪**：`cropIcon` 按外接框复制原始像素，输出宽高就是框的像素尺寸，不缩放、不补边、不统一尺寸。

阈值常量全部导出：`ICON_ALPHA_THRESHOLD = 10`、`ICON_MIN_PIXELS = 500`、`ICON_MIN_MAX_RATIO = 0.02`、`ICON_SPLIT_MIN_EDGE = 300`、`ICON_GAP_PEAK_RATIO = 0.02`、`ICON_GAP_PROMINENCE_RATIO = 0.1`、`ICON_GAP_MIN_WIDTH = 2`。

`isUniformWhiteBackground` 与白底抠图共用最外 3px 环、「按亮度丢弃最暗 25%」与两轮内点重估：稳健均值逐通道都必须 `≥ 223/255`，且**至少 60%** 的剩余环像素与均值的逐通道差都 `≤ 24`。允许少数离群像素，是为了容下最外 1px 的深色导出边框（约占环的三分之一）；灰底、彩色底与明暗大面积变化的底仍然返回 `false`。它只回答「像不像均匀白底」，不做抠图。

统一尺寸副本由 `cropIconToSize(icon, size, shape, cornerRatio)` 提供：形状只有规格要求的 `square`／`circle`／`rounded`，`original`（原比例）分支已删除；边长由调用方（插件主线程）夹在 `16–2048`，属于防护性边界而不是规格要求的可选尺寸范围。图层缩放不改变副本边长，也不缩放图片数据。

## 构建与测试

依赖安装在本包目录，首次安装需要联网；离线环境可在已有 npm 缓存时用 `npm ci --offline`。

```sh
npm ci
npm run build
npm test
```

`npm test` 先 `npm run build`（`tsc`），再用 `node --test tests/*.test.mjs` 运行测试。

`tests/unmult.test.mjs` 直接测 `dist/index.js`，覆盖黑底／白底基本反解、全不透明输入、alpha 边缘、舍入 0.5 边界、alpha=1 丢弃颜色、输出尺寸不变、非法输入、自动判底三态与 32/255、223/255 阈值附近、去边对 3×3 半透明边的效果与 strength=0 不变、重建 Alpha 与沿用 Alpha 的差异。固定小样的期望字节由 ArtistToolkit `tools/unmult/core.py` 的 numpy 参考实现在开发期算出，测试运行时**不依赖 Python**。

`tests/white-background.test.mjs` 覆盖白底抠图：最外 3px 环的去暗均值背景估计、边框连通与保洞、chamfer 软边斜坡、`F = (C - (1-a)B) / a` 颜色反解、输出尺寸不变、字节 α 下限与非法输入。期望值来自独立构造的小样（手算 + `icon-cutout` 参考实现的一次性对照），不复用被测函数生成。

`tests/icon-split.test.mjs` 覆盖图标拆分：4 邻接连通域与紧贴内容外接框、`< 500 px` 与 `< 最大块 2%` 碎块过滤、`> 300 px` 大块的行/列投影白缝切分、重叠框合并、行优先排序、按框原样裁剪，以及均匀白底检测（纯白、灰底、明暗不均、彩色底）。小样与期望坐标由手算构造，不复用被测函数生成期望值。

`tests/crop.test.mjs` 覆盖手动裁切：保留区尺寸与偏移、保留原尺寸时框外 Alpha 归零而框内像素与半透明值不变、全透明保留区照常输出、负数／越界／非整数／不足 1×1 的边距被拒绝。

## 已知边界

- 自动判底按逐像素 float32 累加求均值；ArtistToolkit 的 numpy `mean` 使用成对求和，极端混合色下可能有 ±1 ULP 差异，阈值附近的自造样已按参考实现核对。
- 与 ArtistToolkit Rust 内核的位级一致性只在小样上核对过，未运行其 291 条录制用例；float32 模拟在极端值上仍可能有 ±1 LSB 差异。
