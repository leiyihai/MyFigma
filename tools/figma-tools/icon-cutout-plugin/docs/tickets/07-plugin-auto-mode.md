# 07: 插件 · 自动模式

**What to build:** 在 Figma 里多选几个图层，点一下，图标的背景就地变透明——图层的尺寸、位置、圆角、效果、顺序全部不动，因为它们被替换的只是 image fill。低置信度的图层不覆盖，列在面板里让人自己决定。按 Ctrl+Z 能整体退回去。

这一张同时要把算法核心从 Node 环境搬进插件的浏览器环境，并定下插件的构建方式（核心保持零依赖是这条能成立的前提）。

**Blocked by:** 06

**Status:** ready-for-agent

- [x] 选中 3 个含图片的图层运行自动模式，三者原地换成透明图，尺寸与坐标不变
- [x] 选区里混有非图片图层时跳过并计数，不报错
- [x] 低置信度图层保持原样，面板里列出它们的名字
- [ ] 一次 Ctrl+Z 能还原本次全部改动 —— **需在 Figma 里手工确认**（见下）
- [ ] 透明区域在画布上真的透出下层（下面垫个色块即可验证）—— headless 已断言 α=0，画布合成需手工看
- [x] 超过 Figma 图片上限的图层会被明确拒绝，而不是静默缩小

> 前三条与第六条由 headless 端到端测试证明（`test/plugin-e2e.test.ts`，真语料 + 假宿主 + sharp）；
> 打勾的两条撤销/渲染只能在 Figma 里验证，清单见 `plugin/VERIFY.md`。

## Comments

**实现（impl-07）**：自动模式在插件启动时处理当前选区，逐个图层原地替换 image fill；写回只改 image paint 的 `imageHash`，节点的尺寸、坐标、圆角、效果、层级一个都不碰。核心 `src/core/` 原样复用（零依赖、无第二个算法实现），插件侧只在它外面加适配层。

- **架构（三个注入缝 + 一个纯逻辑模块）**：
  - `src/plugin/contract.ts`：`Codec`（字节 → RGBA+宽高；RGBA+宽高 → PNG 字节）与 `Host`（读选中、读字节、建图、换 fill）。
  - `src/plugin/figma-host.ts`：真实 Figma 适配层，只做快照与整体赋值 `fills`；节点引用在 `getSelection` 时缓存。
  - `src/plugin/browser-codec.ts`：UI iframe 里的 canvas 实现（`createImageBitmap` / `getImageData` / `toBlob`）。
  - `src/plugin/bridge.ts`：主线程没有 canvas，编解码请求按 id 走 `postMessage` 到 UI 再回传；只传 `Uint8Array` 与纯对象。
  - `src/plugin/plan.ts`：**纯逻辑，零 Figma / 零 DOM**——图片填充识别、4096 上限、低置信度判定、面板模型。
  - `src/plugin/auto.ts`：编排，宿主与编解码都是参数，所以同一份代码跑在 Figma 与 headless 测试里。
- **拒绝/跳过规则**：
  - 非图片图层（纯色、文字、矢量、空填充）→ `no-image-fill`，跳过并计数；`figma.mixed` → `fills-unavailable`；隐藏的图片填充不处理。
  - 4096：计划阶段查**图层尺寸**（`width/height > 4096` 直接拒，连字节都不读），解码后再查**图片像素尺寸**（只有解码后才知道）。两处都给明确原因，绝不缩小。
  - 低置信度：核心报告 `supported && autoProcessable` 才写回；否则保持原 fill 不动，`kept` 里带名字、置信度与人话原因（不支持用核心 `reason`，低置信度写「置信度 X% 低于 90%」）。
- **构建**：`npm run build:plugin`（esbuild，devDependency）→ `dist/code.js`（约 37KB，`__html__` 打包时内联）、`dist/ui.html`（约 12KB，脚本内联）、`dist/manifest.json`（`networkAccess.allowedDomains: ["none"]`、`editorType: ["figma"]`、新插件必需的 `documentAccess: "dynamic-page"`；不写 `id`，那由 Figma 发布时分配，本地 import 不需要）。体积远低于 15MB 上限。
- **测试**（35 条新增，全仓 132 条 + golden 全绿）：
  - `test/plugin-plan.test.ts`：图片填充识别、mixed、多图片填充、隐藏 fill、空 hash、4096 边界与超限、判定与面板模型。
  - `test/plugin-auto.test.ts`：成功换 fill、读/解码/写回失败隔离、解码后超限、低置信度保持原样、还原。
  - `test/plugin-bridge.test.ts`：编解码消息往返、错误传播、并发乱序、未知 id 忽略。
  - `test/plugin-e2e.test.ts`：三张真语料 + 两个非图片图层 + 一个深色图层，断言 fill 被换、几何量不变、输出四角 α=0 且主体不透明、跳过计数、低置信度原样并在报告里；另一条覆盖两种 4096 拒绝。
  - `test/plugin-entry.test.ts`：用假 Figma + 真实消息桥跑 `plugin/code.ts`——等 UI ready、解码/编码往返、写回、面板报告、还原回执，验证入口接线（不含真实渲染）。
  - `test/plugin-boundary.test.ts`：`src/core/` 不许引用 sharp/figma/Node 内建/插件层；插件层不许引用 sharp/Node 内建。`test/plugin-manifest.test.ts`：manifest 字段、dynamic-page 与断网声明。
- **无法在此环境验证**：Figma 真实渲染、撤销分组、canvas 像素精度。`plugin/VERIFY.md` 是给用户的手工清单；不要把它们当成已验收。
- **偏离规格**：无（自动模式未做手动模式的面板与探针；那是票 08）。额外做了面板上的「还原本次」按钮：规格要求保存原 `imageHash` 用于一次性还原，成本很低。单文件命令行"默认不裁边"的旧契约保持不动。
