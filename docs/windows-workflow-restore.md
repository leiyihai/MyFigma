# Windows 换机：恢复项目工作流

从另一台 Windows 电脑克隆 MyFigma 后，可以恢复 Pi 的项目技能、HTML 预览、Figwright 和完整 Figma 工具箱，包括原来的插件启动栏布局。克隆目录可以在不同盘符。`需求/`、`交付/`、个人 Pi 设置、Figma 登录和抠图配对不参与迁移。

## 1. 旧电脑：导出换机备份

在旧电脑的仓库根目录打开 PowerShell，选择一个**尚不存在、位于仓库外**的私有目录：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup-workflow.ps1 Export -BackupPath 'D:\Private\MyFigma-backup'
```

执行策略参数只对本次 PowerShell 进程生效。仅从你信任的克隆运行脚本。把整个 `MyFigma-backup` 目录私下传到新电脑，不要上传到代码仓库或公开分享。它包含固定项身份、顺序和记住的命令，以及已有的 ISNet 模型（当前约 170 MiB）与校验清单。不复制 Figma 用户目录、旧 manifest 路径、签名图标链接或令牌。导出不会联网或下载模型；如果模型不在默认位置，可用 `-ModelPath 'D:\Models\isnet-general-use.onnx'` 指定原文件。

## 2. 新电脑：克隆后运行一次恢复命令

准备 Git、支持项目级 MCP 的 Pi（本项目核对的是 Pi `1.8.0`）、Figma 桌面版、Node.js `22.12+` LTS（或兼容的 `20.19+`）、64 位 Python `3.11–3.14`（建议 `3.12` 或 `3.13`）。脚本只提示缺少的基础软件，不代装、不修改 PATH。打开新克隆的**根目录**，完全退出 Figma，再运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup-workflow.ps1 Restore -BackupPath 'D:\Private\MyFigma-backup'
```

- 校验两个备份文件后才恢复；已有同内容文件直接跳过，已有不同模型或 Dock 布局则先询问，确认后保留目标机旧文件的 `*.before-restore-*.bak`。不合并固定项。Figma 没有完全退出时只跳过 Dock 布局，不阻塞模型和其他工具。
- 你确认后，脚本安装项目内 Figwright MCP `0.8.1`，按锁文件安装和构建四个开发插件，同时构建 Dock 安装器所需产物。在项目内的 Python 虚拟环境中安装智能抠图依赖（CPU 版），不会改全局 npm/Python 环境、运行 Dock 安装器或设置助手自启。
- 有缺项时脚本继续做可用部分，并报告警告；`Restore` 退出码为 `1` 表示至少一项自动恢复未完成。`Check` 可以只查看基础环境、文件和插件构建状态，不做安装或恢复；显示 `READY` 只代表 manifest 引用的入口文件已存在。
- 若只需重试备份恢复，在 `Restore` 命令末尾加 `-DataOnly`；不重跑依赖安装。若本机设有 `MYFIGMA_MATTING_MODEL`，脚本使用该位置；如用 `-ModelPath` 恢复到其他位置，后续启动助手也传同一个参数。

## 3. Figma 和 Pi：完成首次确认

1. **Figma 开发插件**：登录 Figma Desktop，从「插件 → 开发 → 从清单导入插件」导入下面五份 `manifest.json`。使用新克隆的路径，不复制旧客户端的注册记录。脚本也会打印这些绝对路径。
   - [Figwright](../tools/figma-tools/figwright-plugin-v0.8.1/manifest.json)
   - [Power-Slice](../tools/figma-tools/nine-slice-plugin/manifest.json)
   - [图片抠图](../tools/figma-tools/image-matting-plugin/manifest.json)
   - [Cutout · 去背景](../tools/figma-tools/icon-cutout-plugin/manifest.json)
   - [选区导出 HTML](../tools/figma-tools/selection-html-export-plugin/manifest.json)
2. **Pi 与 Figwright**：从仓库根目录启动 Pi，按需要登录模型供应商，只在信任此克隆时授予项目权限。项目的 [MCP 配置](../.pi/mcp.json) 会覆盖同名用户级 `figwright` 条目，但不会修改全局设置。若曾安装替代 Pi 内置 MCP 的扩展，先在 `/mcp` 确认当前用的是项目配置。打开目标 Figma Design 文件，运行 Figwright 插件，确认 **Connected** 且绑定正确目标。连接后请 Pi 只读读取当前页面或选区。
   已经在旧电脑用全局 `figwright` 的用户也要先准备项目内运行时，再重启 Pi 或 `/reload`，否则受信任的项目配置会指向一个尚未安装的入口。
3. **插件启动栏**：如果新电脑还没有 Dock，按 [Dock 的安装说明](../tools/figma-tools/figma-plugin-dock/README.md#使用) 单独确认安装；这是客户端级变更，不等同于导入开发插件。现有实机验证只覆盖 `126.10.7`，其他客户端版本不能保证兼容。打开 Figma Design 文件，确认右侧 Dock 显示；用底部 `+` 面板刷新插件目录，必要时先从原生菜单运行一次对应插件，让 Dock 重新取得图标。社区插件必须在目标账号中可用；若某项没有权限、已下架或仍缺图，保留原位并记为缺项，不用别的插件顶替。
4. **智能抠图**：从仓库根目录运行下面的命令。新电脑会建立自己的配对；自动配对失败时，按[助手配对说明](../tools/figma-tools/matting-helper/README.md#令牌配对)操作。模型和依赖就绪不代表推理已通过。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\setup-workflow.ps1 StartMatting
```

## 验收清单

- 在 Pi 调用 `/skill:ui-design-prototype`，用浏览器打开一个 HTML 原型，实际点击一个交互。
- Figwright 成功只读返回目标 Figma 文件里的页面或选区；五个开发插件在原生「开发」菜单可启动。
- 右侧 Dock 与旧机固定项顺序一致（原布局为 8 项），逐一点击验证启动。仅显示图标、出现首字占位或有入口启动失败，均不能记为完全一致。
- 在图片抠图插件用一张主体清楚、四边不是纯黑或纯白的图片跑智能抠图，确认返回透明图且实际走 `isnet`（纯色底可能只走颜色反解，不能验证模型）。

没有在新电脑完成的实机检查，记为「待验证」。
