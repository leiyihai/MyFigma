# 选区导出 HTML 插件：验证记录

本文件只记录**本机实际执行过**的命令与结果。没有执行过的项目列在文末「未验证项」，不写成通过。

## 范围与环境

- 本票：[#63 选区导出 HTML：图片素材内嵌](https://github.com/leiyihai/MyFigma/issues/63)（父规格 [#59](https://github.com/leiyihai/MyFigma/issues/59)）。
- 分支：`ticket-63-images`，工作树 `.agents/worktrees/t63-images`；基线提交 `b5454e7`（集成分支 `selection-html-export`，已含 #60／#62）。
- 环境：Windows；Node.js v24.15.0；npm 11.12.1；Playwright 自带 Chromium（本机 `%LOCALAPPDATA%\ms-playwright` 已有浏览器，未重新下载）。
- 依赖安装：在插件目录执行 `npm install`（未引用 `tools/figma-tools/node_modules`），输出 `added 7 packages, and audited 8 packages in 2s`、`found 0 vulnerabilities`。
- 开工时先复跑基线：`npm run typecheck` 通过；`npm test` 为 Node 25 / 0、浏览器 8 / 0，全绿后再动手。

## 改动分区（并行开发约束）

同一集成分支上另一个代理并行做 #64（文本与字体），会改 `src/generator.ts` 与 `code.ts`。本票因此把新逻辑集中在**新模块** `src/assets.ts`，`generator.ts` 只加最小钩子：

- 导入 + 对外 re-export 素材助手；
- `RenderState` 增加 `assets` 字段，`renderLayer`／`renderStage` 各多一行 `imageFillMarkup(...)`；
- `styleSheet` 末尾多一个 `assetDeclarations` 参数；
- `renderMetadata` 多一个 `assets` 参数；
- 报告里 `assets／downscaled／missingAssets` 换成素材表的值。

没有重排现有函数顺序、没有改现有导出名、没有大改 `code.ts` 结构（只把 `readFills`／`snapshotNode` 的图片字段补齐，并新增 `postImageAssets`）。

## TDD 过程（实际执行的命令）

按切片推进；每片先写测试、再补实现。下面是实际观察到的失败与结果。

| 切片 | 实测的失败信息（原文摘要） | 最终结果 |
| --- | --- | --- |
| 去重与无图片声明 | 第一次跑 `tests/assets.test.cjs`：`expected: 1, actual: 0`（一条素材声明都没有）；另一条 `undefined !== []`（报告还没有 `missingAssets`） | 2 项通过 |
| 四种 scaleMode／旋转／降采样／缺项／行内样式 | 与实现同轮补齐后首跑即通过（该片没有观察到红灯，如实记录） | `assets.test.cjs` 12 项通过 |
| 主线程取字节与分批 | `实际 [] !== ['hash-good']`（没有素材消息）；`取图片字节失败：Error: boom`（跨 vm 域 `instanceof Error` 取不到 message）；`Cannot read properties of undefined (reading 'missing')`（测试自己写错了 `latest()` 的入参）；跨域数组 `deepStrictEqual` 报 `same structure but are not reference-equal` | `plugin.test.cjs` 12 项通过 |
| 浏览器产物与面板 | `Expected substring: "缺项"` / `Received: "导出完成，但有 1 张素材缺失，其余已内嵌。"`（断言与实现文案不一致，改断言） | `assets.spec.cjs` 4 项通过 |

测试设计过程中发现并修正的一个**实现缺陷**：FILL／FIT 带 90° 旋转时，内层元素的尺寸一开始按「旋转后的图片尺寸」算，会把图片拉伸成 2:4 而不是保持原始宽高比；推导旋转用例的期望值时发现，改为「内层保持图片原始宽高比、旋转交给 `transform`」，用例才落在等比上。

测试过程中修正的**测试自身**问题：

- `node:vm` 里的数组与外面不是同一个 realm，`assert.deepEqual` 会因原型不同报 `same structure but are not reference-equal`；改成先 `Array.from(...)` 再断言。
- 同域假设导致 `error instanceof Error` 在跨 realm 时拿不到 message：主线程改为不依赖 `instanceof` 的 `errorMessage()`。

## 最终验收命令与结果

在 `tools/figma-tools/selection-html-export-plugin` 下执行：

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck`（`tsc --noEmit`） | 通过，无输出 |
| `npm run build` | 通过；生成 `dist/code.js`、`dist/generator.cjs`、`dist/ui.html`、`dist/code-v1.js`、`dist/ui-v1.html` |
| `node --test tests/*.test.cjs` | 42 项通过，0 失败 |
| `npx playwright test` | 12 项通过，0 失败 |
| `npm test`（上面三步的串联） | 全部通过：Node 42 / 0，浏览器 12 / 0 |

`npm test` 的实际尾部输出：

```
ℹ tests 42
ℹ pass 42
ℹ fail 0

Running 12 tests using 1 worker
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

  12 passed
```

用例分布：`tests/generator.test.cjs` 16、`tests/assets.test.cjs` 12、`tests/plugin.test.cjs` 12、`tests/manifest.test.cjs` 2，合计 42；浏览器 `tests/browser/export.spec.cjs` 8、`tests/browser/assets.spec.cjs` 4，合计 12。

## 关键断言与证据

- **去重与变量声明**：两个图层引用同一 hash 时，`--asset-01` 在样式表里只出现一次、`var(--asset-01)` 出现两次；`report.assets === 1`。三张图（A、B、A 再用）时声明 2 条，变量按首次出现顺序编号（A → `--asset-01`，B → `--asset-02`）。
- **无图片不产生声明**：没有图片填充的快照导出后 HTML 里没有 `--asset-`、也没有 `data:image`，`report.assets === 0`、`report.downscaled === []`、`report.missingAssets === []`。
- **四种 scaleMode**：`FILL → background-size:cover`、`FIT → contain`、`background-position:center`、`background-repeat:no-repeat`；`CROP`（`imageTransform=[[0.5,0,0.25],[0,0.5,0.1]]`、图层 400×200）导出 `background-size:800px 400px`、`background-position:-200px -40px`，背景尺寸比 800:400 与素材一致；`TILE`（原始 128×64、`scalingFactor=0.5`）导出 `background-size:64px 32px;background-repeat:repeat`。
- **CROP 的矩阵路径**：归一化空间旋转 90° 的 `imageTransform=[[0,-0.5,0.5],[0.5,0,0.5]]`（素材 400×400、图层 200×200，像素空间是等比旋转）导出内层 `transform:matrix(0, -1, 1, 0, -200, 200)`，矩阵两列长度相等（等比、无拉伸），外层 `overflow:hidden` 负责裁切。
- **FILL 旋转**：素材 4×2、图层 200×100、`imageRotation=90` 导出内层 `left:-100px;top:-50px;width:400px;height:200px;transform:rotate(-90deg)`，内层宽高比与素材一致（4:2），旋转后包围盒 200×400 覆盖画布。
- **超尺寸降采样**：`planDownscale(8192,4096) → 4096×2048`、`planDownscale(5000,2500) → 4096×2048`、`planDownscale(4096,8192) → 2048×4096`、未超限返回 `null`；报告 `downscaled: [{name:'超大背景', from:'8192×4096', to:'4096×2048'}]`，内嵌的是降采样后的字节。
- **真实降采样（浏览器）**：面板回传一张真实的 4200×8 PNG，下载稿里的 data URI 解出来 IHDR 是 4096×8（`pngSize`），字节与原图不同；面板「降采样」一行显示 `4200×8 → 4096×8`。
- **单张缺项**：素材 A 抛错、素材 B 正常时，`assets` 批次里只有 B，`assets-done.missing` 记录 `{hash:'hash-bad', name:'坏图', reason:'取图片字节失败：boom'}`，快照照常产出、没有 `export-failed`；生成器侧缺项图层的图层元素里没有图片填充元素，另一张图仍声明 `--asset-01`，缺项不占变量编号。
- **原样内嵌**：面板回传一张 2×1 PNG，下载稿里 `--asset-01` 解出的字节与原始 PNG 完全相等（`Buffer.equals`），说明小图没有解码／重编码；HTML 里 `data:image/png;base64,` 只出现一次且在 `<style>` 内。
- **行内样式不含长 base64**：夹具用 4096 个字符的 base64，断言每个 `style="..."` 都不含 `base64`／`data:image`、长度小于 4096；data URI 只出现在样式表区间内。
- **主线程协议**：消息顺序为 `snapshot` → `assets`（可多批）→ `assets-done`；20 张素材拆成多批（单批上限 16 张）；`getImageByHash` 返回空／字节为空／`getBytesAsync` 抛错三种情况都只记缺项；快照带 `imageTransform`、`imageScalingFactor`、`imageRotation`，图片填充仍不落进 `fills`。
- **Chromium 实际表现**：真实 PNG 生成的导出稿里两张素材只声明两次、四个图层的 `background-size`／`background-position`／`background-repeat` 与设计稿一致（CROP 是 `64px 32px`、位置 `-6.4px -6.4px`；TILE 是 `32px 16px`），data URI 解码出的像素尺寸分别是 2×1 与 64×32，加载过程没有任何 http(s) 请求。

## 合并集成分支（完成前最后一步）

- 本票提交 `f042437` 之后执行 `git merge selection-html-export`，输出 `Already up to date.`：集成分支仍停在基线 `b5454e7`，本票之后就**没有新提交可合，也没有冲突**。
- 并行做 #64（文本与字体）的代理尚未把改动合并进集成分支，因此本次合并没有发生预期的 `generator.ts` 导入块冲突。合并后如果集成分支再前进，需要按「两边都保留」处理 `generator.ts`／`code.ts`：本票的钩子是 `import { buildAssetTable, imageFillMarkup } from './assets'`、`RenderState.assets`、`renderLayer`／`renderStage` 里的 `imageFillMarkup(...)` 一行、`styleSheet(..., assetDeclarations)` 的尾部参数与 `renderMetadata(..., assets)` 的尾部参数；这些都不重排现有函数顺序，冲突时应能同时保留两边的钩子。
- 合并后按同一组命令复跑：`npm run typecheck` 通过；`npm test` 仍是 Node 42 / 0、浏览器 12 / 0，全绿。

## 未验证项

- **未在真实 Figma 客户端验收（本轮全部结论都来自构建产物与替身）**：没有在 Figma 桌面端导入并打开面板，未核对 360 × 620 面板实际观感、真实选区下 Frame／Group／组件实例的 `type` 判定、真实 Frame 子树遍历、下载按钮在 Figma iframe 里弹出的保存对话框。
- **图片与真实设计稿的视觉一致度未验证**：四种 scaleMode 只有数值断言与 Chromium 断言，没有与 Figma 导出图逐像素比对。
- **CROP 的矩阵方向未在客户端核对**：按「`imageTransform` 把图层归一化坐标映射到图片归一化坐标」推导（依据公开的第三方实测实现），真实稿上的裁切位置没有核对。
- **图片旋转方向未在客户端核对**：按 Figma「逆时针为正」的约定换算 `rotate(-rotation)`；`TILE` 的旋转是整块平铺层绕中心旋转的近似。
- **TILE 的细节**：`scalingFactor` 缺省按 1、平铺起点固定为左上角；Figma 面板内的实际默认倍数与平铺原点没有核对。
- **未还原的图片属性**：`filters`（曝光／对比度／饱和度／色温／色调／高光／阴影）、图片填充不透明度、图片填充的混合模式；同一图层里多张图片填充只有第一张生效，层叠顺序没有还原。
- **降采样的画质**：用 canvas 的 `imageSmoothingQuality: 'high'` 等比缩放，没有与 Figma 自身的缩放结果比对；解码失败时该素材按缺项处理（本轮没有构造解码失败的用例）。
- **体积与性能**：没有实测整屏大图时的 HTML 体积、UI 线程降采样的耗时与内存峰值，也没有实测 Figma 插件单条消息的实际上限（2MB／16 张的分批阈值只是保守取值）。
- **与 #64／#65 的交互**：文本仍是空 `div`；整块贴图与混合模式仍未实现。合并集成分支后需要确认两边对 `generator.ts`／`code.ts` 的改动互不覆盖。
- **字体授权**：本票不内嵌字体，不涉及（#64 起）。
