# Issue tracker: Local Markdown

本仓库的 issue 与规格以 markdown 文件形式存放在 `.scratch/`。

## 约定

- 一个功能一个目录：`.scratch/<feature-slug>/`
- 规格：`.scratch/<feature-slug>/spec.md`
- 实现 ticket：一张一个文件 `.scratch/<feature-slug>/issues/<NN>-<slug>.md`，从 `01` 编号；不要合并成单个 tickets 文件
- triage 状态写在每个 issue 文件靠顶部的 `Status:` 行，角色字符串见 `triage-labels.md`
- 评论与讨论历史追加到文件底部 `## Comments` 标题下

## 当技能说 "publish to the issue tracker"

在 `.scratch/<feature-slug>/` 下新建文件（目录不存在就建）。

## 当技能说 "fetch the relevant ticket"

读取对应路径的文件。用户通常会直接给出路径或编号。

## Wayfinding 操作

用于 `/wayfinder`。**地图**是一个文件，每张 ticket 一个**子文件**。

- **Map**：`.scratch/<effort>/map.md`（Notes / Decisions-so-far / Fog 正文）
- **Child ticket**：`.scratch/<effort>/issues/NN-<slug>.md`，从 `01` 编号，正文写问题本身。`Type:` 行记录类型（`research`/`prototype`/`grilling`/`task`）；`Status:` 行记录 `claimed`/`resolved`
- **Blocking**：靠顶部的 `Blocked by: NN, NN` 行。列出的文件全部为 `resolved` 时才算解除阻塞
- **Frontier**：扫描 `.scratch/<effort>/issues/`，取 open、未被阻塞、未被认领的文件，编号小的优先
- **Claim**：把 `Status:` 改成 `claimed` 并保存，先认领再动手
- **Resolve**：在 `## Answer` 标题下追加答案，把 `Status:` 改成 `resolved`，再把上下文指针（要点 + 链接）追加到 `map.md` 的 Decisions-so-far
