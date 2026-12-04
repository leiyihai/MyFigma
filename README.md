# cutout

AI 生成图标的背景去除：一套零依赖算法核心 + Figma 插件（自动 / 手动两种模式）+ Node CLI。

## 跑起来

```sh
npm install
node src/cli.ts fixtures/corpus/原图/内部有白色填充.png out/内部有白色填充.png
npm test
```

当前进度：单张图 → 二值蒙版 → 8-bit RGBA PNG。软边、收边、去污染属于后续票。

## 目录

- `GLOSSARY.md` —— 领域术语。读任何东西之前先读这个。
- `.scratch/background-removal/spec.md` —— 当前规格（待确认：测试缝隙与深色背景的取舍）。
- `docs/agents/` —— 工程技能读取的配置：issue tracker、triage 标签、领域文档消费规则。
- `research/` —— 前期调研与实测，不是成品代码：
  - `bgremove-research.md`：经典像素算法 vs 离线 ML 模型的实测对比（含"白标签被挖掉"的复现）。
  - `evidence/`：benchmark 脚本与三路线对照图。
  - `edge-analysis/`：白边量化脚本、放大 4 倍的边缘对比图。
- `fixtures/corpus/` —— 黄金样例：7 张原图 × {`原图`, `正常图`, `有白边翻车的`}，规格里的验收指标就靠它。
