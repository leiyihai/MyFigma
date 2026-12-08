# Figma 工具箱

插件在 Figma 桌面端的开发插件菜单中导入并使用。插件启动栏是客户端级启动器，按自己的安装器装入客户端，不是开发插件。

| 插件或配套工具 | 用途与入口 |
| --- | --- |
| Figwright v0.8.1 | [导入清单](figwright-plugin-v0.8.1/manifest.json)，用于 AI 搭建 Figma 界面；见[原始仓库](https://github.com/awdr74100/figwright)和[发布校验与许可](figwright-plugin-v0.8.1/UPSTREAM.md)。MCP 服务需按[搭建准备](../../README.md#figma-搭建前的环境准备)单独配置。 |
| Power-Slice | [导入清单](nine-slice-plugin/manifest.json)，独立生成、升级和编辑九宫格。 |
| 图片抠图 | [导入清单](image-matting-plugin/manifest.json)，支持智能抠图、特效抠图与白底抠图（泛洪保洞），可把图标合图按连通域与白缝拆成多个图标；支持批量处理与统一尺寸副本，默认收起为快捷条（图标＋一键执行），展开为精简设置面板；另有按像素边界手动裁切的「裁切」页签与同窗口大图裁切工作台，可为自动裁边漏裁兜底。抠图结果按抠图原图像素尺寸回贴，图标散图按内容裁到原始像素、按图层缩放摆在合图右侧；见[插件说明](image-matting-plugin/README.md)。 |
| Cutout · 去背景 | [导入清单](icon-cutout-plugin/manifest.json)，自动或手动去除 AI 图标背景，也有批处理 CLI；见[插件说明](icon-cutout-plugin/README.md)。 |
| 选区导出 HTML | [导入清单](selection-html-export-plugin/manifest.json)，把选中的**一个 Frame** 导出为可双击打开的单文件自包含 HTML：固定设计尺寸的 stage、等比缩放居中、1:1 切换、固化提示词与末尾元数据。按图层还原几何、渐变、描边、圆角、投影、裁剪、图片填充、真实文本与子集字体；无法用 CSS 还原的图层整块贴图为不透明位图。导出后面板显示完整报告（屏数、图层数、素材数、体积、完整性、缺项、整块贴图／降采样／未匹配字族／隐藏／跳过清单），并可「复制提示词」；见[插件说明](selection-html-export-plugin/README.md)。 |
| 智能抠图助手 | [启动、自启、配对与模型配置](matting-helper/README.md)，为「图片抠图」插件提供本机 ISNet 智能抠图；默认手动启动、可安装登录自启，不下载模型。 |
| 插件启动栏 | [安装与使用](figma-plugin-dock/README.md)，常驻编辑器右侧，固定并快速运行普通 Figma 插件。 |

目录改名后，已导入的开发插件如果仍指向旧路径，请在 Figma 从新位置重新导入相应清单。插件 ID 和已有设计数据不变。

## 文档入口

| 要查什么 | 入口 |
| --- | --- |
| Power-Slice 规格 | [独立九宫格规格 #43](https://github.com/leiyihai/MyFigma/issues/43)（以 #44 的脱钩规则为准） |
| 领域术语 | [GLOSSARY.md](../../GLOSSARY.md) |
| 普通图片转换、普通单图组件手动九宫格升级、原位修改边距 | [Power-Slice](nine-slice-plugin/README.md) |
| 九宫格图片精简、生成组件与缩放后边距修复规格 | [九宫格图片精简规格](docs/compact-nine-slice.md) |
| 切片规划、Figma 适配与几何换算 | [九宫格核心](packages/nine-slice/README.md) |
| 选区导出 HTML 的用法、导出稿结构、导出报告与真实客户端验收步骤 | [选区导出 HTML 插件](selection-html-export-plugin/README.md) · [规格 #59](https://github.com/leiyihai/MyFigma/issues/59) · [验证记录](selection-html-export-plugin/VALIDATION.md) |
| 真实客户端自动化与平台问题排查 | [真实 Figma 测试指南](docs/real-figma-testing.md) |

后续需求变更以关联 Issue 的最新确认为准。规格说明应有行为，README 说明如何使用，验收记录只证明当时实际执行的范围。

## 验证方式

以下是开发时可复用的命令。已安装依赖后，从各目录运行：

| 目录 | 命令 | 实际边界 |
| --- | --- | --- |
| `packages/nine-slice` | `npm run typecheck && npm test` | 切片规划、像素处理与几何换算 |
| `nine-slice-plugin` | `npm run typecheck && npm test` | 公开插件消息入口、构建后的浏览器预览 |
| `selection-html-export-plugin` | `npm run typecheck && npm test` | 生成器纯函数（含报告完整性与跳过层）、伪造 `figma` 的主线程行为（含缺项分类）、真实导出稿与面板下载／复制提示词 |

Node 测试钩子会构建相关产物。九宫格浏览器回归使用 Playwright Chromium；未安装时先取得安装许可。Figma API 替身和浏览器消息宿主不证明真实裁剪、约束传播、实例尺寸或渲染。历史结果及尚未覆盖项见各插件验证记录。

## 归档记录

资源导入器及其 Rust 本地资源助手已于 2026-12-06 停用，从 main 移除代码、构建产物和使用入口；智能抠图助手与 Power-Slice 保留。

归档标签：`archive/resource-importer-2026-12-06`，对应提交 `a8a8732316b29e80c22ec01a93f06604b644b121`。标签保留停用前的完整已跟踪源码、说明、测试和历史验收记录；不收录本机令牌、缓存或构建目录。既有 Issue 和其他插件中的历史验证记录保留，不代表导入器仍在维护。

查阅归档（不切换当前工作区）：

```sh
git show archive/resource-importer-2026-12-06:tools/figma-tools/atlas-import-plugin/README.md
git show archive/resource-importer-2026-12-06:tools/figma-tools/local-helper/README.md
git show archive/resource-importer-2026-12-06:tools/figma-tools/README.md
```
