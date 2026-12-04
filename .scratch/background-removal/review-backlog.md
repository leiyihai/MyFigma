# 合并过程中累积的 code-review 待办

这些是各票合并时 merger 子代理挖出来的问题。它们都不是"票没做完"，而是**跨票的一致性、覆盖缺口与契约风险**，所以不在单票里修，统一留给收尾的 code-review。

## 确定性缺陷 / 冗余

- [ ] **插件 4096 判定用图层 bbox，会误杀常见场景**：Figma 的上限约束的是**图片资源像素尺寸**，不是图层 bbox。把 1000px 图放大到 8000px 图层展示是完全正常的用法，现在会被计划阶段提前拒掉。修法：删掉 `plan.ts` 里基于 bbox 的 `too-large` 拒绝（或降级为提示但仍尝试），只保留 `auto.ts` 解码后基于 `source.width/height` 的硬性限制——那道已经能拦住真正超限的图，且满足"明确拒绝、不静默缩小"。需要同步改票 07 的验收措辞（"图层尺寸" → "图片像素尺寸"）。
- [ ] `ALPHA_FLOOR` 的钳制在 `src/core/mask.ts`（`softAlpha`）与 `src/core/index.ts`（`ALPHA_FLOOR_BYTE`）各做了一次。merger-04 实测：去掉 mask 那一层，16 条测试仍全绿——说明它只影响 `foregroundRatio`，且**零测试覆盖**。要么删掉一层，要么给它补一条断言（"α 落在 (0,0.15) 时 foregroundRatio 不计入"）。

## 测试覆盖缺口

- [x] **低置信度但 `supported=true` 的分支零覆盖**：`main()` 里 `autoProcessable ? 0 : 1` 这条"可支持但不能自动处理 → 退出码 1"的路径没有任何测试走到（7 张语料全部 autoProcessable，两个合成用例一个不支持、一个贴边）。票 06 会实现 `_review/` 归置，应在这条路径上补端到端断言。**票 06 已补**：`test/cli-batch.test.ts` 用白底 + 230 灰方块的合成图（supported=true、confidence=0）走到批量 `_review/` 归置与退出码 1。
- [ ] **`--json` 值域未断言**：只钉了类型（`typeof === 'number'`），没有断言 `0 ≤ confidence/backgroundConsistency/edgeAnomaly/foregroundRatio ≤ 1`、`background` 各通道是 0–255 整数、`input` 等于实际入参。把 0.98 写成 98 仍然通过。
- [ ] **告警词表只钉了 3 个里的 2 个**：`background-not-uniform` 在 CLI JSON 断言里从未出现，改名不会有测试变红。

## 契约风险

- [ ] JSON 暴露了 `backgroundConsistency` 与 `edgeAnomaly`，它们是置信度公式的两个乘数。规格只要求"置信度"。以后换公式（加因子、改 min）时，这两个字段要么变成残迹、要么被迫改契约。判断：保留（用户可诊断）还是收成一个 `confidence` + `reason`？
- [ ] `reason` 文本硬编码阈值 200，测试还 `match(/200/)`。调阈值就会红——对可读性是好事，但把文案和常量绑死了。是否改成从常量插值。

## 规格欠账

- [ ] **背景估计没有拟合低阶平面**（规格"算法决策"第 1 条要求，票 01 以"避免提前建造"为由跳过）。当前靠容差 24 吸收轻度渐变；更强渐变会被 `background-not-uniform` 拦下进 `_review`。需要在收尾时决定：补实现，还是把规格改成"v1 只处理均匀背景、渐变图降级"。

## 规格欠账（票 08 合并时确认）

- [ ] **手动参数只进不出**：`applyManual` 确实把参数存进了 `clientStorage`（`cutout.manual.params`），但自动模式从没读过——`plugin/code.ts` 的 `runAuto()` 调 `runAutoMode(host, bridge.codec)` 不传第三参，`auto.ts` 里 `options.cutout` 未定义就走核心默认值。规格与用户故事 8 要求"调好的参数记住，下次自动模式直接复用"。`AutoOptions.cutout` 这个缝已经存在且全仓无人使用，像是为此预留。接法：启动自动模式前 `storage.load()` → `normalizeManualParams` → `toCutoutOptions` → 作为 `cutout` 传入，读失败回落默认。需要入口级测试：先手动 erode 6 应用 → 切自动 → 断言写回结果等于 `core(源图, erode 6)`。
- [ ] 票 08 的"偏离规格"小节写着"无功能性偏离"，与事实不符，需要补记这条欠账。

## 测试薄弱点（票 08 合并时）

- [ ] `test/plugin-manual-e2e.test.ts` 的 `expected` 是在 `applyManual` **之后**用同一个 `params` 对象算的。当前代码只做两次拷贝所以没问题，但若将来有人在 `applyManual` 里原地改 `params`，期望值会跟着变，断言会退化成"错的比错的"。应在调用前快照。
- [ ] 同处 `assert.notEqual(appliedParams.erode, toCutoutOptions(...).erode * scale)` 是装饰性断言（6 ≠ 4.06 恒成立），真正承载判断的是上一行的逐像素 α 比对。

## 待判断的耦合

- [ ] `src/plugin/manual-run.ts` 从 `../batch/trim.ts` 引了 `trimTransparent`，形成 plugin → batch 的新边（此前 plugin 只依赖 core 与自身）。`trim.ts` 是纯函数、零 node 依赖，纯净度没问题，但分层上"插件依赖批处理模块"读起来别扭——考虑挪到 core 或一个中立的共享层。

## 已确认无问题的点（别再查一遍）

- `src/core/` 是纯函数、零依赖、无随机性、无 fs/canvas（可在 Figma 插件里原样复用）。
- 票 04 改动的那批"公式几何"断言没有被弱化：merger-04 用变异测试验证过，改公式即红。
- 票 03 对既有测试是纯追加，零删除。
- 票 05 的 `DEFAULT_ERODE` 未动，值仍为 1。
