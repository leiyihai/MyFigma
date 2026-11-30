---
name: ui-design
description: 游戏 UI 全流程入口：用 HTML 沟通原型和拆分方案，确认当前版本与范围后分批搭建 Figma 换皮稿。
disable-model-invocation: true
---

# 游戏 UI 全流程

用户主动选择本入口时，串联以下任务。先从对话和现有成果恢复当前阶段，只补缺失项；各任务的具体规则由其技能维护，不在这里复制。

1. 加载 `ui-design-prototype`：制作并自查可交互 HTML，用当前版本和用户沟通。会让原型做错方向的歧义先用 `ui-design-align` 解决；适合看稿再决定的问题直接用 HTML 展示。
2. 在 Figma 前用 `ui-design-prototype` 的组件画布展示拆分方案，与原型一起按对话反馈迭代；仅体验原型的任务不要求拆分。
3. 用户请求转入 Figma 时，交给 `ui-design-figma`。

用户已指定获认可的现成设计稿时，从相应任务接手，不强制重做 HTML。独立只读检查使用 `ui-design-review`，不是全流程必经步骤。明确的局部修改进入对应产物技能，只重新确认受影响的重要决策。

加载单项技能不等于取得修改授权；缺少工具时按该任务的实际验证缺口交付，不擅自安装依赖、改 profile 或替换桥接。
