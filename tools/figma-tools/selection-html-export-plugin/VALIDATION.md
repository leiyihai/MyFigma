# 选区导出 HTML 插件：验证记录

本文件只记录**本机实际执行过**的命令与结果。没有执行过的项目列在文末「未验证项」，不写成通过。

本记录覆盖 [#63 图片素材内嵌](https://github.com/leiyihai/MyFigma/issues/63)、[#64 文本与字体](https://github.com/leiyihai/MyFigma/issues/64) 与 [#65 整块贴图层](https://github.com/leiyihai/MyFigma/issues/65) 三票；三票基于同一个基线 `b5454e7`（集成分支 `selection-html-export`，已含 #60／#62），#63 先合入集成分支（`7611050`），#64 最后合并并复跑。#65 基于 `1dab1c0`（集成分支，已含 #60／#62／#63／#64）。

## 环境

- Windows；Node.js v24.15.0；npm 11.12.1；Playwright 自带 Chromium（本机已有浏览器，未重新下载）。
- 依赖安装都在插件目录执行（未引用 `tools/figma-tools/node_modules`）。**安装口径统一为 `npm ci`**：仓库已提交 `package-lock.json`，只有首次安装或锁文件变更时才用 `npm install`。历史记录里的 `npm install` 是当时的实际执行，保留原文；#67 起按 `npm ci` 执行。#64 额外安装 `fontkit@3.0.0`（精确版本，devDependency，构建期与 UI 打包使用）。
- 两票开工时都先复跑基线：`npm run typecheck` 通过；`npm test` 为 Node 25 / 0、浏览器 8 / 0。

## #67 两轴代码评审修复

### 范围与环境

- 本票：`ticket-67-review-fixes`，工作树 `.agents/worktrees/t67-review-fixes`；基线 `f9dc8f4`（集成分支 `selection-html-export`，已含 #60／#62／#63／#64／#65／#66）。
- 依赖安装：插件目录执行 `npm ci`（`added 14 packages, and audited 15 packages in 2s`，0 漏洞）。
- 基线数字（Node 114 / 0、浏览器 23 / 0）来自上一票 #66 的验证记录与任务说明；本轮**没有在改动前单独复跑基线**，红绿证据是下文「先写测试 + 临时改回旧行为」的实测输出，最终数字是改动后的实际复跑结果。
- 改动分区：新增 `src/paint.ts`（填充分类与混合模式谓词）、`src/css.ts`（数字格式与圆角 CSS）、`tests/fixtures.cjs`（Node 夹具）、`tests/browser/panel.cjs`（面板夹具）；`assets.ts`／`flat.ts`／`fonts.ts`／`font-runtime.ts`／`code.ts`／`generator.ts`／`ui.html`／`build.mjs` 按评审条目收敛；README 与本文档同步。生成器仍是纯函数，没有新增运行时依赖。

### TDD 过程（实际观察到的失败）

先写／先改测试，再用「临时把实现改回旧行为 + 重新构建 + 跑指定用例」确认红灯真实可复现，然后恢复实现转绿。下列失败信息均为本机实测输出：

| 切片（编号） | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 未匹配字族不算缺项（C11） | 旧行为下 `report.test.cjs` 5 项红：`actual: false, expected: true`（`report.complete`）；`actual: ['font','font'], expected: ['font']`（缺项种类） | `report.test.cjs` 17 项通过 |
| `#dom` 祖先贴图粒度（C10） | 旧行为把边界压回问题层：`actual: '1:3', expected: '1:4'`（`flat.test.cjs`）；`actual: undefined, expected: true`（`plugin.test.cjs` 快照 `isFlat`） | `flat.test.cjs` 19 项、`plugin.test.cjs` 24 项通过 |
| 整块贴图底色改取 boundary 自身（C12） | 旧行为取父级色：`actual: '#336699', expected: '#ffffff'`（`plugin.test.cjs`）；近似底色用例 `The input did not match the regular expression /背景为近似色/. Input: '图层混合模式「MULTIPLY」'` | `plugin.test.cjs` 24 项通过 |
| 角度／菱形渐变不再静默降级（C13） | 旧行为不写降级原因：`actual: undefined, expected: /角度／菱形渐变/`（`plugin.test.cjs` 的 `fillDegraded`） | `plugin.test.cjs` 24 项通过 |
| `exportAsync` 补 `useAbsoluteBounds`（C12） | 首次全量跑测即红：`+ useAbsoluteBounds: true` 与旧断言深比较不符（`plugin.test.cjs`） | 断言改后通过 |
| 字体失败类型统一（B7） | 首次全量跑测即红：`The "string" argument must be of type string. Received type undefined`（`font-runtime.test.cjs` 读旧字段 `failures[0].message`） | 改用 `reason` 后通过 |
| 面板不按 `kind` 重数（B8） | 浏览器面板用例先红后改断言：`Expected: "有缺项导出 · 2 项", Received: "有缺项导出 · 1 项"`——未匹配字族不再计入缺项，面板改读生成器的 `issueCounts` | `export.spec.cjs` 10 项通过 |
| 回落验证（去重类改动 B3／B4／B5／B6／B9） | 这些是等价重构，没有「行为由红转绿」的切片；由既有 114 项 Node + 23 项 Playwright 全绿守住输出不变，另加 `paint.test.cjs` 锁住唯一分类实现 | 全绿 |

测试过程中修正的**实现**问题：`GradientPaint` 在 Figma 类型里是联合成员而非独立接口，`paint is GradientPaint` 不能直接作类型谓词——改用 `Extract<Paint, { type: 'GRADIENT_*' }>` 的局部联合类型做收窄；`borderRadiusCss` 统一后生成器与图片填充共用 3 位小数格式，整数值输出不变。

### #67 最终验收

| 命令 | 结果 |
| --- | --- |
| `npm ci`（插件目录） | 通过，added 14 packages，0 漏洞 |
| `npm run typecheck` | 通过，无输出 |
| `npm run build`（空 `fonts/`） | 通过；插件产物 0.90 MB（code 0.03 + ui 0.87），上限 40.00 MB，未内嵌字体；新增 `dist/paint.cjs` |
| `node --test tests/*.test.cjs` | **126 项通过，0 失败，0 skip** |
| `npx playwright test` | **24 项通过，0 失败** |
| `npm test` | 全部通过：**Node 126 / 0，浏览器 24 / 0** |
| `git merge selection-html-export`（功能提交之后） | 见本节末尾的合并记录 |

用例分布：`generator.test.cjs` 16、`assets.test.cjs` 12、`plugin.test.cjs` 24、`text.test.cjs` 7、`fonts.test.cjs` 7、`subset.test.cjs` 5、`font-runtime.test.cjs` 4、`build.test.cjs` 4、`manifest.test.cjs` 2、`flat.test.cjs` 19、`flat-export.test.cjs` 7、`report.test.cjs` 17、`paint.test.cjs` 3，合计 126；浏览器 `export.spec.cjs` 10、`assets.spec.cjs` 5、`flat.spec.cjs` 4、`text.spec.cjs` 5，合计 24。

### #67 关键断言与证据

- **去重**（B3／B4／B5／B6／B7／B8／B9）：`src/paint.ts` 是填充分类与混合模式谓词的唯一实现，主线程三处与 `flat.ts` 都调用它；`src/css.ts` 的 `borderRadiusCss` 同时供图层样式与图片填充使用；`renderStage`／`renderLayer`／`renderTextLayer` 共用 `renderElement` + `elementInnerMarkup`；字体失败只有 `FontFailure { family, style, reason }` 一个类型；`ExportReport` 的 `issues` 与 `issueCounts` 由四份缺项清单一次派生，面板直接读计数；报告用例与整块贴图用例共用 `tests/fixtures.cjs`，`assets.spec` 与 `flat.spec` 共用 `tests/browser/panel.cjs`。
- **`#dom` 粒度（C10）**：`#dom 面板 → 卡片（GROUP）→ 混合层` 时，目标为「卡片」而不是混合层；原因含「#dom 祖先迫使以子树为单位贴图（面板 #dom 保持 DOM）」；问题层直接挂在 `#dom` 祖先下时边界退回到它自己。原因经快照进入 `flatLayers`、`data-flat-reason` 与元数据。
- **未匹配字族口径（C11）**：`missingFonts` 照常列出（含 usedBy），但 `complete: true`、`issues: []`；只有 `fontFailures` 才让导出变成「有缺项」；面板同时显示「未匹配字族」行与「完整导出」，不再把字族名混进缺项清单。
- **整块贴图底色（C12）**：boundary 自身是不透明纯色时直接取它（测试里 `#ffffff`，不再是父级 `#336699`）；boundary 是渐变时取首个色标为近似色（`#ff0000`），原因追加「背景为近似色（图层自身不是不透明纯色，用 #ff0000 铺底）」；`exportAsync` 设置含 `useAbsoluteBounds: true`。
- **角度渐变降级（C13）**：默认按 #65 整块贴图；被 `#dom` 强制拆 DOM 时快照带 `fillDegraded`，生成器把它列为 `degradedPaints` 与 `paint` 缺项，面板缺项清单标「填充降级」，隐藏层的降级不记缺项。
- **圆角统一后输出不变**：既有 `border-radius:12px 0px 8px 4px`、`border-radius:6px` 断言仍通过，Chromium 里 `border-radius` 仍为 `8px`。

### 有意偏差（待人工确认）

- **模糊不触发整块贴图**：与 #59／#65「图层模糊或背景模糊触发整块贴图」的措辞不同。本插件对普通 `LAYER_BLUR`／`BACKGROUND_BLUR` 继续用 CSS `filter`／`backdrop-filter` 还原，只有渐进模糊或模糊与混合模式／蒙版叠加时才贴图。理由（CSS 版在目标浏览器里等价、整块贴图会丢文本与结构可编辑性）与触发条件已写进 README「与规格的有意偏差」一节。
- **状态**：这是**有意偏差，待人工确认**。自动化测试只能证明规则与产物按上述口径工作；目标浏览器等价性与真实设计稿观感仍需人工核对，不能据此声称规格已完全满足。

### 合并集成分支记录

- 功能与文档提交为 `dc7456e`（`refactor(export): 收敛重复判定与报告构建，修正 #dom 粒度、字体缺项口径与贴图背景（评审修复）`）。
- 在该提交之后执行 `git merge selection-html-export`，输出 `Already up to date.`：集成分支仍为 `f9dc8f4`（#66 的合并提交），本轮没有新提交，因此没有发生内容合并与冲突。
- 合并后按同一组命令复跑：`npm run typecheck` 通过；`npm test` 为 **Node 126 / 0、浏览器 24 / 0**，全绿（构建产物 0.90 MB，未内嵌字体）。
- 本记录补写在功能提交之后的文档提交里，没有改动任何代码或测试。

## #63 图片素材（已合并到集成分支）

### 范围与改动分区

- 本票 `ticket-63-images`，工作树 `.agents/worktrees/t63-images`；提交 `f042437`，验证记录提交 `6aca925`。
- 与并行 #64 的约束：新逻辑集中在 `src/assets.ts`；`generator.ts` 只加最小钩子（导入并 re-export 素材助手、`RenderState.assets`、`renderLayer`／`renderStage` 各一行 `imageFillMarkup(...)`、`styleSheet` 末尾 `assetDeclarations` 参数、`renderMetadata` 的 `assets` 参数、报告里 `assets／downscaled／missingAssets`），不重排函数顺序、不改现有导出名；`code.ts` 只补图片字段与 `postImageAssets`。

### TDD 过程（实际观察到的失败）

| 切片 | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 去重与无图片声明 | `expected: 1, actual: 0`（一条素材声明都没有）；`undefined !== []`（报告还没有 `missingAssets`） | 2 项通过 |
| 四种 scaleMode／旋转／降采样／缺项／行内样式 | 与实现同轮补齐后首跑即通过（该片没有观察到红灯，如实记录） | `assets.test.cjs` 12 项通过 |
| 主线程取字节与分批 | `实际 [] !== ['hash-good']`（没有素材消息）；跨 vm 域取不到 `Error.message`；测试自己传错 `latest()`；跨域数组 `deepStrictEqual` 报原型不同 | `plugin.test.cjs` 12 项通过（含 #64 前的 7 项） |
| 浏览器产物与面板 | `Expected substring: "缺项"` / `Received: "导出完成，但有 1 张素材缺失，其余已内嵌。"`（断言与实现文案不一致，改断言） | `assets.spec.cjs` 4 项通过 |

测试设计过程中修正的**实现缺陷**：FILL／FIT 带 90° 旋转时，内层元素尺寸一开始按「旋转后的图片尺寸」算，会把 4:2 的图片拉伸成 2:4；改为「内层保持图片原始宽高比、旋转交给 `transform`」。

测试自身修正：`node:vm` 跨 realm 的数组原型不同，改用 `Array.from(...)` 再断言；跨 realm 的 `error instanceof Error` 拿不到 message，主线程改用不依赖 `instanceof` 的取消息方式。

### #63 最终验收（其分支上）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，无输出 |
| `npm run build` | 通过 |
| `node --test tests/*.test.cjs` | 42 项通过，0 失败 |
| `npx playwright test` | 12 项通过，0 失败 |
| `npm test` | 全部通过：Node 42 / 0，浏览器 12 / 0 |

用例分布：`generator.test.cjs` 16、`assets.test.cjs` 12、`plugin.test.cjs` 12、`manifest.test.cjs` 2，合计 42；浏览器 `export.spec.cjs` 8、`assets.spec.cjs` 4，合计 12。

### #63 关键断言与证据

- 两个图层引用同一 hash：`--asset-01` 只声明一次、`var(--asset-01)` 出现两次；三张图（A、B、A 再用）声明 2 条并按首次出现编号。
- 无图片填充时没有 `--asset-`、没有 `data:image`，报告 `assets=0`、`downscaled=[]`、`missingAssets=[]`。
- `FILL → cover`、`FIT → contain` 居中且 `no-repeat`；`CROP`（`imageTransform=[[0.5,0,0.25],[0,0.5,0.1]]`、图层 400×200）导出 `background-size:800px 400px`、`background-position:-200px -40px`；`TILE`（原始 128×64、`scalingFactor=0.5`）导出 `64px 32px` 平铺。
- CROP 的矩阵路径（归一化 90° 旋转）导出内层 `transform:matrix(0, -1, 1, 0, -200, 200)`，两列长度相等（等比、无拉伸）；FILL 旋转的内层保持素材宽高比。
- 降采样：`planDownscale(8192,4096) → 4096×2048`、`(5000,2500) → 4096×2048`；真实 4200×8 PNG 在面板里降成 4096×8（读 IHDR 验证）并写入报告。
- 单张缺项只记 `missingAssets`，快照与其余素材照常；小图按原始字节内嵌（2×1 PNG 字节完全相等，未重编码）；行内样式不含 base64／data URI。
- 主线程消息顺序为 `snapshot → assets（可多批）→ assets-done`，20 张素材拆成多批（单批上限 16 张）。

## #64 文本与字体

### 范围与环境

- 本票：`ticket-64-text`，工作树 `.agents/worktrees/t64-text`；基线 `b5454e7`；功能提交 `0bafa49`。
- 依赖：`fontkit@3.0.0`（`npm install --save-dev --save-exact fontkit@3.0.0`）。
- 字体来源：`C:\Windows\Fonts` 的 `simhei.ttf`、`simsun.ttc`、`arial.ttf`；这些字体**没有提交入库**，验证完即删除 `fonts/` 并重建空字体产物。

### 可行性验证（先做，未跳过）

1. **Node 环境**：`fontkit.create(simhei.ttf)` 读到 `SimHei / Regular`、`numGlyphs=28562`；`createSubset().encode()` 对 8 个字符产出 2315 字节。
2. **发现 fontkit 子集的硬伤**：子集字节重新解析后 `familyName=null`、`numGlyphs=8`、**没有 cmap、没有 name**，`glyphForCodePoint()` 直接抛错。fontkit 的 `Subset.encode()` 输出是给 PDF 内嵌的裸 sfnt，浏览器无法把字符映射到字形。
3. **补表后 Chromium 验证**：给子集补回 `cmap`（format 4 + format 12）、`name`、`OS/2`、`post` 并重算校验和；Chromium `document.fonts.check('64px "T64Subset"') === true`，Canvas 对 13 个汉字的 `measureText` 为 `736px`，与原始字体 advance 之和（2944 / unitsPerEm 256 × 64）完全一致。
4. **UI 环境（null-origin iframe）**：fontkit + 探测入口打成 787KB browser IIFE，放进 `sandbox="allow-scripts"`（无 `allow-same-origin`）的 iframe，`postMessage` 传真实字体 base64；返回 `{family:"SimHei", style:"Regular", bytes:1943}`。UI 原生有 `atob`／`TextEncoder`／`TextDecoder`，无需 shim。
5. **主线程环境（node:vm，模拟 Figma 沙箱）**：同一份 bundle 在无 DOM 的 `node:vm` 里跑不起来——初始化先缺 `atob`，补后缺 `TextEncoder`，再补后缺 `TextDecoder`。
6. **结论：fontkit 最终跑在 UI 线程（Figma 的 null-origin iframe）**；构建期在 Node 里只用 fontkit 读 family/style，主线程不引入 fontkit。

真实构建链路人工验证（验证后删除 `fonts/`）：

- `fonts/fallback-simhei.ttf` 下 `npm run build` 输出：
  ```
  字体：fallback-simhei.ttf → SimHei / Regular · 9.29 MB（兜底）
  插件产物：13.25 MB（code 0.01 MB + ui 13.23 MB），字体 1 个字面，上限 40.00 MB。
  ```
- Playwright 直接打开这份真实带字体包的 `dist/ui.html`，发含 SimHei 与 PingFang SC 两个文本节点的快照：面板 `内嵌 1 个字面 · 未匹配 1 个`、`PingFang SC（兜底层）`；导出稿 21365 字节、含 `@font-face`、第二节点 `data-font-missing="PingFang SC"`；打开导出稿后 `document.fonts.check('24px "SimHei"') === true`，兜底层 computed `font-family: SimHei, sans-serif`。

### 改动分区（并行开发约束）

- 新逻辑集中在新模块：`src/fonts.ts`（family 匹配、字符分组、missingFonts，纯函数）、`src/subset.ts`（fontkit 子集化 + sfnt 补表）、`src/font-runtime.ts`（UI 运行时）、`src/fontkit.d.ts`（类型声明）。
- `generator.ts` 只加最小钩子：顶部导入、`GenerateInput.fonts`、`RenderState` 增加 `fontPlan`／`fontVariables`、`renderLayer` 开头一行文本分支、`renderMetadata` 尾部 `fonts` 参数、`styleSheet` 尾部字体参数、`generateExport` 里算字体计划与筛选实际用到的字体；未重排现有函数顺序、未改现有导出名。
- `code.ts` 只新增 `readText`／`readTextColor`／`firstStyledSegment` 并让 `snapshotNode` 填 `text`；`ui.html` 只把字体子集化插到 `finishExport` 的生成前，并加字体报告两行；`build.mjs` 增加字体包读取、注入与体积上限。

### TDD 过程（实际观察到的失败）

| 切片 | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 文本真实渲染 | `The input did not match />你好，世界</`（文本节点当时只输出空 `div`） | `text.test.cjs` 第 1 项通过 |
| 文本样式换算 | 与渲染同轮实现，首跑即通过（未观察到红灯，如实记录） | 3 项通过 |
| 字体匹配与兜底 | 与生成器钩子同轮实现，首跑即通过（未观察到红灯，如实记录） | 7 项通过 |
| 主线程文本快照 | `actual: undefined`（快照没有 `text` 字段） | `plugin.test.cjs` 9 项通过（#64 部分 2 项） |
| 字体子集化 | 先因 `dist/subset.cjs` 不存在整文件失败；实现后 `familyName` 解析成 `'\x00\x00￪\f\x00\x00'`，定位到 name 表字符串偏移写成了绝对偏移（应相对字符串存储区起点），修正后通过 | `subset.test.cjs` 5 项通过 |
| 字体运行时 | `blobs: []` 与 `{}` 不相等（JSON 数组被当成对象），收紧类型判断后通过 | `font-runtime.test.cjs` 4 项通过 |
| 构建期字体包与体积上限 | 空字体目录用例失败：字体包 JSON 多带了内部 `sizes` 字段；序列化对象与内部统计分开后通过 | `build.test.cjs` 4 项通过 |
| 浏览器文本与字体 | 面板用例 `#report-missing-row` 期望隐藏却可见：`.report > div { display:flex }` 覆盖 `hidden`；补 `[hidden]` 规则后通过（合并后改为 `.report > div[hidden]`） | `text.spec.cjs` 5 项通过 |
| 字体匹配纯函数 | 与实现同轮完成，首跑即通过（未观察到红灯，如实记录） | `fonts.test.cjs` 7 项通过 |

测试过程中修正的**实现**问题：

- fontkit 子集缺 cmap/name/OS2/post，必须补表；name 表字符串偏移相对字符串存储区，不是相对表头。
- 行内 `style` 里的 `font-family` 用双引号会提前闭合 HTML 属性；改用单引号 CSS 字符串（`cssStringSingle`）。
- 面板未匹配字族行被 `.report > div { display:flex }` 覆盖 `hidden`，补显式 `[hidden]` 规则（合并后采用 #63 的通用 `.report > div[hidden]`）。

### #64 最终验收（合并 #63 之后）

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck`（`tsc --noEmit`） | 通过，无输出 |
| `npm run build`（空 `fonts/`） | 通过；打印「字体目录 fonts/ 不存在」；插件产物 0.87 MB（code 0.02 + ui 0.86），上限 40.00 MB；生成 `dist/code.js`、`dist/code-v1.js`、`dist/generator.cjs`、`dist/fonts.cjs`、`dist/subset.cjs`、`dist/font-runtime.cjs`、`dist/ui.html`、`dist/ui-v1.html` |
| `node --test tests/*.test.cjs` | 71 项通过，0 失败，0 skip（本机字体齐全） |
| `npx playwright test` | 17 项通过，0 失败 |
| `npm test` | 全部通过：Node 71 / 0，浏览器 17 / 0 |

`npm test` 实际尾部：

```
ℹ tests 71
ℹ pass 71
ℹ fail 0
ℹ skipped 0

Running 17 tests using 1 worker
  ok 1 … 图片填充的导出稿仍是单文件：data URI 只在样式表里，四种 scaleMode 在 Chromium 里生效
  ok 2 … 面板素材 › 面板接收图片字节后导出稿内嵌 data URI，面板显示素材数
  ok 3 … 面板素材 › 超过 4096 像素的素材在面板里降采样，报告记录前后尺寸
  ok 4 … 面板素材 › 单张素材缺失时面板显示缺项，导出稿照常产出其余图片
  ok 5 … 产物双击可打开：无外部请求，单屏结构、图层名与节点 ID 齐全
  ok 6 … 默认等比缩放并居中，1:1 与适应窗口可以来回切换
  ok 7 … 说明浮层默认折叠，可展开、可收起
  ok 8 … 末尾元数据可在浏览器里解析，且不含 Figma 链接
  ok 9 … 保真样式在 Chromium 里生效：渐变、圆角、投影、旋转、虚线、裁剪、隐藏层与颜色变量
  ok 10 … 面板 › 非法选区只提示请只选一个 Frame，且不产生文件
  ok 11 … 面板 › 选中一个 Frame 后可导出并下载真实导出稿，面板显示图层数与体积
  ok 12 … 面板 › 主线程拒绝导出时，面板显示原因且不提供下载
  ok 13 … 文本在浏览器里是真实可选文本，字号／行高／字重／字距／对齐／字色与设计稿一致
  ok 14 … 子集字体在 Chromium 里真的加载并渲染真实字形
  ok 15 … 匹配不到的字族在浏览器里用兜底字体渲染，并标出原字族名
  ok 16 … 面板 › 字体目录为空时面板说明未放置字体，并列出未匹配字族
  ok 17 … 面板 › 构建产物带字体包时，面板导出会按本屏字符子集化并内嵌字体

  17 passed
```

用例分布：`generator.test.cjs` 16、`assets.test.cjs` 12、`plugin.test.cjs` 14、`text.test.cjs` 7、`fonts.test.cjs` 7、`subset.test.cjs` 5、`font-runtime.test.cjs` 4、`build.test.cjs` 4、`manifest.test.cjs` 2，合计 71；浏览器 `export.spec.cjs` 8、`assets.spec.cjs` 4、`text.spec.cjs` 5，合计 17。

### #64 关键断言与证据

- **文本还原**：文本元素正文即原文且 `data-text` 同时保留；`font-size:24px`、`line-height:32px`、`font-weight:700`、`letter-spacing:2px`、`text-align:center`、字色走 `--color-NN`；行高 `150%`／`AUTO → normal`、百分比字距 `5% × 20px = 1px`、垂直对齐 `flex-end`、`textCase → uppercase/capitalize`。
- **转义**：`<img src=x onerror="alert(1)"> & '引号'` 在 `data-text` 与正文里都转成实体，页面里没有真的 `<img>`／可执行 `onerror`；换行保留并用 `white-space: pre-wrap`，不改写成 `<br>`。
- **字体匹配**：family 忽略大小写与首尾空白，style 精确 → Regular → 第一张；匹配不上时 `FallbackSans` 渲染且 `data-font-missing="PingFang SC"`，报告 `missingFonts: [{family:'PingFang SC', usedBy:'副标题'}]`，同族多图层合并 usedBy。
- **字体目录为空**：不产生 `@font-face`，文本 `font-family:'Microsoft YaHei', sans-serif` 并带 `data-font-missing`，报告列出字族，导出仍完成。
- **子集化**：SimHei 整包 9.29MB，`你好ABC` 子集小于 100KB（实测约 5KB 级）；重新解析子集 `numGlyphs <= 6`、有 cmap、`你/好/A/B/C` 有字形、未使用的 `Z` 映射到 0；`simsun.ttc` 按 PostScript `SimSun` 选面成功。
- **浏览器真实渲染**：`document.fonts.check('24px "SimHei"') === true`；Canvas 256px 字号量「你好」为 `512px`，与 fontkit advance（各 256 / unitsPerEm 256）一致；下载的导出稿重新打开也能加载该字体。
- **构建**：空字体目录注入 `{faces:[],blobs:{}}`；放入 `arial.ttf` 后日志打印 `字体：arial.ttf → Arial` 与体积；`FONT_LIMIT_BYTES=1024` 时构建非 0 退出，提示含「构建失败」「超过」「上限」「arial.ttf」。
- **字体不入库**：`.gitignore` 含 `fonts/`；`git ls-files` 里没有 `.ttf/.otf/.ttc/.woff/.woff2`（不含 `node_modules`／`dist`）。
- **面板**：空字体目录显示「未放置字体，使用系统字体名」；带字体包显示「内嵌 1 个字面 · 未匹配 0 个」；未匹配时列出「字族（使用它的图层名）」，与 #63 的「缺项」行互不覆盖。

## 合并集成分支（#64 最后一步）

- #64 功能提交 `0bafa49` 之后执行 `git merge selection-html-export`。集成分支此时已从 `b5454e7` 前进到 `7611050`（#63 图片素材的合并提交），因此**本次合并真实发生了内容合并与冲突**，不再是 `Already up to date`。
- 冲突文件与处理方式：
  - `src/generator.ts`：`GenerateInput` 同时保留 `fonts` 与 `assets／missingAssets`；`RenderState` 同时保留 `fontPlan／fontVariables` 与 `assets`；`renderMetadata` 同时保留字体清单与 `assets` 计数；`styleSheet` 同时保留字体参数与 `assetDeclarations`；`generateExport` 同时算字体计划与素材表，报告同时保留 `missingFonts`、`downscaled`、`missingAssets`。没有重排现有函数顺序，没有改现有导出名。
  - `code.ts`：import 块两边都保留（`styleWeight` 与 `collectImageUsages`）。
  - `ui.html`：快照后仍走 #63 的「素材批次 → assets-done → finishExport」流程；字体子集化插在 `finishExport` 调生成器之前；报告里 #63 的「素材数／降采样／缺项」与 #64 的「字体／未匹配字族」分成不同行、不同 id（字体行用 `report-fonts`／`report-font-missing*`），状态栏同时汇总素材缺项与字体子集化失败。
  - `tests/plugin.test.cjs`：两边各自追加的测试都保留（删掉冲突标记，并补回 #64 测试块末尾的 `});`）。
  - `README.md`／`VALIDATION.md`：两边内容都保留，合并成一份同时覆盖 #63 与 #64 的文档。
- 合并后按同一组命令复跑：`npm run typecheck` 通过；`npm test` 为 **Node 71 / 0、浏览器 17 / 0**，全绿。合并提交为 `Merge branch 'selection-html-export' into ticket-64-text`（本分支最新一次提交）。

## #65 整块贴图层

### 范围与改动分区

- 本票：`ticket-65-flat`，工作树 `.agents/worktrees/t65-flat`；基线 `1dab1c0`（集成分支 `selection-html-export`，已含 #60／#62／#63／#64）；功能提交 `672493a`。
- 新模块 `src/flat.ts`：整块贴图判定纯函数（触发原因、最小可完整渲染祖先、`#flat`／`#dom` 覆盖、实例 400 节点阈值、目标合并），`build.mjs` 额外产出 `dist/flat.cjs` 供 Node 测试直接调用。
- `code.ts`：把节点压成判定事实、跑 `planFlatten`、命中子树在快照里收成 `FLAT` 节点；位图用 `node.exportAsync` 导出后以 `flat:<id>` 的假 hash 混进 #63 素材管线，并计算 UI 合成用的父级底色。导出仍只读画布。
- `src/generator.ts`：`FLAT` 节点渲染成单个 `layer-flat` 元素（根帧是 `stage-flat`），带 `data-flat`／`data-flat-reason`，子树不再展开；报告与元数据写 `flatLayers`。
- `ui.html`：新增「整块贴图」报告行；`prepareAsset` 对 `flat:true` 的素材先用 canvas 铺不透明底再重编码 PNG（超过 4096 像素沿用 #63 降采样）。
- `build.mjs`：新增 `dist/flat.cjs`。

### TDD 过程（实际观察到的失败）

| 切片 | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 判定纯函数 | 首跑 `Cannot find module '../dist/flat.cjs'`；补实现后 4 项失败：同一目标被后一个条目覆盖（蒙版／布尔与 MULTIPLY 原因丢失）、`0 !== 1`（同面板多问题未合并）、`2 !== 1`（祖先目标未吸收后代）、实例目标退成根 `'1:0' !== '2:0'` | `flat.test.cjs` 18 项通过 |
| 生成器整块贴图 | 5 项失败：`class="layer"` 不含 `layer-flat`、缺 `data-flat`、stage 没有整块标记、元数据没有 `flatLayers` | `flat-export.test.cjs` 6 项通过 |
| 主线程判定与导出 | 5 项失败（快照没有 `isFlat`、没有 `exportAsync` 素材）；另 `deepStrictEqual` 在跨 vm realm 比较 settings 对象时因原型不同失败；`tsc` 报 `stop` 隐式 any 与 `Partial<SceneNode>` 上没有 `isMask` | `plugin.test.cjs` 21 项通过（含 #63／#64 既有项） |
| 浏览器产物与面板 | 2 项失败：`#report-flat-row` 不存在；位图层 `boundingBox` 受画布等比缩放影响（`Expected difference: < 0.05`，实际差 156px，改为读布局像素） | `flat.spec.cjs` 3 项通过 |

测试过程中修正的**实现**问题：

- 合并阶段先查「同一目标」再查「祖先目标」：否则同一面板里的多个问题会互相覆盖，只剩最后一个原因。
- 实例规模保护改成「硬目标」：后代触发向上找边界时先在实例处截断，否则实例内部的混合模式会把目标推到外层 Frame，整棵实例反而不贴。
- 不可见图层不参与判定、也不能当位图边界，避免隐藏层触发多余位图。
- `hasOpaqueBackground` 的回调参数显式标注为 `Paint`，`isMask` 用结构化断言读取（`SceneNode` 联合里并非每个成员都有该属性）。

### #65 最终验收

| 命令 | 结果 |
| --- | --- |
| `npm install`（插件目录） | 通过，14 个包，0 漏洞 |
| `npm run typecheck` | 通过，无输出 |
| `npm run build`（空 `fonts/`） | 通过；插件产物 0.89 MB（code 0.03 + ui 0.86），上限 40.00 MB；新增 `dist/flat.cjs` |
| `node --test tests/*.test.cjs` | 102 项通过，0 失败，0 skip |
| `npx playwright test` | 20 项通过，0 失败 |
| `npm test` | 全部通过：Node 102 / 0，浏览器 20 / 0 |

用例分布：`generator.test.cjs` 16、`assets.test.cjs` 12、`plugin.test.cjs` 21、`text.test.cjs` 7、`fonts.test.cjs` 7、`subset.test.cjs` 5、`font-runtime.test.cjs` 4、`build.test.cjs` 4、`manifest.test.cjs` 2、`flat.test.cjs` 18、`flat-export.test.cjs` 6，合计 102；浏览器 `export.spec.cjs` 8、`assets.spec.cjs` 4、`text.spec.cjs` 5、`flat.spec.cjs` 3，合计 20。

### #65 关键断言与证据

- **判定**：混合模式命中「最近的不透明 Frame」而不是问题层本身；没有不透明 Frame 时退到根；旋转 Frame 与半透明 Frame 不作边界；蒙版／布尔组合、噪点／纹理／玻璃、图案／视频／角度渐变／图片滤镜／填充混合模式／图片与其它填充叠加／多张图片各自触发；普通模糊不触发，模糊叠加混合模式／蒙版与渐进模糊触发；`#flat` 目标为自身、`#dom` 取消自身触发、`#dom` 祖先把目标压回问题层；401 节点实例整块而含自己 400 个节点不触发；同一祖先合并原因并去重；祖先目标吸收后代条目；隐藏图层不触发。
- **主线程**：`#flat`／`#dom` 后缀分别进入快照与保持 DOM；401 节点实例的快照 `children` 为空；`exportAsync` 收到 `{format:'PNG', constraint:{type:'SCALE',value:1}, contentsOnly:false}`；整块素材带 `flat:true` 与父级填充色 `#336699`；导出失败只写 `assets-done.missing`（`整块贴图导出失败：boom`），快照照常。
- **生成器**：位图层是 `div.layer-flat`，带 `data-flat="1"` 与转义后的 `data-flat-reason`，子层节点不再出现；`--asset-01` 只声明一次、两处引用共用；没有触发时无 `data-flat`／无 `--asset-`；根帧整块时 stage 带 `stage-flat`，图层数为 1；缺位图时图层与 `flatLayers` 仍保留，缺项进 `missingAssets`（#66 起真实主线程会带 `kind: 'node'`，进 `nodeExportFailures`；旧夹具不带 kind 时按素材缺项兼容）；元数据 `flatLayers` 与报告一致。
- **浏览器**：整块位图层保持 100×60 设计尺寸、data URI 只在样式表、元数据可解析；面板收到全透明 RGBA PNG 后内嵌的是重编码 PNG，逐像素最小 alpha 为 255、左上角为 `[51,102,153,255]`（父级底色），报告显示「1 个 · 叠加面板」；未触发时报告行隐藏。

## #66 导出报告、面板交付与文档

### 范围与改动分区

- 本票：`ticket-66-delivery`，工作树 `.agents/worktrees/t66-delivery`；基线 `d2389fe`（集成分支 `selection-html-export`，已含 #60／#62／#63／#64／#65）。
- `src/generator.ts`：`ExportReport` 新增 `complete` 与 `issues`（缺项分素材、节点导出、字体三类）、`nodeExportFailures`；末尾元数据同步写 `complete`／`hiddenLayers`／`skippedLayers`；可见空容器图层跳过渲染并记入 `skippedLayers`，图层数不再计它；缺项按 `assets.missing` 的 `kind` 分流。
- `src/assets.ts`：`MissingAsset` 增加 `kind: 'asset' | 'node'`（缺省按 asset 兼容旧消息），缺项表按 hash 保留种类。
- `src/prompt.ts`：新增 `promptText(version)`——七段提示词的唯一纯文本源；HTML 顶部注释改成整段原文的单个注释块，「复制提示词」与它同源。
- `code.ts`：图片取字节失败标 `kind: 'asset'`，整块贴图位图导出失败标 `kind: 'node'`；导出流程不变（单项失败仍继续）。
- `ui.html`：新增屏数、完整性、缺项清单、隐藏图层、跳过图层报告行；新增「复制提示词」按钮（Clipboard API，失败退回隐藏 textarea + `execCommand`）；字体子集化失败以 `fontFailures` 传给生成器。
- 文档：插件 README（构建／导入／使用／能力边界／验证／未验证项＋真实客户端三步清单）、本文件、`tools/figma-tools/README.md`、`tools/figma-tools/AGENTS.md`、根 `GLOSSARY.md`。
- 测试：新增 `tests/report.test.cjs`（12 项）；`tests/generator.test.cjs` 的提示词注释结构断言与一处空容器夹具按新行为调整；`tests/plugin.test.cjs` 补 `kind` 断言；`tests/browser/export.spec.cjs` 新增 2 项面板用例；`tests/browser/assets.spec.cjs` 新增 1 项面板解码失败用例。

### TDD 过程（实际观察到的失败）

| 切片 | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 报告完整性（先写测试） | `report.test.cjs` 首跑 11 项全红；首条 `actual: undefined, expected: true`（`report.complete` 尚不存在），后续缺 `issues`／`nodeExportFailures`／`skippedLayers` 内容 | `report.test.cjs` 12 项通过 |
| 提示词单一来源 | 顶部注释改成单个正文块后，`generator.test.cjs` 报「七段说明都要写进顶部注释」（旧断言要求 ≥14 个注释体，实际 3 个）；`report.test.cjs` 的注释提取拿到完整正文 | `generator.test.cjs` 16 项通过 |
| 跳过空容器 | `generator.test.cjs` 报「找不到节点 1:12 的图层元素」：夹具里的内层 Frame 无子层、无填充，按新规则被跳过；给夹具补填充色后测试语义仍成立 | 16 项通过 |
| 缺项分类（主线程） | `plugin.test.cjs` 3 项失败：`actual: undefined, expected: 'asset'`（图片取字节失败 ×2）、`expected: 'node'`（整块贴图导出失败） | `plugin.test.cjs` 21 项通过 |
| 字体缺项文案 | 首次断言写成 `/字体子集化失败：坏字体/`，实现输出是「字体子集化失败，已降级为系统字体：坏字体」；按实现口径修正断言，并补「同一字族不重复记两条」用例 | 通过 |
| 面板与复制提示词 | 面板用例在 UI 实现完成后新增，首跑即通过（本次红灯只出现在前四条接缝）；未观察到 UI 侧失败 | `export.spec.cjs` 10 项、`assets.spec.cjs` 5 项通过 |

### #66 最终验收

| 命令 | 结果 |
| --- | --- |
| `npm install`（插件目录） | 通过，added 14 packages，0 漏洞 |
| `npm run typecheck` | 通过，无输出 |
| `npm run build`（空 `fonts/`） | 通过；插件产物 0.90 MB（code 0.03 + ui 0.87），上限 40.00 MB，未内嵌字体 |
| `node --test tests/*.test.cjs` | 114 项通过，0 失败，0 skip |
| `npx playwright test` | 23 项通过，0 失败 |
| `npm test` | 全部通过：Node 114 / 0，浏览器 23 / 0 |
| `git merge selection-html-export`（功能提交之后） | `Already up to date.`——集成分支仍为 `d2389fe`，没有新提交；合并后复跑 `npm test` 仍为 Node 114 / 0、浏览器 23 / 0 |

用例分布：`generator.test.cjs` 16、`assets.test.cjs` 12、`plugin.test.cjs` 21、`text.test.cjs` 7、`fonts.test.cjs` 7、`subset.test.cjs` 5、`font-runtime.test.cjs` 4、`build.test.cjs` 4、`manifest.test.cjs` 2、`flat.test.cjs` 18、`flat-export.test.cjs` 6、`report.test.cjs` 12，合计 114；浏览器 `export.spec.cjs` 10、`assets.spec.cjs` 5、`flat.spec.cjs` 3、`text.spec.cjs` 5，合计 23。

### #66 关键断言与证据

- **完整性**：完整导出 `complete: true`、`issues` 为空；素材缺项／节点缺项／字体缺项各自 `complete: false`，`issues.kind` 分别为 `asset`／`node`／`font`；同一字族的子集化失败只记一条（`missingFonts` 仍保留 usedBy 供面板单列）。
- **单项失败不中断**：素材缺项时其余图层照常产出（`data-layer="正常块"`），缺图图层保留结构但没有 `--asset-`；节点位图失败时 `data-flat` 与 `flatLayers` 仍在，缺项进 `nodeExportFailures`；面板解码失败时好图照常内嵌（`--asset-01`），坏图图层保留结构。
- **各清单真实反映输入**：一个夹具同时含整块贴图、8192×4096 大图、未匹配字族、隐藏层与空容器，报告分别给出 `flatLayers`／`downscaled`／`missingFonts`／`hiddenLayers`／`skippedLayers`，`layers` 为 5（跳过层不计、隐藏层计入）。
- **跳过图层口径**：可见空容器不进 DOM、进 `skippedLayers`；隐藏空容器保留结构、进 `hiddenLayers`、不进 `skippedLayers`；跳过不算缺项（`complete: true`）。
- **复制提示词与文件一致**：Node 侧从导出稿注释块提取的正文 `=== promptText('v1')`；浏览器侧从真实下载稿提取同一段正文，点「复制提示词」后捕获的剪贴板文本与它逐字相等，且包含七段标题。
- **面板**：完整导出显示「完整导出」，缺项／隐藏／跳过行隐藏；有缺项时显示「有缺项导出 · 2 项」、`warn` 样式，缺项清单含素材名与字族名，隐藏与跳过行分别显示，状态栏同时出现「素材缺失」「字体缺项」。
- **元数据**：`complete`／`hiddenLayers`／`skippedLayers` 与报告一致；有缺项时元数据也是 `complete: false`。

### 真实客户端验收

真实 Figma 桌面端验收：**未执行**（本票无法操作真实客户端）。README 的「真实客户端验收（三步）」给出可复现的人工步骤（导入插件 → 选中一个 Frame 导出 → 打开导出稿核对），完成前不能把 Node／Playwright 结果当作真实客户端验收结论。

## fontkit 最终跑在哪里

- **UI 线程（Figma null-origin iframe）**：导出时按本屏字符子集化，`fontkit` 与 `src/subset.ts` 一起打成 `SelectionHtmlFontRuntime` 注入 `ui.html`。
- **构建期（Node）**：只在 `build.mjs` 里用 fontkit 读 family/style 与判断 CFF/OTF，不参与浏览器产物。
- **主线程（Figma 沙箱）**：不引入 fontkit；实测它需要 `atob`／`TextEncoder`／`TextDecoder` 三套 shim 才能在无 DOM 的 `node:vm` 里初始化，不作为交付路径。

## 未验证项

- **未在真实 Figma 客户端验收（各票结论都来自构建产物与替身）**：没有在 Figma 桌面端导入并打开面板，未核对 360 × 620 面板实际观感、真实选区下 Frame／Group／组件实例的 `type` 判定、真实 Frame 子树遍历（auto-layout、实例展开、嵌套 Group）、真实 `TextNode` 的 `fontName`／混合样式行为、下载按钮在 Figma iframe 里弹出的保存对话框，以及真实沙箱里注入 13MB+ 字体包 UI 的加载耗时。#66 的真实客户端三步清单已写进 README，但**没有执行**。
- **与真实设计稿的视觉一致度**：渐变、圆角、投影、旋转、虚线、图片缩放与文本排版都只有数值断言和 Chromium 对照，没有与 Figma 导出图逐像素比对。
- **文本排版**：自动换行、字符间距/字偶距微调、垂直基线与 CSS 的差异未核对；混合字体/混合字号只取第一段样式；删除线、下划线、链接、列表不还原。
- **字重与斜体**：字体包只有 Regular 时 Bold 由浏览器合成，未与 Figma 真实 Bold 字面比对；同一 family 多套 style 的选择只做了单测。
- **字体格式**：只实测 `.ttf`／`.ttc` 的 TrueType 字面；CFF/OTF 会跳过（未跑一条 CFF 的完整降级链路），`.woff`／`.woff2`、可变字体、彩色字体（COLR/CPAL）未实测；`.ttc` 的 `msyh.ttc` 等多字面集合没有走完整 UI 链路（`simsun.ttc` 只用子集函数验证）。
- **缺字形**：字体里没有的字符（emoji、生僻字）会被跳过并交给浏览器逐字回退，实际回退字体与观感未逐字核对。
- **字体包体积/内存**：9.29MB SimHei 实测 UI 解析 + 子集化约 1 秒；接近 40MB 上限的多套中文字体没有压测。
- **字体授权**：内嵌字体子集等于对外分发字体文件，商用字体可能有授权限制；插件不拦截。
- **clone 后无字体**：`fonts/` 不入库，clone 后必须自备字体才能导出带字体的 HTML；空目录降级路径已验证。
- **#63 图片遗留**：CROP 矩阵方向、图片旋转方向、TILE 平铺原点与 `scalingFactor` 缺省值、图片 `filters`／填充不透明度／混合模式、降采样画质、整屏大图的体积与 UI 内存峰值，均未在真实客户端核对。
- **#65 整块贴图遗留**：`contentsOnly:false` 在真实 Figma 里是否只并入同区域重叠内容、会不会带上同区域上层兄弟，未核对；界外阴影／外扩描边已补 `useAbsoluteBounds:true`（#67），但真实导出边界是否因此完整、旋转节点被强制 `#flat` 时位图朝向、遮罩图层导出结果、导出 PNG 的实际 alpha 分布、位图尺寸与快照宽高是否始终一致，均未核对。蒙版只按 `isMask`／布尔组合识别，更多「填充组合」可能漏判。大位图在 UI 线程解码／合成／重编码的耗时与内存峰值、整帧贴图后的 HTML 体积没有压测；`#dom` 粒度与近似底色原因已写进 `flatLayers`（#67），`#dom` 取消自身触发时被忽略的原因仍未进报告。
- **其余 #62 遗留**：auto-layout 坐标、旋转稿 `relativeTransform`、渐变/描边边界、模糊效果、上万个节点的规模（#65 的实例阈值只按节点数截断，未在真实大实例上验证性能）。
- **#66 真实客户端验收**：未执行。导入插件、真实选区导出、打开导出稿核对三步只写在 README，没有在 Figma 桌面端跑过；不能把 Playwright 面板用例当作客户端验收。
- **#66 复制提示词的真实剪贴板**：浏览器测试接管了 `navigator.clipboard.writeText` 来断言复制内容，未验证 Figma 插件 iframe 里 Clipboard API 是否可用；退回隐藏 textarea + `document.execCommand('copy')` 的分支没有在真实客户端触发过。「内容与文件一致」已被证明，「写进系统剪贴板」未证明。
- **#66 报告口径边界**：「跳过图层」只覆盖可见空容器（可见 Frame／Group，无子层且无填充／描边／效果／图片／文本）；零面积图层、被隐藏父级遮住的层、`#dom` 覆盖等情形没有进 `skippedLayers`。降采样按「内容齐全、只是分辨率受限」不计入缺项；这个口径没有经过真实使用者确认。面板在缺项／隐藏／跳过清单都很长时的折行、内部滚动与 `title` 悬停观感没有在真实 Figma 面板里核对。
- **两轴评审修复遗留（无独立 Issue）**：`#dom` 祖先的贴图粒度、boundary 自身底色、近似底色原因、角度渐变降级、未匹配字族口径都有单测与 Chromium 断言，但没有在真实 Figma 稿上核对；`useAbsoluteBounds:true` 是否真的把界外阴影／外扩描边完整带进位图、**绝对边界变大后位图仍按节点宽高显示是否导致缩放或裁切**、`contentsOnly:false` 的实际合成范围、渐变 boundary 的近似色与真实渐变的色差均未验证。`#dom` 取消自身触发时被忽略的原因仍只留在判定结果 `skipped` 里、没有进面板报告；`degradedPaints` 只在 `#dom` 覆盖角度／菱形渐变时产生，真实稿里是否还有其它必须记录的降级（例如渐变描边）没有覆盖。实施层面的去重（`src/paint.ts`／`src/css.ts`／统一组装）由全量回归守着，但没有做代码审阅之外的架构复核。



## 真实导出反馈修复（#67）

使用者在真实 Figma 客户端导出 `圣诞礼物 · 活动主界面`（1280×720）后发现**图片全部不可见**，文字与布局正常。用真实导出稿定位到两个独立原因，都已在产物上复现并修复。

### 原因一：图片填充层没有尺寸

`<div class="fill-image">` 只带行内 `background-image` 等声明，样式表里**没有** `.fill-image` 规则。图层本身靠行内绝对定位，而填充层是普通块级元素，高度为 0，89 个填充元素全部不可见。

- 红：在 `tests/browser/assets.spec.cjs` 增加「填充层包围盒必须等于所属图层包围盒」的断言，实跑得到 `Expected: 204.8000030517578 / Received: 0`。
- 绿：`src/generator.ts` 的样式表补 `.fill-image { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }`，其余断言全部通过。

### 原因二：单个 CSS 声明超过约 2MB 被浏览器静默丢弃

补上规则后大部分图片恢复，剩下的整屏背景仍不显示。探针确认 `getComputedStyle(document.documentElement).getPropertyValue('--asset-01')` 返回空串，而 `--asset-02` 正常；该声明本身语法完整，base64 长 7,519,299 字符（2560×1440 PNG）。

实测上限（Chromium，同一个自定义属性，样式表与行内两种写法结果一致）：

| 值长度 | 解析结果 |
| --- | --- |
| 1,000,000 / 1,500,000 / 2,000,000 | 生效 |
| 3,000,000 / 4,000,000 / 5,000,000 / 7,500,000 | 整条丢弃，解析为空 |

因此「一张图写一条 CSS 变量」对大图不成立。

- 修复：`src/assets.ts` 里 base64 长度超过 `MAX_CSS_DECLARATION_CHARS = 1,500,000` 的素材不进样式表，改存 `<script type="application/json" id="asset-payload">`，由生成器内置的运行时用 `atob` → `Blob` → `URL.createObjectURL` 注入同一个 `--asset-NN` 变量。Blob URL 属于文档自身，导出稿仍然没有任何外部请求。
- 回归：`tests/assets.test.cjs` 增两条（超限走载荷、未超限仍走变量）；`tests/browser/assets.spec.cjs` 增一条，用插了大 `tEXt` chunk 的合法 PNG 把 base64 撑到 1.6MB，断言变量解析成 `blob:`、解码回 64×32、填充层有真实尺寸。

### 附带修复：面板用例不再依赖本机字体

使用者把 `NotoSansSC-Black.ttf` 放进 `fonts/` 后，两条断言「字体目录为空」的浏览器用例转红（面板文案变成「内嵌 0 个字面」）。测试不应跟着本机字体变：

- `tests/browser/panel.cjs` 新增 `panelPathWithFontPack()` / `openPanelWithFontPack()`，把构建产物里的字体包替换成指定包写到临时文件。
- `export.spec.cjs` 的面板用例统一用空字体包；`text.spec.cjs` 的「字体目录为空」用例显式用空包。

### 复跑结果

`npm run typecheck` 通过；`node --test` **128 通过 / 0 失败**；Playwright **25 通过 / 0 失败**。

### 仍未验证

- 修复后的插件尚未在真实 Figma 客户端重新导出一次；上面两条原因都是在**已有的导出稿**上复现与验证的，Blob 注入路径只在 Chromium 里验证过。
- Blob 注入发生在 `<head>`，理论上早于首帧绘制；慢机器上是否会出现一帧空白未实测。
- 真实稿里是否还有 `--asset-*` 之外的大声明（如超长字体 base64）会撞同一条上限，未排查；字体 data URI 目前走 `@font-face src`，单字面 base64 也受同一限制，尚未加同样保护。

## 旋转原点修复（#67 反馈续）

使用者反馈 `雪地礼物装饰`（`rotation = 180`）在导出稿里「位置和方向对不上，像垂直翻转」。

原因：`rotationParts` 用 `transform-origin: 0 0` 绕左上角旋转。Figma 的 `x`／`y` 是**旋转后包围盒**的左上角，绕左上角旋转会让 180° 的图层整体偏移 (−w, −h)。实测该节点在导出稿里落到 `(780, 426)`，而按快照应为 `(913, 566)`（父级坐标系）。

修复：改为绕自身中心旋转（`transform-origin: 50% 50%`），并按包围盒尺寸补 `translate`，使任意角度下元素中心与 Figma 的包围盒中心重合；θ=180° 时平移量为 0。

复跑：`npm run typecheck` 通过；`node --test` 128 通过 / 0 失败；Playwright 25 通过 / 0 失败。

未验证：修复只在导出的 HTML 上验证了**几何位置**（页面坐标反算回设计坐标落在 `913/566`），没有与真实 Figma 画面做像素比对；该节点修复后位于 `右侧功能区` 之后绘制的面板下方，是否应显示在面板之上取决于 Figma 的图层顺序，未核对。

## 文本换行修复（#67 反馈续）

使用者反馈「TAB 文字和右侧两个标题在 Figma 里不换行，导出稿里换行了」。

原因：文本层一律写 `white-space: pre-wrap` + 设计稿宽度。设计稿用的是设计字体，本机没有，落到更宽的兜底字体（Noto Sans SC Black）后字宽超出盒宽，于是折行；而 Figma 里这些节点是「宽度随文字走」，本来就不折行。

修复：

- 快照新增 `textAutoResize`（`NONE`／`WIDTH_AND_HEIGHT`／`HEIGHT`／`TRUNCATE`）。
- 生成器按它决定换行：`WIDTH_AND_HEIGHT` → `white-space: pre` 且宽度改 `auto`；`TRUNCATE` → `pre` + `text-overflow: ellipsis`；其余仍 `pre-wrap`。
- 追加启发式：没有换行符、且节点高度小于 1.6 倍行高的文本（设计稿里就是单行）一律不折行，避免单行标题因字体变宽而折行。

新增用例：auto-width 文本不折行且宽度为 auto；定宽多行文本仍然折行。

复跑：`npm run typecheck` 通过；`node --test` 130 通过 / 0 失败；Playwright 25 通过 / 0 失败。

未验证：真实稿里哪些文本是单行、哪些该折行，只能靠高度启发式判断，没有逐节点核对；`TRUNCATE` 的省略号长度与 Figma 的截断位置可能不同。

## 翻转实例支持（#67 反馈续）

使用者反馈「那个装饰的位置还是不对」，并提示可能做过水平／垂直翻转或旋转。

根因：快照只读了 `rotation`，而 Figma 把旋转、翻转、位移一起放在 `relativeTransform` 里。一个被翻转过的实例 `rotation` 可能仍是 0 或 180，导出稿就会少掉镜像，方向和位置都对不上。

修复：

- 主线程新增 `readCssTransform()`：读 `relativeTransform`，非恒等变换时按 CSS `matrix(a, b, c, d, e, f)` 顺序写进快照（`a=t00, b=t10, c=t01, d=t11, e=tx, f=ty`）。
- 生成器：有矩阵时 `left`／`top` 归零、用 `transform:matrix(...)` + `transform-origin:0 0` 定位，矩阵同时表达翻转与位移；没有非恒等变换时保持原来的 `left`／`top` + `rotation` 路径，不影响普通图层。
- 整块贴图节点同样带矩阵，位图方向随之正确。

新增用例：水平翻转节点输出 `matrix(-1, 0, 0, 1, 140, 20)` 且 `left:0px;top:0px`；无变换节点仍按 `left/top` 定位、不产生 `matrix`。

复跑：`npm run typecheck` 通过；`node --test` 132 通过 / 0 失败；Playwright 25 通过 / 0 失败。

未验证：真实设计稿里该节点到底是翻转、旋转还是两者都有，只能等重新导出后目视确认；矩阵路径没有与 Figma 画布做像素比对。

## 去掉导出稿上的说明浮层与缩放操作条（验收反馈）

使用者要求：导出的 HTML 不要显示固化提示词浮层和「适应窗口」操作条，页面上只留设计稿本身。

改动：

- 导出稿不再渲染说明浮层（`#prompt-overlay`／`.prompt*`）和缩放操作条（`.toolbar`／`#scale-fit`／`#scale-actual`），CSS 一并删除。
- 缩放脚本只保留「按窗口等比缩放并居中 + 窗口变化重排」，不再有 1:1 模式切换。
- 固化提示词仍写进 HTML 顶部注释（页面上不可见），面板「复制提示词」仍与它逐字一致；因文案有变（去掉对浮层与 1:1 的描述），版本号升到 **v2**。
- 文案同步更新：不再要求「保留页面内说明浮层」，自查项从「点 1:1 与适应窗口」改成「缩放窗口确认始终等比居中」。

新增/改写用例：

- 生成器：提示词只出现在顶部注释里（每段标题出现次数为 1）；body 里不再有 `#prompt-toggle`、`.prompt`、`.toolbar`、「适应窗口」与「1:1」；缩放脚本仍在。
- 浏览器：导出稿默认等比缩放并居中，放大窗口后自动重排且设计尺寸不变；页面上查不到浮层与操作条，`body` 可见文本不含「固化提示词」「适应窗口」「1:1」，而 HTML 源码里仍有提示词注释。

复跑：`npm run typecheck` 通过；`node --test` 132 通过 / 0 失败；Playwright 25 通过 / 0 失败。

未验证：真实 Figma 客户端里重新导出一次（本次改动只影响导出稿，插件面板未变）。

## 右侧工具区与画布比例（#68）

按使用者确认的增量方案加了三件事：导出稿右侧工具区、把说明放回工具区、画布比例切换。方案见本机 `需求/选区导出HTML插件-方案-工具区.md`。

改动：

- **布局**：`body` 改成横向 flex；左侧 `.viewport`（展示区）+ 右侧 `aside#tool-rail`（320px）。展示区里新增 `.canvas` 包住 `.stage`，画布尺寸由 `--canvas-width`／`--canvas-height` 决定，stage 在画布里居中，多出来的部分是页面底色。
- **比例切换**：三档按钮只改 canvas 的两个变量，图层坐标与设计尺寸一律不动；再点当前档位回到原始尺寸；竖屏设计稿自动把档位镜像成 9:16／9:21／3:4。
- **工具区**：`[data-rail="meta"]` 放比例按钮与说明，`[data-rail="tools"]` 留给后续交互（默认空，`:empty` 时不占位）；可收起，收起后 `body.rail-collapsed` 隐藏整条并让展示区占满，比例保持不变。
- **提示词 v3**：新增第 8 段「右侧工具区」，第 2 段补「辅助控件只进 `[data-rail="tools"]`」，第 3 段改成 canvas → stage 两层描述，第 5 段补比例自查。文案里不能出现连续连字符，因此 CSS 变量名在提示词里写成 `canvas-width` 这类不带前缀的形式。
- 按确认结果：**不显示**画布尺寸信息行，**不登记**新术语。

新增/改写用例：

- 生成器：工具区结构（两个 `data-rail` 区块、三档按钮、说明默认折叠）、展示区里不得出现工具区或说明、canvas 包装与 `--canvas-width`、提示词八段且第八段只出现两次（注释 + 工具区说明）。
- 浏览器：整幅画布等比缩放居中（改成读 `.canvas` 的缩放、可用尺寸改成读 `#viewport` 实际内宽）、工具区在右侧且 320px、说明默认折叠展开有 8 段、切 21:9 后画布 1400×600 且 stage 落在 `left:300`、再点回到原始尺寸、切 4:3 与设计稿同比例不变、收起后展示区变宽且比例保持、展开恢复。

复跑：`npm run typecheck` 通过；`node --test` 132 通过 / 0 失败；Playwright 27 通过 / 0 失败。

未验证：真实 Figma 客户端未重导；竖屏镜像只有算法与单测，没有竖屏真实稿；窄窗口（<900 / <700）只在样式上生效，未在真实浏览器里逐档核对；AI 往 `[data-rail="tools"]` 加控件后的排版未验证。

## 画布比例改为按 Figma 约束重排（#68 反馈）

使用者用 `测试效果/` 下三个真实导出（同一 Frame 在 Figma 里分别改成 1280×720、1680×720、1280×960 再导出）指出：预期的比例切换不是「内容不动、露底色」，而是**等同在 Figma 里改根节点尺寸**——224 个图层里有 15 个会按约束移动或拉伸。

从三个文件反推出来的规律（以 1280×720 为基准）：

| 图层 | 1680×720 | 1280×960 | 对应约束 |
| --- | --- | --- | --- |
| 背景 | 宽 1280→1680 | 高 720→960 | STRETCH 双向 |
| 右侧功能区 (890,77) | x 890→1290 | 高 617→857 | MAX 横向 + STRETCH 纵向 |
| 圣诞树奖励区 (192,39) | x 192→392 | y 39→159 | CENTER 双向 |
| 底部场景装饰 (0,551) | 宽 1280→1680 | y 551→791 | STRETCH 横向 + MAX 纵向 |
| 雪地礼物装饰（矩阵） | e 913→1313 | 不变 | MAX 横向 |

改动：

- 快照新增 `constraintH`／`constraintV`，主线程读 `node.constraints`，生成器写成 `data-ch`／`data-cv`（`MIN` 不写），`GROUP` 额外带 `data-kind="GROUP"`。
- 导出稿脚本改成约束重排：记录每个图层的基准几何，切比例时按 `MIN`／`CENTER`／`MAX`／`STRETCH`／`SCALE` 逐个重算，尺寸变了的图层继续递归子层；组按比例缩放子层；带矩阵的图层只平移矩阵的 `e`／`f`。
- 画布与 stage 一起变成目标尺寸，内容铺满新画布。

新增 `tests/browser/constraints.spec.cjs`：四种约束 + 嵌套 Frame，断言 800×600 → 21:9 后背景 1400×600、靠右图层 x 600→1200、居中图层 +300、右侧栏 240→840，以及再点回到原始尺寸全部还原。

复跑：`npm run typecheck` 通过；`node --test` 132 通过 / 0 失败；Playwright 31 通过 / 0 失败。

未验证：没有在真实 Figma 客户端重新导出后与 `测试效果/` 三个文件逐像素比对；`SCALE`、组缩放、文字在拉伸框里的重新换行为按 Figma 语义实现，未与真实稿核对。

## 修：切比例后 stage 仍按旧规则居中（#68 反馈）

现象：21:9 左侧空出一条深色底、右侧内容被裁；4:3 顶部空出一条、底部被裁。空出的宽度正好是 `(画布 - 设计) / 2`。

原因：`.stage` 的 CSS 是 `left: calc((--canvas-width - --design-width) / 2)`，那是「画布变大、内容不动」那一版的居中式。改成约束重排后，切比例时 stage 已经被设成画布大小，却还保留这个居中偏移，于是整体往右下推了半个差值。

修复：切比例时把 stage 的 `left`／`top` 一起归零（stage 已等于画布，不能再居中）。

回归：`tests/browser/constraints.spec.cjs` 增加断言「切到 21:9 后 stage 必须贴住画布左上角（left/top 为 0，尺寸等于画布）」。

复跑：`npm run typecheck` 通过；`node --test` 132 通过 / 0 失败；Playwright 31 通过 / 0 失败。

## 修：切比例后九宫格拉伸带变形与切回不还原（#68 反馈）

使用者用两个导出复现：`比例测试-导出稿修复展示版.html`（只设纵向九宫格的底板切 4:3 变形）、`九宫格拉伸 测试-导出稿.html`（双向九宫格切 4:3 再切回 16:9 与初始不同）。

两个独立原因：

**一、九宫格切片的背景用 px 写死。** Power-Slice 把九宫格做成「1 个 Frame + 9 个带 `CROP` 图片填充的切片」，切片约束是 `MIN/STRETCH/MAX` 网格。导出时 `background-size` 按 `imageTransform` 反算成 px（实测出现 `240159px` 这种值），图层被约束拉伸后图片仍是旧尺寸，拉伸带就露出错位的图。

修复：`CROP` 的比例分支改用百分比——`background-size` 取 `100/a`，`background-position` 取 `-100·tx/(a-1)`，两个式子都与元素尺寸无关，图片随盒子一起缩放。数学上与原 px 值在基准尺寸下等价（测试用「百分比 × 方框尺寸 = 素材原始像素」守住）。

**二、递归只在「变大」时往下走。** 切回原始尺寸时父级缩放回到 1，`childScaleX !== 1` 不成立，嵌套的九宫格切片就停在放大后的尺寸。改成**每次都往下递归**：子层永远从基准几何重算，恢复是幂等的。

新增用例：

- `tests/browser/constraints.spec.cjs`：切到 21:9 再切回，所有 `[data-node-id]` 图层的几何与 transform 必须与初始完全一致（含嵌套子层）。
- `tests/assets.test.cjs` 与 `tests/browser/assets.spec.cjs` 的 `CROP` 断言改成百分比，并换算回像素验证仍是素材原始尺寸。

复跑：`npm run typecheck` 通过；`node --test` 132 通过 / 0 失败；Playwright 32 通过 / 0 失败。

未验证：九宫格结论来自合成夹具（40px 边距、160×160 素材）与两张真实导出稿的几何数据，未在真实客户端重新导出后与 Figma 逐像素比对。

## 修：v11 把普通图片也按百分比缩放，拉伸全乱（#68 反馈）

使用者给出两份同源导出做对比：`比例测试-导出稿修复展示版.html`（v10，除九宫格外完全正确）与 `拉伸测试-导出稿.html`（v11，九宫格好了但 TAB／头像框／圣诞老人异常）。

做法是先建差分回路：同一设计稿、同一台机器，把两份导出逐节点比对几何与 `fill-image` 声明，再在同一视口下切到 4:3 截图对照。

找到两处回归：

**一、`CROP` 的百分比被套到了所有图片上。** v11 为了修九宫格，把 `CROP` 一律改成百分比，于是普通图片填充在图层被约束拉伸时**图片自身也跟着拉伸**——TAB 缩略图被拉长、列表图标被放大成色块、圣诞老人装饰被推出可视区被裁。只有九宫格切片需要这个行为（切片是"整张图裁一个窗口"，窗口变大时图要同比放大）。

修复：`src/assets.ts` 只对标记了 `nineSlice` 的节点用百分比，其余回到原来的 px 公式。标记在主线程识别：父级下正好 9 个按「切片 行-列」命名的子层，就认为这是 Power-Slice 生成的九宫格。

**二、自适应宽度的文本被改成 0 宽。** 文本层写的是 `width:auto`，重排时 `parseFloat('auto')` 得 `NaN`，回写成 `width:0px`；`white-space:pre` 让文字还能溢出显示，但盒子宽度为 0 会让依赖它的排版和后续操作都错位（真实稿里 `suiki`、`今日已获礼盒` 等 10 个文本层被改成 0）。v10 因为只在父级缩放时才递归，这些层没被碰到，所以问题没暴露。

修复：记录基准几何时区分 `width:auto`／`height:auto`，回写时原样保留。

回归：

- `tests/assets.test.cjs` 拆成两条：普通 `CROP` 仍用 px（`800px 400px` / `-200px -40px`）；`nineSlice` 节点用百分比（`200% 200%` / `50% 20%`，换算回像素仍是 800×400）。
- `tests/browser/assets.spec.cjs` 的 `CROP` 断言回到 px。
- `tests/browser/constraints.spec.cjs` 的夹具新增一个 `autoResize: WIDTH_AND_HEIGHT` 的文本层，往返切换后几何必须完全一致（宽度不能被写成 0）。

复跑：`npm run typecheck` 通过；`node --test` 133 通过 / 0 失败；Playwright 32 通过 / 0 失败。

未验证：真实 Figma 客户端未重导；九宫格识别依赖「切片 行-列」这个 Power-Slice 自有的命名约定，若设计者改名就认不出来了。

## v13 尝试（未解决；以下诊断已由 v14 实测否定）

> 历史记录，不作为验收结论。「203 个偏差」来自错误的正则嵌套解析，不能采信；递归本身不是根因，v13 仍保留了祖先比例累乘。合成夹具没有 SCALE 后代，未覆盖真实故障。正确证据见末尾 v14 记录。

使用者反馈 v12「更糟」：图片拉伸、九宫格失效、TAB 拉伸、头像框变形、圣诞老人被裁。并准备了「测试页面」3 个 frame（1280×720 / 1680×720 / 1280×960）作为验收基准。

### 诊断过程（feedback loop）

1. 建立红回路：用「修复效果版.html」切 4:3，对比基准「测试效果/1280x960.html」，**224 个图层里 203 个几何偏差 >1px**（量化证据）。
2. 挂载 Figwright MCP（在 profile 的 cordis.patch.yml 给内置 mcp-manager 加 servers.figwright，stdio 方式），用它精确读取每个图层的真实 constraints。
3. 真实约束树揭示根因：约束只对「直接父 Frame 的直接子层」生效，且只在父级尺寸变化时触发。父级平移时子孙层整体跟随，不各自重算。

### 根因

relayout 把约束递归到了每一层，导致嵌套子层被「双重位移」。具体两处错误：

- scaleGroup（组整体缩放）本就不该存在——Group 无 constraints，官方文档明确「resize frame 时约束作用在 Group 的子节点上」。
- 递归里 scaleX × childScaleX 的累积 + 无条件把 dw 传给孙层，让嵌套 STRETCH 链的每一层都按自己的约束重算，叠加出错误位移。

### 修复

- 删除 scaleGroup。
- 递归改为**无条件、幂等**：每个子层永远从 BASE（初始基准）重算，最终几何只由根 stage 的画布差唯一决定。子层尺寸没变时 dw/dh = 0，孙层重算结果等于基准（等价于整体跟随平移），不会双重位移。

### 回归测试

新增 tests/browser/real-constraints.spec.cjs，复刻「测试页面」真实约束树（6 个根子层 + 右侧功能区里 win/board/open 三层嵌套 STRETCH 链），断言值全部来自 Figwright 读取的真实数据：

- 切 4:3 后：背景 1280×960、圣诞树奖励区 y 39→159、底部装饰 y 551→791、右侧功能区 617→857、win 349→589、board 339→579、open y 383→623。
- 切回 16:9 后所有图层几何与初始完全一致（幂等）。

复跑：npm run typecheck 通过；node --test 133 通过 / 0 失败；Playwright 34 通过 / 0 失败。

### 仍未验证

- 未在真实 Figma 客户端重新导出后与「测试效果/」三份基准逐像素比对（本次只用了 Figwright 读的几何约束值 + 合成 fixture）。
- SCALE 约束在本稿里没有父级真正触发（无父级既 SCALE 又变尺寸），SCALE 分支未在真实稿验证。
- Group 语义（约束作用在 Group 子节点）本稿无 Group，未验证。

## v14：真实客户端导出与三个 HTML 基准差分（2026-12-06）

### 已复现与修复的三个独立原因

1. `relayout` 向后代传 `scaleX * childScaleX`，错误保留祖先比例。直接父层没改变尺寸时，深层 SCALE 图片仍被放大，头像源图最高达到 3083px。改为只传 `childScaleX/childScaleY`，保持从 BASE 重算及往返还原。
2. 九宫格识别要求至少九片，而真实公屏底板只有 `1-2/2-2/3-2` 三片。现在识别同图片 CROP 填充的完整九片或中间行／列三片，切片背景随自身尺寸缩放；普通 CROP 不变。
3. SCRIPT 模板字符串中矩阵正则括号未双重转义。最终 HTML 的正则把左括号带进数字解析，矩阵首项 -1 变成 0，翻转装饰被压成零宽。修正模板转义。

三个问题均在修复前由回归测试实际失败复现：嵌套 SCALE 图片高 97→129；三片快照未标记；翻转矩阵首项 -1→0。修复后通过。

### 真实客户端闭环

通过现有 9222 CDP 连接授权的「起床战争」文件，在测试页保持选区 `6163:3009` 不变。使用公开快捷键重新运行选区导出插件，点击其真实「导出」按钮，等待下载链接出现后读取该 Blob 保存 HTML；没有注入图层快照或替换插件生成结果。输出为本机 scratch 下的「客户端重导-v14.html」。

使用 `tests/compare-real-exports.cjs` 与桌面「测试效果」三份 HTML 比较。该脚本用浏览器 DOM 获取父子结构、几何，按结构路径和图层名匹配不同副本的节点，拒绝空匹配、不同节点数量和不同父级结构，并包含塌为零尺寸的图层；不再用正则解析嵌套 div。只截 `.stage` UI，不含工具栏。

| 对比对象 | 1280×720 | 1680×720 | 1280×960 |
| --- | --- | --- | --- |
| 修复前「pro修改v1.html」 | 223 层 / 0 偏差 | 223 层 / 56 偏差 | 223 层 / 53 偏差 |
| 真实客户端重新导出 | 223 层 / 0 偏差 | 223 层 / 0 偏差 | 223 层 / 0 偏差 |

判定阈值：任一矩形轴偏差超过 0.2 设计像素即失败；旧文件命令返回 exit 1，新文件返回 exit 0。截图还用 Pillow/NumPy 比较：RGB 平均绝对误差分别为 0.00873、0.03856、0.00659（0–255）；任一通道差超过 16 的像素分别为 0.00111%、0.05382%、0.00098%。不是逐像素完全相等，不声称零视觉差异。

实际执行：`npm run typecheck` 通过；`npm test`（含构建）Node 135、Playwright 34 全部通过。构建入口更新为 `code-v14.js` / `ui-v14.html`。

未覆盖：任意 Group、自动布局及任意旋转缩放的普遍保真；本次通过只针对用户提供的三个验收基准及相应回归场景。
