# 复核结论与遗留

两轴 code-review（Standards / Spec）已跑完，问题已修。这份清单记录**修了什么、什么是有意保留、什么还没做**，避免下次重新争论同一件事。

## 已修

- **单文件模式会覆盖输入**（数据丢失级）：新增 `isSameFile` 路径规范化比较（realpath + Windows 折大小写），命中即退出 2；5 条测试覆盖同路径、`./a.png`、大小写、软链接（本机无权限建软链接，该条跳过）。
- **泛洪种子只取最外 1px** → 改取整个采样环（3px）。白底 + 1px 220 灰边框的复现用例先红后绿；7 张语料指标逐项未变。
- **插件 4096 用图层 bbox 判** → 改为只按图片像素尺寸判。8000×8000 图层里放 1024² 图能正常处理。
- **批量把"不支持"也产成品** → 拆成"低置信度（产出 `_review/__lowconf`）"与"不支持（只留 `__debug.png` 与清单）"。
- **手动参数没喂给自动模式** → `runAuto()` 先读 `clientStorage` 再传 `AutoOptions.cutout`；入口测试断言写回结果与 `core(源图, erode 6)` 逐字节 α 相同。
- **用法文案/术语/注释**：`--help` 与默认值矛盾、`_Avoid_` 词（收缩/可信度）、`background.ts` 把一致度叫成置信度。
- **重复与死代码**：`message()` 五份 → `src/errors.ts`；sharp 解码五份 → `src/io/image.ts`；报告字段映射一份；滑杆量程由 `MANUAL_RANGES` 单点下发；删 `fatal` 参数与 `GateCase`；`--erode 0` 不再被真值判断吞掉；`bridge` 去掉 `(value: never)` 与 `as never`。
- **`--json` 值域与告警词表**：0–1、0–255 整数、告警只允许三个已登记的词。

## 有意保留（不是遗漏）

- **JSON 暴露 `backgroundConsistency` 与 `edgeAnomaly`**：它们是用户判断"为什么这图没把握"的依据。代价是换置信度公式时要一并改契约——接受。
- **`reason` 文案里带阈值数字**，测试断言 `/200/`：数字现在由 `MIN_BACKGROUND_LUMA` 插值，改阈值本就该让测试红，这是提醒而不是耦合。
- **`plugin` 依赖 `batch/trim.ts`**：`trimTransparent` 是纯函数、零 Node 依赖，纯净度没问题；为它多建一层共享模块收益不大。
- **`plugin-manual-e2e` 的期望值在 `applyManual` 之后计算**：当前实现只做拷贝，不存在原地修改；要更稳可在调用前快照。

## 仍未做（明确的技术欠账）

- `ALPHA_FLOOR` 在 `mask.ts` 与 `index.ts` 各钳制一次，其中 mask 那次只影响 `foregroundRatio` 且无独立覆盖。
- **低阶平面拟合**：已从规格移除，转入"已知局限"——容差吸收约 24 级漂移，更强的渐变会判为不可自动处理。补它是独立一票的事。
