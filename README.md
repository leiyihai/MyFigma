# Game UI Design

先对齐功能需求和主题包装，再用简洁的可交互 HTML（6-3-1 配色、零文档贴图）验证界面与演出，组件画布按需制作。确认后通过 **Figwright 桥接 Figma** 优先查组件索引并按复合组件优先搭建或换皮；设计者换皮后再扩展指定界面与状态。

## 从这里开始

换到另一台 Windows 电脑时，按 [Windows 换机指南](docs/windows-workflow-restore.md) 导出私有备份、克隆后恢复项目工作流。备份只迁移插件启动栏布局和智能抠图模型；`需求/`、`交付/` 仍由你自行处理。

这是服务游戏 UI 的**技能包 + 工具包**。技能按任务决定产出和停止点，工具负责预览、测量或编辑；没有某个客户端的专用面板，也可以交付原型，并如实说明验证缺口。

### 技能入口

| 技能 | 做什么 | 交付与停止点 |
| --- | --- | --- |
| [ui-design](.agents/skills/ui-design/SKILL.md) | 用户主动选择的全流程入口 | 串联 HTML 沟通与 Figma 搭建，写入前集中核对 |
| [ui-design-align](.agents/skills/ui-design-align/SKILL.md) | 先对齐功能，再确认主题包装 | 两项通过后进入原型；未定则继续讨论 |
| [ui-design-prototype](.agents/skills/ui-design-prototype/SKILL.md) | 制作／修改简洁交互原型（6-3-1 配色）或组件画布，并自查 | 当前 HTML 与必要验证缺口，等待反馈 |
| [ui-design-review](.agents/skills/ui-design-review/SKILL.md) | 只读检查 HTML、Figma 或组件拆分结果 | 按影响排序的问题、位置和证据，不修稿 |
| [ui-design-figma](.agents/skills/ui-design-figma/SKILL.md) | 查索引复合优先搭建、局部改稿或防变形换皮 | 按本批交付并增量同步索引；有换皮工作时暂停，不重建整套稿 |
| [ui-design-workspace](.agents/skills/ui-design-workspace/SKILL.md) | 整理已有 Figma 画布或治理跨页公共组件库与索引 | 默认整理当前 Page；公共库模式归集三类公共页并维护 `docs/figma-catalog/` JSON 索引 |
| [ui-design-assets](.agents/skills/ui-design-assets/SKILL.md) | 按当前 Figma 界面整理游戏切图 | 交付独立素材板；明确要求时导出文件 |

单项任务可以直接接手已有成果。制作时自查不必再跑独立检查任务；明确局部修改归对应产物技能，只重新确认受影响的重要决策。

### DSH

在本项目工作区使用标准模式，从斜杠菜单选择技能，或在消息中输入 `/ui-design-align`、`/ui-design-prototype`、`/ui-design-review`、`/ui-design-figma`、`/ui-design-workspace`、`/ui-design-assets`；`/ui-design` 为主动调用的总入口。可附 `@` 需求文件与辅助说明。单项技能也可按自然语言意图加载，加载不等于修改授权。

例：`/ui-design-review 只检查这份 HTML 的布局与交互，先别改`。具体菜单发现和工具可用性以当前会话为准；项目文档不保证本机 profile 状态，不自动安装插件或关闭同名入口。

### Pi 与其他客户端

Pi 使用 `/skill:ui-design` 等 `/skill:<技能名>`，已有会话更新技能后执行 `/reload`。整理示例：`/skill:ui-design-workspace 整理当前 Figma 页`；只想看建议时说「看看怎么整理，别改」。其他客户端使用各自的技能调用方式；不支持发现时，明确要求 AI 阅读相应技能入口及其参考后执行。不要把 Pi 命令当作 DSH 语法。

技能未出现时先核对当前工作目录、客户端技能目录、信任设置和同名冲突，再按客户端机制重载。总入口仅供用户主动调用，不出现在模型自动发现列表中是预期行为。

## 工具包与任务链路

- **HTML 沟通**：在浏览器直接打开原型，体验布局与交互；打开组件画布，平移、缩放或适应全览，查看组件小样、变体、来源和复用关系。反馈给 AI 修改 HTML，无需专用工作台或文件协议。
- **Figma 工具箱**：集中存放 Figwright、独立九宫格、图片抠图、选区导出 HTML 插件及配套工具；没有统一启动器，在 Figma 内使用。见[Figma 工具箱说明](tools/figma-tools/README.md)。
- **Pi 伴随窗口**：独立的 Windows 窄幅窗口，在官方 Ligma 旁粘贴参考图、与 Pi 对话并把生成结果确认后回贴到当前页面。见[Pi 伴随窗口说明](tools/ligma-companion/README.md)。
- **占位资源工具**：现有脚本生成、合成和内联 PNG；使用方法见[占位资源脚本](.agents/skills/ui-design/references/layout-preview.md#占位资源脚本)。

全流程是：[功能对齐 → 主题包装确认](.agents/skills/ui-design/references/ui-alignment.md) → HTML 原型边看边改（组件画布按需）→ 用户请求进入 Figma，核对认可版本、已定复用关系、目标和本批范围 → 分批搭建并等待换皮。需求只有功能或包装偏弱时，先比较包装方向，未选定就不制作新原型。已有稿局改沿用已定方案，不重跑无关讨论；后续换皮以实际 Figma 为准，跨产物同步按本次范围处理。只读检查不写入任何产物。

渲染、尺寸测量、实际操作分别记验证状态。静态代码、截图或无报错不能证明点击路径通过；工具缺失时仍可交付 HTML，但不将未做的检查说成通过。

## Figma 搭建前的环境准备

```text
AI / MCP 客户端 → Figwright MCP → 本地桥接 → Figma 插件 → Figma 设计稿
```

1. Pi + Windows 使用[换机恢复入口](docs/windows-workflow-restore.md)准备项目级 Figwright MCP；其他客户端按 [Figwright 官方说明](https://github.com/awdr74100/figwright#setup) 配置兼容服务。在 Figma 桌面端从[本仓库的 v0.8.1 清单](tools/figma-tools/figwright-plugin-v0.8.1/manifest.json)导入插件。
2. 保持服务与插件版本兼容，在目标文件运行插件，确认 Connected。
3. 在可写的 Figma Design 中打开目标文件，提供文件、页面和修改范围；多文件连接时确认绑定正确目标。

技能提供流程，不自带桥接工具。仅有技能或插件文件不代表服务已连接；默认不切换官方 Figma MCP 或其他编辑器。

## 文档以哪个为准？

- [共同约定](.agents/skills/ui-design/references/common.md)：基准尺寸、接手现有成果、版本确认与交付边界。
- [原型前对齐](.agents/skills/ui-design/references/ui-alignment.md)：功能与主题包装的完成标准、方案比较及进入 HTML 的关卡。
- [HTML 制作](.agents/skills/ui-design/references/layout-preview.md)与[原型工艺](.agents/skills/ui-design/references/prototype-craft.md)：制作、状态模拟和自查。
- [Figma 技能入口](.agents/skills/ui-design-figma/SKILL.md)：直接区分局部修改／换皮、首批搭建与增量补齐；[换皮维护](.agents/skills/ui-design/references/figma-ui.md)集中约束索引复用、轻量排版层级、防拉伸变形与成果保护；[公共库治理与索引](.agents/skills/ui-design/references/library-catalog.md)定义三类公共页归集与 `fileKey` JSON 索引。
- [组件拆分与验收](.agents/skills/ui-design/references/component-decomposition.md)：拆分判断、组件画布和反馈方式。
- [公开技能研究](docs/research/figma-building-skills.md)：一手来源、借鉴点与不适用范围，按需查阅。
- [讨论记录与 Skill 选择](docs/ui-design-discussion-summary.md)：最终决定、已完成／未验证项及后续技能路线；是状态快照，不替代执行规范。
- [术语表](.agents/skills/ui-design/references/GLOSSARY.md)：产物与设计概念。

单项入口按分支读取参考，参考暂集中存放在总入口目录，便于共享并保留现有脚本路径；这不意味着每个任务要读完整套规范。策划需求仍放在具体功能文档中。

## Figma：一个入口，按本批范围执行

- **局部修改**：直接修改指定美术、属性、组件或布局，检查改变项与保持项，不补做无关原型或画布。
- **首批搭建**：起始只建「组件、设计稿、素材」三个顶层分区。界面放设计稿，主组件／组件集放组件，素材留给后续换皮美术；复用优先级与组件化按[搭建规范](.agents/skills/ui-design/references/figma-ui.md#查索引与复合优先复用)处理。不制作换皮前对照图。
- **增量补齐**：换皮就绪后复用实际成果补齐指定页面／状态；后续新建和调整的本地组件也归组件区，变体只用原生组件集，不套展示分区或添加辅助说明。没有新增源就不要求再换一遍皮；新增源先说明并确认。
- **手游适配**：HTML 与 Figma 共用布局约束原则；Figma 搭建取消宽屏拉宽实测复检，HTML 默认只验基准尺寸，详见[共同约定](.agents/skills/ui-design/references/common.md#手游适配html-与-figma-共用)。
- **切图另做**：明确要求整理游戏切图时，另建「切图素材」区，与换皮用「素材」区分开。现有页面迁移及旧对照图清理由用户另行指定；正常验收截图仍保留。

自然语言即可分流，无需新增技能名或固定参数：

```text
/ui-design-figma 先做首批代表界面和换皮源，别铺开其他页面
/ui-design-figma 本批已换好，复用现有成果补齐我指定的其他状态
```

## 在其他项目使用

复制全部 `ui-design*` 技能目录到目标客户端支持的同一技能父目录，保留它们之间的相对结构及共享参考／脚本；不要仅复制单个入口。工具包按各工具说明单独使用，组件拆分不是技能包运行前提。避免同名重复安装，通用协作规则遵循目标项目。

移动或修改技能后需重载客户端资源。文档与路径检查不代表技能已成功加载，也不代表 Figma 桥接、换皮和实例交换已经实测。
