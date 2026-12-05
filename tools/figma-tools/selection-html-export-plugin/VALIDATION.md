# 选区导出 HTML 插件：验证记录

本文件只记录**本机实际执行过**的命令与结果。没有执行过的项目列在文末「未验证项」，不写成通过。

## 范围与环境

- 本票：[#62 选区导出 HTML：图层树还原](https://github.com/leiyihai/MyFigma/issues/62)（父规格 [#59](https://github.com/leiyihai/MyFigma/issues/59)）。
- 分支：`ticket-62-tree`，工作树 `.agents/worktrees/t62-tree`；基线提交 `40f88d7`（集成分支 `selection-html-export`）。
- 环境：Windows；Node.js v24.15.0；npm 11.12.1；Playwright 自带 Chromium（本机 `%LOCALAPPDATA%\ms-playwright` 已有浏览器，未重新下载）。
- 依赖安装：在插件目录执行 `npm install`（未引用 `tools/figma-tools/node_modules`），输出 `added 7 packages, and audited 8 packages in 2s`、`found 0 vulnerabilities`。
- 开工时先复跑基线：`npm run typecheck` 通过，`npm test` 为 Node 13 / 0、浏览器 7 / 0。此前误在工作树根执行过一次失败的 `npm install`（`ENOENT: package.json`），生成的空 `package-lock.json` 已删除，没有进入版本库。

## TDD 过程（实际执行的命令）

按切片推进；下面是每片实际观察到的失败（如有）与最终结果。没有观察到失败的切片也如实标注。

| 切片 | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 隐藏层保留结构 | `AssertionError: 找不到节点 1:6 的图层元素` | `generator.test.cjs` 6 项通过 |
| 颜色变量去重 | `AssertionError: 半透明填充要在样式表里声明为颜色变量`；随后 `同一个颜色只能声明一次 0 !== 1` | 7 项通过 |
| 逐角圆角／裁剪／旋转 | `The input did not match /overflow:hidden/` | 8 项通过 |
| 线性渐变 | 实现后首跑：`--color-02 25%` 未包 `var()`，断言 `/linear-gradient\(180deg, var\(--color-\d{2}\) …/` 失败 | 9 项通过 |
| 径向渐变 | 与几何换算同轮实现，首次运行即通过（该片未观察到红灯，如实记录） | 11 项通过 |
| 描边内外与虚线 | `AssertionError: 描边颜色也要登记成变量`；`AssertionError: 虚线描边要画成 SVG` | 13 项通过 |
| 投影／内阴影／模糊 | `did not match /box-shadow:0px 4px 8px 2px …/` | 15 项通过 |
| 三层嵌套坐标 | 首次运行即通过（用来守住行为） | 16 项通过 |
| 主线程快照扩展 | `TypeError: Cannot read properties of null (reading 'type')` | `plugin.test.cjs` 7 项通过；Node 合计 25 |
| 浏览器保真夹具 | `toHaveCSS expected "10px 0px 10px 0px" received "10px 0px"`（浏览器把重复的角值压缩成两值，属测试断言写法问题） | 改为逐角长属性断言后 8 项通过 |

测试过程中修正过两处**测试自身**的问题，值得记录：

- 圆角初始按四值简写断言，Chromium 会把 `10px 0px 10px 0px` 序列化成 `10px 0px`；改为断言 `border-top-left-radius` 等四个长属性，既避开序列化差异，也更直接地证明逐角生效。
- 内描边虚线路径的圆角半径是「设计半径减半个线宽」（8 − 0.5 = 7.5），初始期望写成 7；修正为 7.5 后再断言路径。

## 最终验收命令与结果

在 `tools/figma-tools/selection-html-export-plugin` 下执行：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck`（`tsc --noEmit`） | 通过，无输出 |
| `npm run build` | 通过；生成 `dist/code.js`、`dist/generator.cjs`、`dist/ui.html`、`dist/code-v1.js`、`dist/ui-v1.html` |
| `node --test tests/*.test.cjs` | 25 项通过，0 失败 |
| `npx playwright test` | 8 项通过，0 失败 |
| `npm test`（上面三步的串联） | 全部通过：Node 25 / 0，浏览器 8 / 0 |

`npm test` 的实际尾部输出：

```
ℹ tests 25
ℹ pass 25
ℹ fail 0

Running 8 tests using 1 worker
  ok 1 … 产物双击可打开：无外部请求，单屏结构、图层名与节点 ID 齐全
  ok 2 … 默认等比缩放并居中，1:1 与适应窗口可以来回切换
  ok 3 … 说明浮层默认折叠，可展开、可收起
  ok 4 … 末尾元数据可在浏览器里解析，且不含 Figma 链接
  ok 5 … 保真样式在 Chromium 里生效：渐变、圆角、投影、旋转、虚线、裁剪、隐藏层与颜色变量
  ok 6 … 面板 › 非法选区只提示请只选一个 Frame，且不产生文件
  ok 7 … 面板 › 选中一个 Frame 后可导出并下载真实导出稿，面板显示图层数与体积
  ok 8 … 面板 › 主线程拒绝导出时，面板显示原因且不提供下载

  8 passed
```

用例分布：`tests/generator.test.cjs` 16、`tests/plugin.test.cjs` 7、`tests/manifest.test.cjs` 2，合计 25；浏览器 8。

## 关键断言与证据

- **线性渐变**：`gradientTransform=[[0,1,0.25],[…]]`、色标 0.5／0.75／1 的夹具导出为 `linear-gradient(180deg, … 25%, … 50%, … 75%)`；`[[1,1,0],[…]]` 的 400 × 240 夹具导出为 `149.036deg`，色标范围 `[0,2]` 映射为 0%／50%。填充不透明度 0.5 乘进色标 alpha（绿色 0.5 → `rgba(0, 255, 0, 0.25)`）。
- **径向渐变**：恒等 transform 的 400 × 240 夹具导出为 `radial-gradient(ellipse 200px 120px at 200px 120px, …)`；缩放 2 倍并平移的 transform 导出为 400／240 半径；90° 旋转夹具导出为独立 `.fill-gradient` 层，`left:80px;top:-80px;width:240px;height:400px;transform:rotate(-90deg)`，图层本身不写背景。
- **描边**：内／外／居中分别导出为 `inset 0 0 0 2px`、`0 0 0 3px`、`0 0 0 2px, inset 0 0 0 2px`；与投影同时存在时合成为一个 `box-shadow`，描边在前。虚线导出 SVG，断言 `stroke-width="1"`、`stroke-dasharray="4 2"`、`fill="none"`、`style="stroke:var(--color-XX)"`，圆角内描边路径含 `A 7.5 7.5`。
- **圆角／裁剪／旋转**：`cornerRadii: [12,0,8,4]` 导出为 `border-radius:12px 0px 8px 4px`；`clipsContent: true` 在 stage 与嵌套 Frame 上都导出 `overflow:hidden`；Figma `rotation: -30` 导出为 `transform:rotate(30deg)`，`rotation: 90` 导出为 `rotate(-90deg)`，均带 `transform-origin:0 0`。
- **投影／效果**：Drop Shadow `offset 0/4、radius 8、spread 2` 导出为 `box-shadow:0px 4px 8px 2px`，Inner Shadow 带 `inset`；图层模糊导出 `filter:blur(6px)`，背景模糊导出 `backdrop-filter:blur(12px)`。
- **隐藏层**：隐藏节点仍生成带 `data-hidden="1"` 的 DOM 元素，样式表含 `[data-hidden="1"] { display: none; }`；报告 `hiddenLayers` 记录名字，图层数包含隐藏层（夹具由 4 变 5）。
- **颜色变量**：两个图层使用同一 RGBA 时，`--color-NN` 只声明一次，两个图层都引用同一个变量；图层行内样式中不再出现 `rgb()`／`rgba()`。浏览器里读取 `:root` 的颜色变量名，断言名称集合无重复，且每个 `--color-NN:` 在 HTML 中只出现一次。
- **嵌套坐标**：三层嵌套夹具的 `left／top` 分别为 `100/50`、`20/30`、`5/7`，并断言不出现 `125px／87px／105px／57px` 这类累加值；浏览器里用 `boundingBox` 逐级核对偏移（含父级 `overflow:hidden` 的裁剪容器）。
- **浏览器实际表现**：新增保真夹具在 Chromium 中检查 `backgroundImage` 含 `linear-gradient`／`radial-gradient`、投影含 `rgba(0, 0, 0, 0.25)`、旋转矩阵 `a≈cos30°`、逐角圆角长属性、虚线 `strokeDasharray≈6px 4px`、隐藏层 `toBeHidden()`，并用 `document.elementFromPoint` 确认容器外的溢出块不会再被命中。
- **人工抽查**：用 Playwright 把保真夹具渲染成临时截图（`%TEMP%\selection-feature.png`，不入库）目视核对渐变、白底裁剪卡片、旋转投影卡片、虚线框、径向光与隐藏层；观感符合夹具预期。该截图不是验收测试，也不代表与真实 Figma 设计稿一致。

## 合并集成分支（完成前最后一步）

- `git log --oneline -2 selection-html-export` 显示集成分支停在 `40f88d7`，与本票基线同一个提交。
- `git merge selection-html-export` → `Already up to date.`：没有新内容可合，也没有冲突。
- 合并后按同一组命令复跑：`npm run typecheck` 通过；`npm test` 仍是 Node 25 / 0、浏览器 8 / 0，全绿。

## 未验证项

- **未在真实 Figma 客户端验收（本轮全部结论都来自构建产物与替身）**：没有在 Figma 桌面端导入并打开面板，未核对 360 × 620 面板实际观感、真实选区下 Frame／Group／组件实例的 `type` 判定、真实 Frame 子树遍历（auto-layout、实例展开、嵌套 Group）、下载按钮在 Figma iframe 里弹出的保存对话框。
- **与真实设计稿的视觉一致度**未验证：渐变、圆角、投影、旋转、虚线都只有数值断言与 Chromium 抽查，没有与 Figma 导出图逐像素比对。
- **真实旋转稿的坐标语义**未验证：按「左上角原点、`x／y` 为未旋转相对位置」换算，未核对 `relativeTransform` 是否带额外位移。
- **渐变边界情况**未验证：强剪切、负缩放、色标超出 0–1、角度／菱形渐变（只做首色标兜底）都没有真实稿比对。
- **描边边界情况**未验证：逐边不同线宽取平均值；渐变描边不还原；自身 `clipsContent` + 外扩虚线描边的外扩部分会被自身 `overflow:hidden` 裁掉。
- **模糊与效果**未做像素级核对；噪点／纹理／玻璃／着色器与混合模式留给 #65。
- **文本与图片**仍不还原：文本是空 `div`，图片只带 hash；等 #64／#63。
- **auto-layout 坐标**未在真实 auto-layout 稿件上比对像素位置。
- **规模**：未实测上万个节点的 Frame，快照一次性 `postMessage` 的体积与耗时未知。
- **导出报告的完整性标记**：`flatLayers／downscaled／missingFonts／skippedLayers` 恒为空，等后续票填充。
- **字体授权**：本票不内嵌字体，不涉及（#64 起）。
