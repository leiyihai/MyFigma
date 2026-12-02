# 共用九宫格核心

提供四边边距规划、像素处理、记录几何与 Figma 生成适配，不依赖任何插件运行环境或 ui-studio。

```sh
npm ci
npm test
npm run typecheck
```

## 公共入口

- `@myfigma/nine-slice`：`createNineSlicePlan({width, height}, {left, top, right, bottom}, overlap?)`。
  尺寸必须为有限正数，边距为有限非负数，两边之和严格小于对应尺寸；否则抛出 `RangeError`，不钳制人工输入。
  返回按行排序的非零切片、位置和约束：角固定、边单向拉伸、中心双向拉伸。
- `@myfigma/nine-slice/compact`：`createCompactPlan(size, margins, {horizontal, vertical})`、`compactPixelMargins(size, margins)`、`analyzeCompactUniformity(image, margins)`、`compactImage(image, margins)`、`coverImage(image, size)`。
  四角保持原像素；可拉伸方向近似纯色时目标为 `1px`，渐变／非均匀时目标为 `max(1, round(原尺寸 × 25%))`，不设上限。某一轴两侧边距都为 `0` 时表示该轴没有定义九宫格，保持原长度，不压缩。`compactPixelMargins` 返回栅格实际切分用的整数像素边距，调用方必须把同一组值用于请求、切片和记录。`coverImage` 按 Figma `FILL`（居中覆盖并裁掉溢出）从自然像素得到图层整数尺寸的可见像素；尺寸相同时原样返回。`image` 为 `{width, height, data}` 的 RGBA `Uint8ClampedArray`，宽高必须是整数且数据长度匹配；面积重采样在预乘颜色上计算并还原透明通道，四角逐像素复制。非法尺寸、边距或像素数据抛出 `RangeError`，不钳制。该模块不依赖 DOM 或 Figma，插件 UI 只负责 Canvas 解码与 PNG 编码。
- `@myfigma/nine-slice/figma`：`createNineSliceComponent(figma, {width, height, fill}, margins, {overlap?})`。
  返回无 Auto Layout 的主组件；失败移除本次半成品，并尽力恢复已移除的旧子层与原填充、尺寸、布局。Figma 不提供事务原语，恢复本身仍可能失败。调用方负责父级、名称、坐标、选择、来源状态和原图删除。
  `fill` 为 Figma `ImagePaint`；消费适配入口的工程需要 `@figma/plugin-typings`。
- `@myfigma/nine-slice/record`：纯几何校验与换算，不读写 Figma 数据。
  `parseSliceGeometry(value)` 校验原图像素边距、消缝、画布宽高；可选原图尺寸逐字段校验，不合法时只忽略该字段而保留其余记录；`nineSliceImageSize(record)` 返回边距所用的像素尺寸（未单独记录时用画布尺寸），`scaleMargins(margins, from, to)` 在原图与画布之间换算。两个插件各自管理私有记录。


另一个插件可用本地文件依赖安装本包，先在本目录构建，再将入口 bundle 到自己的产物：

```ts
import { createNineSliceComponent } from '@myfigma/nine-slice/figma';

const component = createNineSliceComponent(
  figma,
  { width: 100, height: 80, fill: { type: 'IMAGE', imageHash, scaleMode: 'FILL' } },
  { left: 10, top: 12, right: 20, bottom: 8 },
  { overlap: false }
);
component.name = '九宫格底板';
```

本仓库独立插件直接从 `src/` 导入并 bundle，因此仅在插件目录 `npm ci && npm run build` 即可构建，不要求先安装或构建本包，也不依赖另一个插件。两个插件各自包含核心代码，不运行时互调。

## 验证边界

纯核心测试证明切片规划、非法输入校验和真实 RGBA 数组上的精简几何／均匀性判断／面积重采样：四角逐像素保持、水平／垂直／双轴方向分别按 1px 或 25% 处理、无上限、透明通道保留，以及 `FILL` 覆盖裁切的居中裁边、同比原样返回和整数像素边距。插件 UI 用同一份 `compact` 源码 bundle 到单文件 HTML，不复制第二套算法。Figma 适配由独立插件的公开消息入口回归覆盖；这些平台替身**不证明**真实图片裁剪、约束传播、不同尺寸拉伸或透明边缘接缝。

生成适配沿用旧插件的切片裁剪和可选重叠公式。重叠默认关闭；透明图建议关闭。原图有自定义裁剪／平铺／旋转、多填充、遮罩、特效或 Auto Layout 父级时不保证视觉兼容。真实平台验证应参照各插件的验收记录；旧版联动样本不是脱钩后的验收。
