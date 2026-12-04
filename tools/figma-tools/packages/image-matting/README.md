# 图片抠图核心（`@myfigma/image-matting`）

特效抠图（UnMult）的纯像素核心：输入、输出都是直通（非预乘）RGBA8，行优先，长度等于 `width * height * 4`。模块不依赖 DOM、Canvas 或 Figma，也不做文件 IO；插件 UI 只负责解码和编码，并在 `auto` 模式下先调用 `estimateBackground` 再进入 `unmultRGBA`。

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

- `estimateBackground`：按 ArtistToolkit 的规则采样上、下各 5 行与左、右各 5 列（角像素重复采样），取 RGB 全通道 float32 均值：`< 32/255` 为黑底、`> 223/255` 为白底，其余 `unknown`。图片小于 5px 时行／列带会覆盖整张图；Alpha 不参与判底。
- `unmultRGBA` 的 `mode` 只接受确定底色 `'black'`／`'white'`；`'auto'` 在调用前由 `estimateBackground` 解析。其他值抛出 `RangeError`。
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

## 构建与测试

依赖安装在本包目录，首次安装需要联网；离线环境可在已有 npm 缓存时用 `npm ci --offline`。

```sh
npm ci
npm run build
npm test
```

`npm test` 先 `npm run build`（`tsc`），再用 `node --test tests/*.test.mjs` 运行测试。

`tests/unmult.test.mjs` 直接测 `dist/index.js`，覆盖黑底／白底基本反解、全不透明输入、alpha 边缘、舍入 0.5 边界、alpha=1 丢弃颜色、输出尺寸不变、非法输入、自动判底三态与 32/255、223/255 阈值附近、去边对 3×3 半透明边的效果与 strength=0 不变、重建 Alpha 与沿用 Alpha 的差异。固定小样的期望字节由 ArtistToolkit `tools/unmult/core.py` 的 numpy 参考实现在开发期算出，测试运行时**不依赖 Python**。

## 已知边界

- 自动判底按逐像素 float32 累加求均值；ArtistToolkit 的 numpy `mean` 使用成对求和，极端混合色下可能有 ±1 ULP 差异，阈值附近的自造样已按参考实现核对。
- 与 ArtistToolkit Rust 内核的位级一致性只在小样上核对过，未运行其 291 条录制用例；float32 模拟在极端值上仍可能有 ±1 LSB 差异。
