---
name: ui-design
description: 游戏 UI 全流程入口：用 HTML 沟通原型和拆分方案，确认当前版本与范围后分批搭建 Figma 换皮稿。
disable-model-invocation: true
---

# 游戏 UI 全流程

用户主动选择本入口时，串联以下任务。先从对话和现有成果恢复当前阶段，只补缺失项；各任务的具体规则由其技能维护，不在这里复制。

1. 先由 `ui-design-align` 按[原型前对齐](references/ui-alignment.md)完成「功能 → 主题包装」；已有明确认可的内容直接沿用，两项通过后再加载 `ui-design-prototype` 制作并自查 HTML。
2. 用户要求组件画布或需要可视比较拆分方案时，交给 `ui-design-prototype`；Figma 组件策略由 `ui-design-figma` 引用的规范维护。
3. 用户请求转入 Figma 时，交给 `ui-design-figma`。

用户已指定获认可的现成设计稿时，从相应任务接手，不强制重做 HTML。独立只读检查使用 `ui-design-review`，不是全流程必经步骤。明确的局部修改进入对应产物技能，只重新确认受影响的重要决策。
