# 图片抠图核心（`@myfigma/image-matting`）

特效抠图（UnMult）的纯像素核心：输入、输出都是直通（非预乘）RGBA8，行优先，长度等于 `width * height * 4`。模块不依赖 DOM、Canvas 或 Figma，也不做文件 IO；插件 UI 只负责解码和编码。

## API

```ts
import { unmultRGBA } from '@myfigma/image-matting';

const output: Uint8ClampedArray = unmultRGBA(data, width, height, {
  mode: 'black' | 'white',
  // 预留：当前版本只支持 0（关闭）
  defringeStrength?: number,
  // 预留：当前版本只支持 false
  rebuildAlpha?: boolean
});
```

- `mode: 'black'`：黑底；`mode: 'white'`：白底。其他值抛出 `RangeError`。
- 尺寸必须为正整数，`data.length` 必须等于 `width * height * 4`。
- `defringeStrength` 必须为有限数且当前只能为 0；`rebuildAlpha` 当前只能为 `false`。传入未实现的值会明确报错，不会静默忽略。
- 返回与输入同长度的 `Uint8ClampedArray`。

## 算法契约

数值域为 `uint8 / 255`，中间量按 **float32** 计算（`Math.fround` 模拟），量化使用 **round-half-to-even**（与 numpy `np.round` 一致），不使用 `Math.round`。

| 模式 | alpha | 颜色（`alpha > 1/255`） | 颜色（`alpha <= 1/255`） |
| --- | --- | --- | --- |
| 黑底 | `clamp01(max(r, g, b))` | `clamp01(c / alpha)` | `0` |
| 白底 | `clamp01(1 - min(r, g, b))` | `clamp01((c - (1 - alpha)) / alpha)` | `0` |

- alpha 阈值是模块常量 `UNMULT_EPSILON = 1 / 255`，比较使用严格大于；因此 alpha 字节为 1 的像素颜色会被丢弃，输出 `(0, 0, 0, 1)`。
- 输入 alpha 全图都 `>= 0.999`（即全部为 255）时忽略输入 alpha，按底色重估；只要有一个像素小于它（例如 254），整图沿用输入 alpha。
- 输出 alpha 就是参与计算的 alpha 量化结果，不做二值化或羽化。
- 最终量化为 `clip(round(value * 255), 0, 255)`；先乘 255（float32）再舍入。

## 构建与测试

```sh
node ../../node_modules/typescript/bin/tsc
node --test tests/*.test.mjs
```

`tests/unmult.test.mjs` 直接测 `dist/index.js`，覆盖黑底／白底基本反解、全不透明输入、alpha 边缘、舍入 0.5 边界、alpha=1 丢弃颜色、输出尺寸不变和非法输入。固定小样的期望字节由 ArtistToolkit `tools/unmult/core.py` 的 numpy 参考实现在开发期手算得出，测试运行时**不依赖 Python**。

## 已知边界

- 去边（defringe）与重建 Alpha 尚未实现，属于后续票；选项字段已预留。
- 自动判底（四边 5 行/列采样、32/223 阈值）尚未移植，属于后续票；本版本只支持手动黑底／白底。
- 与 ArtistToolkit Rust 内核的位级一致性只在小样上核对过，未运行其 291 条录制用例；float32 模拟在极端值上仍可能有 ±1 LSB 差异。
