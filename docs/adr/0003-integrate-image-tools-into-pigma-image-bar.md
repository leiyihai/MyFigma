# 将自用图片工具分层整合进 Pigma 图片工具栏

我们在 Pigma 的图片工具栏中采用「原生零弹窗 + 同级插件直达」的分层整合，而不是只放插件启动器或把全部重交互工作台重写进页面浮条。白底抠图、特效抠图、图标拆分、反相与图片描边直接复用仓库既有的 `packages/image-matting` 纯 JS 核心与 `window.figma` 在画布就地执行（不修改原图，结果建在原图右侧），且单源码维护；手动裁切直接沿用 Figma 原生裁剪，通用智能抠图直接沿用 Ligma 内置 BiRefNet「移除背景」，不接入 Python `matting-helper`；重度大图交互的「镂空」与「九宫格（Power-Slice）」随 Pigma 内置打包（优先跑用户手动导入的开发版），作为同级入口通过 Ligma 插件运行器拉起（其中「镂空」经 `figma.command` 直达 720×720 大图）。因 Ligma 控制台 `window.figma` 无 `pluginId`、`setPluginData` 不可用，相关插件与原生结果标记采用「私有 `pluginData` + 命名空间 `sharedPluginData`」双向兼容，确保同一设计稿在官方 Figma 与 Pigma 间无损互通。

[功能规格](../pigma-image-tools-spec.md)
