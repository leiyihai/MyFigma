# Pi 伴随窗口

独立的 Windows 桌面窗口，在官方 Ligma 旁与 Pi 对话：粘贴参考 PNG、查看流式回复和生成结果，确认当前回贴目标后再新增一个图片图层。不修改官方 Ligma 安装包，也不新增 Pi 生图服务或模型。

功能规格见 [Windows：Pi 伴随窗口与 Ligma 图片闭环](../../docs/ligma-pi-companion-spec.md)（Issue #86）；开发交接见[给 DeepSeek 的开发交接](../../docs/ligma-pi-companion-agent-guide.md)。

## 运行前准备

- Windows 10/11，以及本机已安装的 .NET 10 Windows Desktop runtime/SDK（项目不引用额外 NuGet 包）。
- 本机已配置好的 Pi CLI（`~/.pi/agent/bin/pi.cmd` 或 PATH 中的 `pi`）和 Node.js；伴随窗口会以 `--mode rpc --approve --no-mcp --session-dir <独立目录>` 启动自己的 Pi 会话，复用已有模型配置和 MyFigma 项目技能，不接管 Pi CLI 会话，不写 Pi 默认模型设置。
- 可选：已配置的 [`pi-subscription-usage`](https://github.com/leiyihai/pi-subscription-usage) 包。窗口通过随附的 Pi 扩展转发其 `subscription-usage/status/v1` 结构化事件，只显示百分比、窗口和重置时间，不读凭据、不查询账号、不提供重置券操作。
- 需要回贴时，已有 MyFigma 工作流应已在本机 `127.0.0.1:3055` 运行兼容的 Figwright MCP 服务，并在官方 Ligma（`0.48.0` 内置插件 `0.7.0`，或 MyFigma 清单的 `0.8.1` 插件）打开可编辑文件且显示 **Ligma MCP Connected**。窗口不自动安装、更新或启动桥接服务，也不修改 `@figwright/mcp` 端口或 MCP 配置。当前验证过的组合见代码中的 `FigwrightCompatibility`，未验证的组合会拒绝写入。
- 首次使用前按项目说明准备 Pi 登录与技能；不要把凭据、个人配置或设计素材提交进仓库。

## 构建与启动

```powershell
dotnet build tools/ligma-companion/src/MyFigma.Companion/MyFigma.Companion.csproj
tools/ligma-companion/src/MyFigma.Companion/bin/Debug/net10.0-windows/MyFigma.Companion.exe
```

默认打开窄幅窗口。`--hidden` 启动时不显示窗口，可只用托盘图标或快捷键唤出。窗口只保存快捷键到 `%LOCALAPPDATA%\MyFigma\Companion\config.json`，会话文件放在 `%LOCALAPPDATA%\MyFigma\Companion\sessions`。

## 使用

1. 在 Ligma 或 Figma 编辑器选中内容，复制为 PNG；在伴随窗口按 `Ctrl+V`，PNG 只作为**待发送附件**显示缩略图和移除按钮，不上传、不发送、不读取选区。
2. 输入文字后点击「发送」或按 `Ctrl+Enter`；默认 `Shift+Enter` 换行。发送后显示流式回复，头部有「停止」和「新建会话」；工具调用和工具文字默认折叠，图片结果直接显示预览。
3. 生成/工具图片下方的「插入当前页面」先实时读取 Figwright 当前前台文件会话和页面，弹出文件、页面及身份确认；点「确认插入」才写入一个图片图层（固定到确认过的页面 ID，不替换选区）。确认期间切页/切文件会拒绝写入并提示重新确认；只读、断连、失败或结果未知时保留图片，可点「复制图片」手动粘贴。
4. 底部状态栏显示当前模型、推理档位、上下文占用和订阅额度（短/周窗口）。点模型名打开可搜索选择器，仅空闲时切换模型和受支持的推理档位，下一条消息生效，草稿和附件保留；「详情」查看工作区、Git 分支、会话、Token、缓存命中率、费用、订阅额度窗口重置时间以及快捷键设置。
5. 默认快捷键 `Alt+Q`，仅在 Ligma 或伴随窗口位于前台时生效且可改键。主动唤出聚焦输入框；再次按键隐藏并把焦点还给 Ligma。离开 Ligma 或最小化时自动隐藏，回到 Ligma 按之前状态恢复且不抢画布焦点；手动收起后不会自动弹出。隐藏不暂停 Pi 任务。关闭窗口是隐藏，托盘菜单可退出。

## 测试与验收

默认无网络/无真实模型的窗口操作测试（Pi 与 Figwright 使用端点测试替身，剪贴板是真实 Windows 剪贴板）：

```powershell
dotnet run --project tools/ligma-companion/tests/MyFigma.Companion.Tests/MyFigma.Companion.Tests.csproj
```

按需运行的真实环境测试（使用本机凭据/客户端，不会提交凭据）：

```powershell
# 真实 Pi：模型/上下文/订阅额度对照、真实对话、参考图输入
$env:MYFIGMA_RUN_REAL_PI = '1'
dotnet run --project tools/ligma-companion/tests/MyFigma.Companion.Tests/MyFigma.Companion.Tests.csproj RealPi

# 真实 Ligma：先在 Drafts 新建并打开两个可编辑测试文件（可同名 Untitled）
# 测试会只在这两个测试文件里建 验收 Page B / 原有图层 / Pi 生成图，并在结束时留下验证图层
$env:MYFIGMA_RUN_REAL_LIGMA = '1'
dotnet run --project tools/ligma-companion/tests/MyFigma.Companion.Tests/MyFigma.Companion.Tests.csproj RealLigma

# 真实 Windows：启动构建产物，用系统 Alt+Q/前台窗口/最小化验证显隐和焦点
$env:MYFIGMA_RUN_REAL_WINDOWS = '1'
dotnet run --project tools/ligma-companion/tests/MyFigma.Companion.Tests/MyFigma.Companion.Tests.csproj RealWindowsForegroundTracking
```

当前已运行的自动化与实机结果、版本和未验证项见[验收记录](ACCEPTANCE.md)。
