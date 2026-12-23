# 在现有内嵌 Pi 面板上增量扩展，不转向移植 pi-web

我们在已有 Ligma 内嵌 Pi 面板上继续按需增量（如项目工作区切换、`/` 技能与高频内置指令补全），而不转向移植 `@earendil-works/pi-web-ui` 或内嵌社区 `pi-web` 本地服务。现有面板已经完成了 Ligma 窄栏几何吸附、实时主题同步、远程页面零权限隔离、Windows 原生 Shell 拖拽进画布、大图复制、SharedBuffer 回贴与订阅额度桥接；而新增的工作区与斜杠指令均可通过 Pi 1.8.0 原生 RPC（`--session`、`get_commands`、`compact`）轻量接入。面板定位固定为 Ligma 内的设计对话与素材工作栏，不演进为独立 Web 服务、文件管理器或完整 IDE。

[功能规格](../ligma-pi-panel-spec.md)
