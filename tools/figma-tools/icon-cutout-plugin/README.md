# cutout

AI 生成图标的背景去除：一套零依赖算法核心 + Figma 插件（自动 / 手动两种模式）+ Node CLI。

## 跑起来

```sh
npm install
# 单文件（默认裁掉透明留白；要保留原画布加 --no-trim）
node src/cli.ts fixtures/corpus/原图/内部有白色填充.png out/内部有白色填充.png
node src/cli.ts "fixtures/corpus/原图/不想要描边、需要往里切掉黑边的.png" out/balls.png --erode 12
# 批量交付：整个目录 → <原名>__cutout.png；不可信的进 _review/
node src/cli.ts fixtures/corpus/原图 out
node src/cli.ts fixtures/corpus/原图 out --recursive
npm test
npm run golden   # 黄金语料回归闸门：7 张图全跑一遍，任一项不达标就非零退出
```

参数：`--erode <0–32，0.5 步进>`（收边，默认 1）、`--softness <像素>`（软边宽度，默认 1.2）、
`--tolerance <色差>`（容差，默认 24）、`--recursive`（递归子目录并保留结构）、
`--trim` / `--no-trim`（裁边，见下）。
收边与软边的单位都是**源图像素**，与任何预览缩放无关。

### 批量交付

输入目录 → 产物目录里每张图一个 `<原名>__cutout.png`。判定不可信的图（`autoProcessable=false`
或 `supported=false`）不进成品目录，而是落到源目录对应的 `_review/`：
`<原名>__lowconf.png` 加一张 `<原名>__debug.png`。调试图把"边缘去污染后仍然接近背景亮度"
的像素染红，没找到可疑边缘时逐级退到整条过渡带 / 可见轮廓 / 画框，保证一定标出东西。

- 命令行默认**裁掉四周透明留白**（`--no-trim` 保留原画布尺寸）；插件不裁——它要原地替换图层、不能改尺寸。
- 输入永远不被覆盖（产物带后缀；输入目录与输出目录相同也能跑），输入的字节与修改时间不变。
- 单个文件读不了/不是图片只跳过这一张，整批继续，并计入清单。
- 退出码：全部成功 0；存在低置信度或跳过 1；参数/IO 错误 2。
- 结束时打印清单：成功几张、低置信度几张（含文件名与原因）、跳过几张（含原因）。


`--json` 把完整报告打成一个可 `JSON.parse` 的文档（形状见 `src/cli.ts` 的
`CutoutJsonReport`）：置信度、估计背景色、前景占比、告警，以及 `supported` /
`autoProcessable` 两个结论字段。背景不是浅色（最外 2px 环亮度中位数 < 200）时判不支持：
不写成品、退出码 1、报告里写明原因；主体贴边只挂 `subject-touches-border` 告警，仍然产出。
置信度 = 边框一致性 × (1 − 边缘异常度)，低于 0.9 视为需要人工复核（退出码 1）。

当前进度：源图 → 软蒙版（1–2px 过渡）→ 收边（默认 1px）→ 去污染 → 8-bit RGBA PNG；
单文件与目录批量都已跑通，批量带 `_review/` 归置、调试图、裁边默认值与清单；
Figma 插件的**自动模式与手动模式**都已可构建（见下节），算法核心原样复用于插件。
`npm run golden` 是改算法后判断"改好了还是改坏了"的唯一依据：它按
`fixtures/corpus/expected-options.json` 里每张图自己的选项跑，先校验
`fixtures/corpus/manifest.sha256`，语料缺失或被改动就直接拒绝运行。

## Figma 插件：自动 / 手动两种模式

```sh
npm run build          # → dist/code.js + dist/ui.html（清单就在插件根，不复制）
```

Figma 桌面版 → `Plugins` → `Development` → `Import plugin from manifest…` → 选插件根目录的 `manifest.json`。
模式由选区决定：**恰好一个图层**默认进手动模式，多选或空选默认进自动模式；面板顶部的
「自动 / 手动」可以随时切换（单选也能自动处理）。

**自动模式**：多选几个含图片填充的图层运行插件，每个图层原地替换 image fill，尺寸、坐标、圆角、
效果、顺序都不动；非图片图层跳过并计数，低置信度图层保持原样并列在面板里。
一次插件运行是一个撤销步，`Ctrl+Z` 整体退回。

**手动模式**（单张难图微调）：

- 主预览在长边约 1200px 的降采样图上算，拖滑杆只重算预览（headless 实测 2048 源图约 110ms/次）；
  点「应用」才按**全分辨率**重算并写回。
- 两个端点等价色阶的黑场/白场：**黑场 → 核心 `tolerance`**（多大色差以内仍算背景，调大就切得更深）、
  **白场 → 核心 `softness`**（边缘过渡宽度，源图像素）。核心表达不了"按亮度拉伸的色阶"，
  这层映射在纯逻辑里做（`src/plugin/manual.ts`），算法核心一行没动。
- 高级区：收边（0–32、0.5 步进、**源图像素**）、去污染开关、是否裁边（插件默认不裁）。
  预览时收边按缩放换算（`erode_preview = erode_source × scale`），应用时用源图像素——
  否则会出现"预览里调好、应用后只切了一半"。
- 预览可切「探针图 + 蒙版」（灰阶、透明度即蒙版）与「最终结果」（垫棋盘格）。
- 应用后保存原 `imageHash`，「还原」一键回到处理前（多次应用也只回最初那张）。
- 参数存 `figma.clientStorage`，关掉插件再打开还在。

manifest 声明 `networkAccess.allowedDomains: ["none"]`，图片不出本机。

架构（为什么它能在没有 Figma 的地方被测试）：

- **核心零依赖不动**：`src/core/` 只认 RGBA 字节与选项，插件直接复用它，没有第二份算法。
- **编解码可注入**（`src/plugin/contract.ts` 的 `Codec`）：浏览器实现用 canvas（`browser-codec.ts`），
  测试实现用 sharp；核心不知道这个接口存在。
- **宿主可注入**（同文件的 `Host`）：读选中、`getBytesAsync`、`createImage`、写 fills 收在
  `figma-host.ts`；测试用内存假宿主。
- **纯逻辑单独成模块**（`src/plugin/plan.ts`）：哪些图层该处理、4096 上限、低置信度跳过、
  面板列什么，全部纯函数、纯单测。
- **主线程 ↔ UI 消息桥**（`src/plugin/bridge.ts`）：主线程没有 canvas，像素工作按 id 发到 UI iframe
  再回传；协议本身有单测。
- **端到端**（`test/plugin-e2e.test.ts`、`test/plugin-manual-e2e.test.ts`）：真语料 + 假宿主 +
  sharp 编解码，跑完整"读到写"；手动模式那条还断言了预览的收边换算、应用的全分辨率结果与
  参数在 `clientStorage` 里的往返。
- **入口接线**（`test/plugin-entry.test.ts`、`test/plugin-manual-entry.test.ts`）：假 Figma + 真实
  消息桥跑 `plugin/code.ts`，含 UI ready 握手、两种模式的分派、写回与还原回执。

**没有在 Figma 里验证过**：真实渲染、撤销分组、canvas 编解码的像素精度。手工验收清单见
`plugin/VERIFY.md`——请在 Figma 里走一遍，不要把它当成已验收。


## 目录

- `GLOSSARY.md` —— 领域术语。读任何东西之前先读这个。
- `docs/spec.md` —— 本插件的规格；`docs/tickets/` —— 实现它时的八张票；`docs/review-backlog.md` —— 复核结论与遗留。
- `src/core/` —— 零依赖算法核心；`src/plugin/` —— 插件的纯逻辑与两个注入缝；
  `plugin/` —— Figma 入口、UI 模板与 `VERIFY.md` 手工验收清单；`scripts/build-plugin.mjs` —— esbuild 构建。
- `manifest.json` —— Figma 开发插件的导入入口（与 `figma-tools` 下其他插件一致，放在插件根）。
- `research/` —— 前期调研与实测，不是成品代码：
  - `bgremove-research.md`：经典像素算法 vs 离线 ML 模型的实测对比（含"白标签被挖掉"的复现）。
  - `evidence/`：benchmark 脚本与三路线对照图。
  - `edge-analysis/`：白边量化脚本、放大 4 倍的边缘对比图。
- `fixtures/corpus/` —— 黄金样例：7 张原图 × {`原图`, `正常图`, `有白边翻车的`}，规格里的验收指标就靠它。
