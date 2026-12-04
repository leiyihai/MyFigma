# cutout

AI 生成图标的背景去除：一套零依赖算法核心 + Figma 插件（自动 / 手动两种模式）+ Node CLI。

## 跑起来

```sh
npm install
# 单文件（精确输出路径：保持源画布尺寸，不裁边）
node src/cli.ts fixtures/corpus/原图/内部有白色填充.png out/内部有白色填充.png
node src/cli.ts "fixtures/corpus/原图/不想要描边、需要往里切掉黑边的.png" out/balls.png --erode 12
# 批量交付：整个目录 → <原名>__cutout.png；不可信的进 _review/；默认裁掉四周透明留白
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

- 命令行批量默认**裁掉四周透明留白**（`--no-trim` 关掉）；单文件精确输出路径保持旧契约不裁
  （显式 `--trim` 才裁）。插件不裁——它要原地替换图层、不能改尺寸。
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
单文件与目录批量都已跑通，批量带 `_review/` 归置、调试图、裁边默认值与清单。
`npm run golden` 是改算法后判断"改好了还是改坏了"的唯一依据：它按
`fixtures/corpus/expected-options.json` 里每张图自己的选项跑，先校验
`fixtures/corpus/manifest.sha256`，语料缺失或被改动就直接拒绝运行。

## 目录

- `GLOSSARY.md` —— 领域术语。读任何东西之前先读这个。
- `.scratch/background-removal/spec.md` —— 当前规格（待确认：测试缝隙与深色背景的取舍）。
- `docs/agents/` —— 工程技能读取的配置：issue tracker、triage 标签、领域文档消费规则。
- `research/` —— 前期调研与实测，不是成品代码：
  - `bgremove-research.md`：经典像素算法 vs 离线 ML 模型的实测对比（含"白标签被挖掉"的复现）。
  - `evidence/`：benchmark 脚本与三路线对照图。
  - `edge-analysis/`：白边量化脚本、放大 4 倍的边缘对比图。
- `fixtures/corpus/` —— 黄金样例：7 张原图 × {`原图`, `正常图`, `有白边翻车的`}，规格里的验收指标就靠它。
