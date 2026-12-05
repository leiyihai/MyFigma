# 选区导出 HTML 插件：验证记录

本文件只记录**本机实际执行过**的命令与结果。没有执行过的项目列在文末「未验证项」，不写成通过。

## 范围与环境

- 本票：[#64 选区导出 HTML：文本与字体](https://github.com/leiyihai/MyFigma/issues/64)（父规格 [#59](https://github.com/leiyihai/MyFigma/issues/59)）。
- 分支：`ticket-64-text`，工作树 `.agents/worktrees/t64-text`；基线提交 `b5454e7`（集成分支 `selection-html-export`）。
- 环境：Windows；Node.js v24.15.0；npm 11.12.1；Playwright 自带 Chromium（本机已有浏览器，未重新下载）；字体取自 `C:\Windows\Fonts`（simhei.ttf、simsun.ttc、arial.ttf）。
- 依赖安装：在插件目录执行 `npm install`（未引用 `tools/figma-tools/node_modules`），输出 `added 7 packages`；随后 `npm install --save-dev --save-exact fontkit@3.0.0`，`package.json` 增加 `fontkit: 3.0.0`（只在构建期与 UI 打包时使用）。
- 开工时先复跑基线：`npm run typecheck` 通过；`npm test` 为 Node 25 / 0、浏览器 8 / 0，与 #62 交付一致。

## 可行性验证（先做，未跳过）

本票最大的技术风险是 fontkit 能否在插件环境里跑。fontkit 3.0.0 自己产出的子集**不能直接给浏览器用**，因此这一步比预期多走了一步；下面按实际顺序记录。

1. **Node 环境**：`fontkit.create(simhei.ttf)` 读到 `SimHei / Regular`、`numGlyphs=28562`；`createSubset().encode()` 对 8 个字符产出 2315 字节。
2. **发现 fontkit 子集的硬伤**：把子集字节重新交给 fontkit 解析，`familyName=null`、`numGlyphs=8`、**没有 cmap、没有 name**；`glyphForCodePoint()` 直接抛 `Cannot read properties of undefined (reading 'tables')`。也就是说 fontkit 的 `Subset.encode()` 输出是给 PDF 内嵌的裸 sfnt（只有 glyf/loca/hmtx 等），浏览器无法把字符映射到字形。
3. **补表后 Chromium 验证**：写了一个一次性的 sfnt 重组脚本，给子集补回 `cmap`（format 4 + format 12）、`name`、`OS/2`、`post` 并重算校验和；Chromium 里 `document.fonts.check('64px "T64Subset"') === true`，Canvas `measureText` 对 13 个汉字得到 `736px`，与原始字体 advance 之和（2944 / unitsPerEm 256 × 64）完全一致，证明渲染的是子集里的真实字形。这段脚本整理成了 `src/subset.ts`。
4. **UI 环境（null-origin iframe）**：把 fontkit + 最小探测入口用 esbuild 打成 787KB 的 browser IIFE，放进 `sandbox="allow-scripts"`（无 `allow-same-origin`）的 iframe 里，通过 `postMessage` 传入真实字体 base64；成功返回 `{family:"SimHei", style:"Regular", bytes:1943}`。UI 有 `atob` / `TextEncoder` / `TextDecoder`，不需要任何 shim。
5. **主线程环境（node:vm，模拟 Figma 沙箱）**：同一份 bundle 在无 DOM 的 `node:vm` 里**跑不起来**：模块初始化阶段先缺 `atob`；补 `atob` shim 后缺 `TextEncoder`；再补 `TextEncoder` 后缺 `TextDecoder`（fontkit 的 unicode 数据在 import 时就要 ascii decoder）。补三套 shim 或许能跑，但 fragile，且 Figma 沙箱本身没有这些 API。
6. **结论：fontkit 最终跑在 UI 线程（Figma 的 null-origin iframe）**。构建期在 Node 里也用 fontkit，但只用来读 family/style，不参与浏览器产物。主线程只拍快照，不引入 fontkit。

补充一次真实构建链路的人工验证：

- `fonts/` 放入 `simhei.ttf`（改名为 `fallback-simhei.ttf`）后 `npm run build`：
  ```
  字体：fallback-simhei.ttf → SimHei / Regular · 9.29 MB（兜底）
  插件产物：13.25 MB（code 0.01 MB + ui 13.23 MB），字体 1 个字面，上限 40.00 MB。
  ```
- 用 Playwright 直接打开这份**真实带字体包**的 `dist/ui.html`，发一个含两个文本节点的快照（一个 family=SimHei，一个 family=PingFang SC），面板显示 `内嵌 1 个字面 · 未匹配 1 个`、`PingFang SC（兜底层）`；下载的导出稿 21365 字节，含 `@font-face`，第二个节点带 `data-font-missing="PingFang SC"`；在浏览器里打开导出稿，`document.fonts.check('24px "SimHei"') === true`，兜底层 computed `font-family: SimHei, sans-serif`。验证后删除 `fonts/` 并重新构建为空字体产物（仓库不提交字体）。

## TDD 过程（实际执行的命令）

按切片推进；下面是每片实际观察到的失败（如有）与最终结果。没有观察到失败的切片也如实标注。

| 切片 | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 文本真实渲染 | `AssertionError: The input did not match />你好，世界</`（文本节点当时只输出空 `div`） | `tests/text.test.cjs` 第 1 项通过 |
| 文本样式换算 | 与文本渲染同轮实现，首次运行即通过（该片未观察到红灯，如实记录） | 3 项通过 |
| 字体匹配与兜底 | 与生成器钩子同轮实现，首次运行即通过（未观察到红灯，如实记录） | 7 项通过 |
| 主线程文本快照 | `actual: undefined`（快照没有 `text` 字段） | `tests/plugin.test.cjs` 9 项通过 |
| 字体子集化 | 先因 `dist/subset.cjs` 不存在而整文件失败；实现后 `familyName` 解析成 `'\x00\x00￪\f\x00\x00'`，定位到 name 表字符串偏移写成了绝对偏移（应为相对字符串存储区起点），修正后通过 | `tests/subset.test.cjs` 5 项通过 |
| 字体运行时 | `blobs: []` 与 `{}` 不相等（JSON 里的数组被当成对象），收紧类型判断后通过 | `tests/font-runtime.test.cjs` 4 项通过 |
| 构建期字体包与体积上限 | 空字体目录用例失败：字体包 JSON 多带了内部用的 `sizes` 字段；把序列化对象与内部统计分开后通过 | `tests/build.test.cjs` 4 项通过 |
| 浏览器文本与字体 | 面板用例 `#report-missing-row` 期望隐藏却可见：`.report > div { display:flex }` 覆盖了 `hidden` 的 UA 样式；补 `#report-missing-row[hidden] { display:none }` 后通过 | `tests/browser/text.spec.cjs` 5 项通过；浏览器 13 项 |
| 字体匹配纯函数 | 与实现同轮完成，首次运行即通过（未观察到红灯，如实记录） | `tests/fonts.test.cjs` 7 项通过 |

测试过程中修正过三处**实现**问题（值得记录）：

- fontkit 子集缺 cmap/name/OS2/post，必须补表才能给浏览器用；name 表的字符串偏移是相对字符串存储区，不是相对表头。
- 行内 `style` 里的 `font-family` 用双引号会提前闭合 HTML 属性；改用单引号 CSS 字符串（`cssStringSingle`），并保留 `cssString` 给样式表/`@font-face`。
- 面板 `#report-missing-row` 带 `hidden` 但被 `.report > div` 的 `display:flex` 覆盖，补了显式 `[hidden]` 规则。

## 最终验收命令与结果

在 `tools/figma-tools/selection-html-export-plugin` 下执行：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck`（`tsc --noEmit`） | 通过，无输出 |
| `npm run build`（空 `fonts/`） | 通过；打印「字体目录 fonts/ 不存在」；生成 `dist/code.js`、`dist/code-v1.js`、`dist/generator.cjs`、`dist/fonts.cjs`、`dist/subset.cjs`、`dist/font-runtime.cjs`、`dist/ui.html`、`dist/ui-v1.html`；插件产物 0.85 MB（code 0.01 + ui 0.84），上限 40.00 MB |
| `node --test tests/*.test.cjs` | 54 项通过，0 失败，0 skip（本机字体齐全） |
| `npx playwright test` | 13 项通过，0 失败 |
| `npm test`（上面三步的串联） | 全部通过：Node 54 / 0，浏览器 13 / 0 |

`npm test` 的实际尾部输出：

```
ℹ tests 54
ℹ pass 54
ℹ fail 0
ℹ skipped 0

Running 13 tests using 1 worker
  ok 1 … 产物双击可打开：无外部请求，单屏结构、图层名与节点 ID 齐全
  ok 2 … 默认等比缩放并居中，1:1 与适应窗口可以来回切换
  ok 3 … 说明浮层默认折叠，可展开、可收起
  ok 4 … 末尾元数据可在浏览器里解析，且不含 Figma 链接
  ok 5 … 保真样式在 Chromium 里生效：渐变、圆角、投影、旋转、虚线、裁剪、隐藏层与颜色变量
  ok 6 … 面板 › 非法选区只提示请只选一个 Frame，且不产生文件
  ok 7 … 面板 › 选中一个 Frame 后可导出并下载真实导出稿，面板显示图层数与体积
  ok 8 … 面板 › 主线程拒绝导出时，面板显示原因且不提供下载
  ok 9 … 文本在浏览器里是真实可选文本，字号／行高／字重／字距／对齐／字色与设计稿一致
  ok 10 … 子集字体在 Chromium 里真的加载并渲染真实字形
  ok 11 … 匹配不到的字族在浏览器里用兜底字体渲染，并标出原字族名
  ok 12 … 面板 › 字体目录为空时面板说明未放置字体，并列出未匹配字族
  ok 13 … 面板 › 构建产物带字体包时，面板导出会按本屏字符子集化并内嵌字体

  13 passed
```

用例分布：`generator.test.cjs` 16、`plugin.test.cjs` 9、`text.test.cjs` 7、`fonts.test.cjs` 7、`subset.test.cjs` 5、`font-runtime.test.cjs` 4、`build.test.cjs` 4、`manifest.test.cjs` 2，合计 54；浏览器 13（`export.spec.cjs` 8 + `text.spec.cjs` 5）。

## 关键断言与证据

- **文本还原**：文本节点的元素正文就是原文，`data-text` 同时保留；字号 `24px`、行高 `32px`、字重 `700`、字距 `2px`、`text-align:center`、字色走 `--color-NN`；行高百分比 `150%`、`AUTO → normal`、百分比字距 `5% × 20px = 1px`、垂直对齐 `flex-end`、`textCase → uppercase/capitalize`。
- **转义**：`<img src=x onerror="alert(1)"> & '引号'` 原文在 `data-text` 与正文里都转义成实体，页面里没有真的 `<img>` 或可执行 `onerror`；换行保留在正文里、用 `white-space: pre-wrap` 显示，没有改成 `<br>`。
- **字体匹配**：family 忽略大小写与首尾空白；style 精确匹配 → Regular → 第一张；匹配不上时 `FallbackSans` 渲染且节点带 `data-font-missing="PingFang SC"`，报告 `missingFonts: [{family:'PingFang SC', usedBy:'副标题'}]`；同族多图层合并 usedBy。
- **字体目录为空**：生成器不产生 `@font-face`，文本 `font-family:'Microsoft YaHei', sans-serif` 并带 `data-font-missing`，报告列出该字族；导出仍然完成。
- **子集化**：SimHei 整包 9.29MB，子集 `你好ABC` 的字节数小于 100KB（实测约 5KB 级，测试断言 `< 100×1024` 且 `< 整包/100`）；重新解析子集 `numGlyphs <= 6`、有 cmap、`你/好/A/B/C` 都有字形、未使用的 `Z` 映射到 0（.notdef）。`.ttc` 用 `simsun.ttc` 按 PostScript 名 `SimSun` 选面并通过。
- **浏览器真实渲染**：子集字体 `document.fonts.check('24px "SimHei"') === true`；Canvas 256px 字号量「你好」为 `512px`，与 fontkit 的 advance（各 256 / unitsPerEm 256）一致；下载的导出稿本身重新打开也能加载该字体。
- **构建**：空字体目录构建成功并注入 `{faces:[],blobs:{}}`；放入 `arial.ttf` 后日志打印 `字体：arial.ttf → Arial` 与 MB 体积，UI 产物含 base64 字体；`FONT_LIMIT_BYTES=1024` 时构建非 0 退出，提示含「构建失败」「超过」「上限」「arial.ttf」。
- **字体不入库**：`.gitignore` 含 `fonts/`；`git ls-files` 里没有 `.ttf/.otf/.ttc/.woff/.woff2`（不含 `node_modules`/`dist`）。
- **面板**：空字体目录时显示「未放置字体，使用系统字体名」；带字体包时显示「内嵌 1 个字面 · 未匹配 0 个」；未匹配时列出「字族（使用它的图层名）」。

## fontkit 最终跑在哪里

- **UI 线程（Figma null-origin iframe）**：导出时按本屏字符子集化，`fontkit` 与 `src/subset.ts` 一起打成 `SelectionHtmlFontRuntime` 注入 `ui.html`。
- **构建期（Node）**：只在 `build.mjs` 里用 fontkit 读 family/style 与判断 CFF/OTF，不参与浏览器产物。
- **主线程（Figma 沙箱）**：不引入 fontkit。实测它需要 `atob` / `TextEncoder` / `TextDecoder` 三套 shim 才能在无 DOM 的 `node:vm` 里初始化，不作为交付路径。

## 合并集成分支（完成前最后一步）

- 合并前 `git log --oneline -2 selection-html-export` 与合并结果、冲突处理方式、合并后复跑结果见下（在真正执行后补充）。

## 未验证项

- **未在真实 Figma 客户端验收（本轮全部结论都来自构建产物与替身）**：没有在 Figma 桌面端导入并打开面板，未核对 360 × 620 面板实际观感、真实选区下 Frame／Group／组件实例的 `type` 判定、真实 Frame 子树遍历（auto-layout、实例展开、嵌套 Group）、真实 `TextNode` 的 `fontName`／混合样式行为、下载按钮在 Figma iframe 里弹出的保存对话框，以及 Figma 沙箱里 `figma.showUI` 注入 13MB+ UI 的实际加载耗时。
- **与真实设计稿的视觉一致度**未验证：字号、行高、字距、对齐、字色与字体匹配只有数值断言和 Chromium 对照，没有与 Figma 导出图逐像素比对；自动换行、字符间距/字偶距、垂直基线的细微差异未核对。
- **字重与斜体**：字体包只有 Regular 时 Bold 由浏览器合成，未与 Figma 的真实 Bold 字面比对；斜体同理；字体包里同一 family 有多套 style 时的选择只做了单测，没有真实稿件验证。
- **字体格式**：只实测了 `.ttf` 与 `.ttc` 的 TrueType 字面；CFF/OTF 会跳过（未验证一条 CFF 字体的完整降级链路），`.woff`／`.woff2`、可变字体、彩色字体（COLR/CPAL）未实测。
- **缺字形**：字体里没有的字符（emoji、生僻字）会被跳过并交给浏览器逐字回退，实际回退字体与观感未逐字核对。
- **字体包体积/内存**：9.29MB SimHei 实测 UI 解析 + 子集化约 1 秒；接近 40MB 上限的多套中文字体没有压测，Figma 面板里的内存与阻塞时长未知。
- **字体授权**：内嵌字体子集等于对外分发字体文件，商用字体可能有授权限制；本插件不拦截，由使用者判断。
- **clone 后无字体**：`fonts/` 不入库，别人 clone 后必须自备字体才能导出带字体的 HTML；空目录的降级路径已验证。
- **其余 #62 遗留**（与 #64 无关）：auto-layout 坐标、旋转稿 `relativeTransform`、渐变/描边边界、模糊效果、上万个节点的规模、报告 `flatLayers／downscaled／skippedLayers` 仍为空，等 #63／#65。
