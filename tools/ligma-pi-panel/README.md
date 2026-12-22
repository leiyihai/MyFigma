# Windows 自用 Ligma Pi 面板

基于官方 Ligma `v0.48.0`（`06b9bd77d460120a3330ac84c06fb37b270b9925`）。依次应用 [Pi 草稿补丁](0001-pi-draft.patch)、[Agents 竖栏入口](0002-agents-rail.patch)、[Agents 左栏定位](0003-agents-sidebar-geometry.patch)、[真实 Agents 边界](0004-agents-native-boundaries.patch)、[验收 PNG 回贴](0005-test-png-insert.patch)、[Pi RPC 图文对话](0006-pi-rpc-chat.patch)、[会话状态与模型／推理档位切换](0007-pi-status-models.patch)、[窄栏消息阅读](0008-pi-reading-ux.patch)、[会话生命周期](0009-pi-lifecycle-stop-exit.patch)、[订阅额度](0010-pi-subscription-usage.patch)、[集成复核修正](0011-pi-panel-review-fixes.patch)、[切模型后的缓存额度](0012-pi-usage-switch-cache.patch)、[真实生成图预览与回贴](0013-pi-generated-image-insert.patch)、[UI 精修、图片右键菜单、灯箱复制与原生拖入画布](0014-pi-panel-ui-polish-and-drag.patch)、[会话历史恢复、顶栏重命名／切换与右键菜单精简](0015-pi-session-history-and-menu.patch)、[项目工作区与斜杠指令](0016-pi-workspaces-and-slash-commands.patch)、[原生 Figwright 画布接入](0017-pi-native-figwright-canvas.patch)[Pigma 改名、固定简体中文与 4K 生成图原件](0018-pigma-zh-and-original-images.patch)[汉化全面补齐、4K 剪贴板秒贴与单卡去重](0019-pigma-zh-clipboard-and-dedup.patch)及 [`CF_HDROP` 文件剪贴板秒贴与账号设置／文件菜单汉化](0020-pigma-hdrop-clipboard-and-zh.patch)。这里只维护补丁、构建与验收流程，不提交上游源码或二进制。独立 Pi 伴随窗口不变。

## 构建

需要 Windows x64、WebView2 Runtime、MSVC 与 Windows SDK、Rust MSVC 工具链、Node.js 和 npm。以下命令从 **MyFigma 根目录**用 Git Bash 运行；只对基于该标签的干净、可编辑 scratch worktree 应用补丁，不对参考克隆、官方安装目录或已有自用构建执行。用 `git show` 读取已提交的补丁，以免 Windows 工作区的 CRLF 影响应用。已经应用全部补丁时，跳过干净检查和应用步骤。

```bash
scratch=E:/GitRay/ligma-pi-panel-scratch
workflow="$(pwd)/tools/ligma-pi-panel"
base=06b9bd77d460120a3330ac84c06fb37b270b9925
(
  set -eo pipefail
  test "$(git -C "$scratch" rev-parse HEAD)" = "$base"
  test -z "$(git -C "$scratch" status --porcelain)"
  for patch in 0001-pi-draft.patch 0002-agents-rail.patch 0003-agents-sidebar-geometry.patch 0004-agents-native-boundaries.patch 0005-test-png-insert.patch 0006-pi-rpc-chat.patch 0007-pi-status-models.patch 0008-pi-reading-ux.patch 0009-pi-lifecycle-stop-exit.patch 0010-pi-subscription-usage.patch 0011-pi-panel-review-fixes.patch 0012-pi-usage-switch-cache.patch 0013-pi-generated-image-insert.patch 0014-pi-panel-ui-polish-and-drag.patch 0015-pi-session-history-and-menu.patch 0016-pi-workspaces-and-slash-commands.patch 0017-pi-native-figwright-canvas.patch 0018-pigma-zh-and-original-images.patch 0019-pigma-zh-clipboard-and-dedup.patch 0020-pigma-hdrop-clipboard-and-zh.patch; do
    git show "HEAD:tools/ligma-pi-panel/$patch" | git -C "$scratch" apply --check --whitespace=error-all -
    git show "HEAD:tools/ligma-pi-panel/$patch" | git -C "$scratch" apply --whitespace=error-all -
  done
  cd "$scratch"
  npm ci --ignore-scripts
  npm run tauri -- build --no-bundle -- --locked
)
```

直接运行 `$scratch/src-tauri/target/release/pigma.exe`（`0018` 起主程序名由 `myfigma-ligma-pi` 改为 `pigma`）。不打包安装程序，不注册或借用系统 `figma://`，不启用 updater 或对外 Ligma MCP 后端，不提供修改外部 MCP 配置的命令。自 `0017` 起，内嵌 Pi 使用专用 Figwright 接入。Tauri 标识仍保持 `io.github.leiyihai.myfigma.ligma-pi`，设置、登录、工作区和会话历史目录不变；不导入官方客户端会话。依赖系统 `figma://` 回调的 Google 登录不可用；不为此改动系统关联。[默认构建](0001-pi-draft.patch)不打开调试端口。若候选版共用构建缓存，用 `npm run tauri -- build --no-bundle --config '{"mainBinaryName":"pigma-0018"}' -- --locked --offline` 单独命名（使用已有依赖），避免覆盖现有 exe；候选版正式身份不变，不要与当前人工作业会话同时启动。

## 边界与已知限制

- Pi 入口跟随编辑器竖栏。File 使用 `left-panel-body`；真实 Agents 使用对齐的对话与工具栏锚点，保留上方文件标题及原生调整宽度的边缘。多个测点验证区域和重叠，不猜宽度，也不代用户切到 File。左栏折叠、无法确认区域或超过几何限制时不打开，已打开的面板会隐藏。Windows 主窗口的普通 Design 页签受支持；分屏、独立窗口和其他文件类型未适配。
- 本地草稿与 Pi 对话由同窗口内单独的 **WebView2** 承载，使用自己的 `PiDraftWebView` profile，不注入远程页面、保持 `pi_panel_ipc_guard` 拒绝全部 Tauri IPC，仅通过主窗口本地 Pi sibling 的原生 WebView2 `WebMessageReceived` / `PostWebMessageAsJson`（严格校验精确 `http://tauri.localhost/pi-draft.html` 来源）与 Rust 通信，不发网络请求。Figma 侧只请求显示、移动、隐藏；Rust 校验来源页签和位置范围。面板隐藏不重载，退出 Ligma 时清理 Pi 子进程树且不保存草稿。默认构建允许最多 4 张参考 PNG，每张 16 MiB；粘贴只预览、不自动发送，显式点击「发送」（或 `Ctrl+Enter`）才向独立 Pi RPC 会话提交图文，发送被拒或失败时保留草稿和附件。

## 自动化与 Windows 验收

```bash
node "$workflow/test-draft.mjs" "$scratch/dist"
(
  cd "$scratch" &&
  npm run tauri -- build --no-bundle --config "$workflow/test-config.json" -- --locked
)
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe"
# 仅在允许覆盖当前 Windows 剪贴板时运行；留下 8×6 蓝色测试图
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --windows-clipboard
```

- **自动化通过**：Edge 无头测试验证 PNG 粘贴、预览、移除不改文字草稿。Windows 编辑器测试用独立身份运行 Ligma/WebView2，替换 Figma 文档和 Pi RPC；默认模拟粘贴输入，也可显式使用 Windows 剪贴板。加入真实 Agents 的 1px 外层装饰、原生工具栏与拖拽边缘后，旧版再次复现等待面板超时，`0004` 恢复显示并验证边缘未覆盖。折叠或重叠时不打开；切侧栏和 Design 仍保留草稿与附件。
- **自用构建通过**：未修改上游先通过 `npm ci --ignore-scripts`、`npm run tauri -- build --no-bundle`，只构建未运行。补丁正式版和测试版均通过带 `--locked` 的 release 构建，无 installer；上游被停用的功能保留部分未使用代码，Rust 有 `dead_code` 警告。环境为 Windows 11 23H2 x64、Node 24.15.0、npm 11.12.1、Cargo 1.100.1、WebView2 Runtime 159 已安装，已有 VS/MSVC 与 Windows SDK 10.0.26100.0。
- **真实 Windows 剪贴板通过（合成文档）**：由 PowerShell STA 把合成位图写入系统剪贴板，再用 CDP 向真实 WebView2 输入 `Ctrl+V`。面板解码显示 8×6 的 PNG 预览；切页签、切文件后仍可移除。没有读取旧剪贴板、用户文件或使用 Figma 的「复制为 PNG」。脚本只接受一次性测试产物名称，在该进程内临时启用 loopback CDP，结束后关闭测试页签并清理测试进程。不要用测试身份登录实际账户。
- **与官方版同启通过**：正式自用版和已运行的官方版同时存在，各有独立进程和主窗口；这不代表已登录编辑器的验收通过。
- **真实 Figma 验收通过（Windows、普通邮箱登录）**：在原生 Agents 点击 π 后，Pi 仅占左侧对话区，文件标题仍在；重切 Agents 可恢复原对话界面。在真实测试 Design 选中 2048×2048 图片，使用原生「复制为 PNG」并确认 Windows 剪贴板包含 PNG；在 Pi 粘贴显示预览和「移除」，不发送或改画布。切到另一个同名的空白 Design 并重新打开 Pi，文字草稿和预览仍在；移除只清附件，空白文件的图层列表仍为空，原文件的图片层保留。仅新建一个空白测试草稿供复验。Google 登录候选未纳入本次构建。

## #95：验收 PNG 回贴（默认关闭）

只有同时启用 Cargo 特性 `pi-insert-acceptance` 并使用专用应用标识（`io.github.leiyihai.myfigma.ligma-pi-insert-fixture` 或 `io.github.leiyihai.myfigma.ligma-pi-insert-acceptance`），才编入并启用回贴入口。默认构建无任何测试结果 UI、消息处理器或共享内存开销。内置 16×16 确定性测试 PNG；不调用 Pi、不接收任意图片或脚本。点击「打开测试结果」仅预览；点击「插入当前页面」展示文件、页面、页签、文件键与页面 ID；点击「确认插入」才发起一次写入，支持「取消」与「复制图片」备用路径。确认有效期 60 秒。

安全与同步门边界：
- 小型原生 WebView2 消息处理器仅绑定主窗口本地 Pi sibling 并校验精确 bundled asset URL，保留 #94 的 Tauri IPC 隔离；不增设本地监听、不依赖 MCP 或 Figwright，不新增依赖 crate，不添加 `WebResourceRequested` 过滤器。
- 原生使用 WebView2 `ICoreWebView2Environment12::CreateSharedBuffer` + `ICoreWebView2_17::PostSharedBufferToScript`（`COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY`）为目标编辑器页签建立 8 字节只读共享内存槽。提交确认时仅在来源页签与代次有效时写入随机非零 64 位令牌；任意离开／隐藏／导航／移窗／分屏／关闭／取消／超时／完成转换均通过 `write_volatile` + `fence(SeqCst)` 立即清零。
- 编辑器侧求值脚本核对来源、路径（`/design/<key>` 或 `/file/<key>`）、可见性、`!window.__ligmaClosePlugin`、`window.figma.fileKey === fileKey`、`editorType === 'figma'`、`mode === 'default'`、写方法、`currentPage`、`root.name`、有限 `viewport.center` 与 `documentEpoch`；并在调用 `createImage(bytes)` 之前和 `createImage(bytes)` 之后、`createRectangle()` 之前两次同步校验共享内存令牌。
- `createImage(bytes)` 不修改页面图层，若其抛出（如默认模式下的只读文件拒绝写入）返回「无法确认可写」，保留预览与「复制图片」；仅在 `createRectangle()` 开始后出错、回执不完整或超时返回「结果未知」（尝试清理新建节点但不自动重试，且超时返回前先清零共享内存阻止迟到写入）。成功仅在目标页新增一个 16×16、位于视口中心的 `Pi 测试图` 矩形图层，不改原有图层和选区。

### 自动化：隔离 Windows WebView2 + 合成编辑器端点

只使用既有缓存；离线链接若找不到 ONNX Runtime，把 `ORT_LIB_PATH` 指向已有 `onnxruntime.lib` 的目录，不下载。夹具使用独立标识，不用该身份登录，不写入系统剪贴板；两个夹具构建共享同一夹具标识，不并行运行。注意在普通用户权限（Medium Integrity）终端运行，因为提权进程中 WebView2 会忽略 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`。

```bash
(
  cd "$scratch" &&
  npm run tauri -- build --no-bundle --features pi-insert-acceptance --config "$workflow/test-insert-config.json" -- --locked --offline &&
  npm run tauri -- build --no-bundle --config "$workflow/test-insert-config.json" --config '{"mainBinaryName":"myfigma-ligma-pi-insert-disabled"}' -- --locked --offline &&
  npm run tauri -- build --no-bundle --config "$workflow/test-config.json" -- --locked --offline
)
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-insert-fixture.exe" --insert
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-insert-disabled.exe" --insert-disabled
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe"
node "$workflow/test-draft.mjs" "$scratch/dist"
```

- **Red**：在 `0001–0004` 基线夹具上运行 `--insert`，面板可见，但等待验收入口失败：`等待超时：验收构建的测试结果入口`。
- **Green**：在 `0001–0005` 的真实 Windows WebView2 + 合成编辑器 API 通过：
  - 仅预览、展示目标、伪点击、远程页面 `postMessage` 及取消均零写入。
  - 同文件切页（`Page One` → `Page Two`）与同名同页 ID 跨文件（File A → File B）确认均拒写；重新确认后仅在目标页新增 1 个 16×16 居中 `Pi 测试图`（输入 PNG 字节完全一致，原图层与选区不变，其他页／文件不变）。
  - 阻塞渲染器竞态（`#hold` 阻塞 Tab B → 点击确认 → 释放前切到 Tab A 再切回 Tab B）：共享内存令牌即时清零，释放后 `createImage` 与 `createRectangle` 调用数均为 0，状态提示「回贴目标已变化」。
  - 只读（`mode !== 'default'` 及 `default` 模式下 `createImage` 抛权限异常）、断连、缺少或不一致的 `fileKey` 均干净拒写（「无法确认可写」），保留预览和「复制图片」。
  - 超时（`#block` 超过 2 秒派发窗口）：返回「结果未知」前已清零共享内存，释放后无迟到 `createImage` / `createRectangle` 调用且无自动重试；`createRectangle` 后失败与回执不完整均报告「结果未知」且不自动重试。
- **默认关闭与回归**：不带特性的 `--insert-disabled` 与默认 `#94` 构建看不到 `.pi-insert` UI 且二进制不含测试 PNG 与 `myfigma-pi-insert-gate`；`test-draft.mjs` 与 `#94` 编辑器回归均通过。合入 #97 后，在普通用户权限下重跑 `--insert` 通过；夹具只断言对应卡片或输入区的预览，不会误选消息区的图片放大查看器。

### 真实 Windows 账号：#95 实机验收通过

用户使用 `myfigma-ligma-pi-insert-acceptance-0008.exe` 在两份可丢弃的真实 Design 中确认三项通过：同页只新增一个「Pi 测试图」且保留原选区；同文件切页和同名跨文件均拒绝旧确认；重新确认后只在目标页新增一层。只读、断连、未知结果和复制入口的可用性另由上面的自动化覆盖；没有把测试图计为真实生图。

复验时单独构建候选，不覆盖现有正式版 exe；仅使用独立验收身份（`io.github.leiyihai.myfigma.ligma-pi-insert-acceptance`）登录。不要在生产稿里测试。

1. 在可丢弃 Design A 选中一层，在 Pi 打开测试结果；仅预览不应新增图层。点击「插入当前页面」，核对文件和页面，确认；仅新增一个 16×16「Pi 测试图」，原图层、选区不变。
2. 再次打开确认，先切到 A 的另一页，再点「确认插入」；两页均不得新增。重新发起并确认后，只在新页新增一层。
3. 在 A 打开确认后切到同名 Design B，再打开 Pi 并点「确认插入」；两份文件均不得新增。重新发起并确认后，只在 B 当前页新增一层。检查失败时仍有预览和「复制图片」。

```bash
(
  cd "$scratch" &&
  npm run tauri -- build --no-bundle --features pi-insert-acceptance --config "$workflow/insert-acceptance-config.json" -- --locked --offline
)
# 候选：$scratch/src-tauri/target/release/myfigma-ligma-pi-insert-acceptance.exe
```

## #96：Pi RPC 图文对话与最小 `assistant-ui` 消息区

- **Pi RPC 运行时（`src-tauri/src/pi_rpc.rs` + `src-tauri/src/pi_chat.rs`）**：
  - 进程发现顺序：`MYFIGMA_PI_COMMAND` 覆盖 → `PATH` 中的 `pi.exe` / `pi.cmd` → `%USERPROFILE%\.pi\agent\bin\pi.cmd`；若 `.cmd` 同目录存在 `pi-launcher.js` 且 `PATH` 有 `node.exe`，直接无窗口（`CREATE_NO_WINDOW`）启动 `node.exe`；否则回退无窗口 `cmd.exe /d /s /c`。
  - 启动参数：`--mode rpc --approve --no-mcp --session-dir <app_local_data_dir>/pi-sessions`（测试可用 `MYFIGMA_PI_SESSION_DIR` 覆盖），工作区优先 `MYFIGMA_WORKSPACE`，否则向上查找 `AGENTS.md` + `tools` + `README.md`。不改 Pi CLI `settings.json`，不接管 CLI 默认 `sessions`。
  - 严格按 LF（`0x0A`）切分 JSONL 并剥离尾部 `\r`（保留字符串内 U+2028/U+2029），保留最近 12 行 stderr 诊断；对 `extension_ui_request` 的 `select|confirm|input|editor` 弹窗自动回发 `cancelled: true`，避免阻塞；退出 Ligma 时先关闭 stdin 等待 2 秒优雅退出，超时回退无窗口 `taskkill /PID <pid> /T /F`。
  - 发送被拒或失败时保留文字草稿与待发送 PNG 附件，给出可读提示；Pi 启动失败或异常退出不影响 Figma 画布、页签或属性栏。
- **隔离与消息组件（`dist/pi-panel/`）**：
  - 保留 `main.rs` 的 `pi_panel_ipc_guard`（拒绝全部 Tauri IPC）与严格 CSP（`default-src 'none'; script-src 'self'; style-src 'self'; img-src blob:; base-uri 'none'; form-action 'none'`）；仅在主窗口 `myfigma-pi-draft` sibling 校验精确 `ASSET_URL` 接收 `channel: "pi-chat"` 消息，与 `#95` `pi_insert` 互不冲突；远程编辑器页签无法调用 Pi RPC 或读取私有消息。
  - 从 MIT 开源 `assistant-ui/assistant-ui@4d93430197e23774607467338fd778818fc8e085` 摘取最小消息呈现组件（`ThreadViewport`、`UserMessage`、`AssistantMessage`、`ScrollToBottom`、折叠工具／思考分组及纯 DOM 安全 Markdown），零外部依赖，无 Next.js／Pi SDK／独立会话管理，不执行 HTML 或脚本；版权与完整 MIT 许可见 `dist/pi-panel/THIRD_PARTY_NOTICES.txt`。

### 自动化与真实 Pi 1.8.0 验证命令

```bash
# Rust 单元测试（LF JSONL + U+2028/U+2029、弹窗自动取消、带图发送、拒绝错误、崩溃 stderr、PNG 校验）
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline pi_
# 真实 Pi 1.8.0 RPC 冒烟（独立临时 session-dir，验证非空 image/png 到达真实 Pi 并返回流式回复，不改 CLI 配置／会话）
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline real_pi_receives_image_png_and_streams_reply -- --ignored --nocapture
# assistant-ui ES 模块消息区单测
node "$workflow/test-thread.mjs" "$scratch/dist"
# 以下 WebView2 CDP 与 Edge 无头测试须在普通用户权限（Medium Integrity）终端运行
node "$workflow/test-chat.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe"
node "$workflow/test-chat.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --real-pi
node "$workflow/test-draft.mjs" "$scratch/dist"
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe"
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-insert-fixture.exe" --insert
```

- **自动化通过（Fake Pi + 单元测试）**：`cargo test --locked --offline` 63 通过 / 0 失败（含 `pi_rpc` 5 项 + `pi_chat` 1 项）；`test-thread.mjs` 通过（安全 Markdown、代码块复制、表格横滚容器、工具折叠、上滚不抢位置、零 `innerHTML`）；`0001`–`0006` 对干净 Ligma `06b9bd77d460120a3330ac84c06fb37b270b9925` 通过 `git apply --check --whitespace=error-all`；`myfigma-ligma-pi.exe`、`myfigma-ligma-pi-test.exe`、`myfigma-ligma-pi-insert-fixture.exe` 均通过 `--locked --offline` release 构建。
- **真实 Pi 1.8.0 RPC 冒烟通过**：`real_pi_receives_image_png_and_streams_reply` 使用本机已配置模型在独立临时 `--session-dir` 发送 16×16 PNG，真实 Pi `get_messages` 含精确非空 `image/png` 块并返回流式回复（「已收到，图中是左蓝右橙的渐变图。」），退出后 `~/.pi/agent/settings.json` 与 `~/.pi/agent/sessions` 均未变化。
- **普通权限 Windows 自动化**：合入 `0011` 后，`test-chat.mjs`（Fake Pi 与 `--real-pi`）、`test-editor.mjs`（`--theme` 和 `--insert`）、`test-draft.mjs` 均通过。合成 Design 测试中，真实 Pi 从独立会话收到非空 `image/png` 并通过 WebView2 面板正确描述蓝橙参考图；CLI 默认会话和配置未改。
- **登录实机验收通过**：用户在真实 Design 的 Pi 面板发送参考 PNG 和计数问题；面板显示已发图片与问题，Pi 正确回复图片有 16 个图标、排列为 4 行 4 列。此项只验证图文对话，不验证生图或回贴。

## #97：窄栏消息阅读

在 308px 和 200px 的 Chromium/Edge 测试中验证长中文与宽表格／代码块不撑宽侧栏、代码复制、工具折叠与上滚不抢位置。`test-editor.mjs --theme` 只替换设计端点的主题颜色，验证真实 WebView2 中 Pi 随原生主题通知在深浅之间切换；#95 基线失败、#97 集成构建通过。合并后同时复跑了 #99 状态栏测试。

**真实 Windows Agents 侧栏复验通过**：用户确认长回复中的宽代码和表格不会撑宽侧栏，流式输出期间上滚不会被拉回底部，「回到最新」可返回底部。复制代码、工具折叠和无 HTML／脚本执行另由自动化覆盖。

```bash
node "$workflow/test-thread.mjs" "$scratch/dist"
node "$workflow/test-reading.mjs" "$scratch/dist"
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --theme
node "$workflow/test-status-models.mjs" "$scratch/dist"
```

## #98：会话生命周期

切页、切文件及返回 Agents 时保留 Pi 会话、运行中任务、草稿和待发送图片。停止当前任务后可继续发送；显式新建会话才清空对话，保留未发送草稿。关闭主窗口时，如有任务运行，会提示将停止任务；取消则继续，确认则关闭 Pi 子进程树。重启不读取旧草稿或 CLI 会话。

- `cargo test --locked --offline`：75 通过、4 跳过；覆盖取消退出、确认关闭子进程，以及停止和新建会话的 RPC 状态。
- `node "$workflow/test-lifecycle.mjs" "$scratch/dist"`：在 Pi 替身下验证切页不重发、停止与新建会话的可见状态；合入后普通权限的 Windows 图文及主题回归也通过。
- **真实 Windows Design 复验通过**：用户确认切换文件时任务继续。最初在只含 `0001–0008` 的回贴验收版中看不到「停止」及忙碌退出提示；改用含 `0009–0011` 的 `myfigma-ligma-pi-review.exe` 后，用户确认停止与忙碌退出复验无问题。Esc 只关闭状态栏弹层，不是停止快捷键。

## #99：会话状态、可搜索模型与推理档位切换

- **Rust RPC 状态与切换（`src-tauri/src/pi_rpc.rs` + `src-tauri/src/pi_chat.rs`）**：
  - 在面板就绪、`agent_settled` 与 `thinking_level_changed` 后查询真实 Pi RPC：`get_state`、`get_available_models`、`get_available_thinking_levels`、`get_session_stats`，并直接读取工作区 `.git/HEAD`（兼容普通仓库、worktree `.git` `gitdir:` 指针及 detached HEAD；无 `.git` 时返回 `None`，不伪造分支、不启动外部 git 子进程）。
  - **严格未知值语义**：RPC 缺失或 `null` 的字段保持 `None`，前端一律渲染为 `—`，绝不伪造 `0` 或 `0%`；仅当 RPC 显式返回有限数值时才显示具体数值（`contextWindow <= 0` 视为未知）。
  - **仅空闲切换与失败保护**：`set_model { provider, modelId }` 与 `set_thinking_level { level }` 仅在 `!busy && !sending && !switching` 时允许执行，忙碌或不支持档位干净拒绝；切换模型成功后重查 `get_state`、`get_available_thinking_levels`、`get_session_stats`，并在状态中写入 `modelChangedAtMs` 时间戳供 `#100` 清除过时额度；切换失败时保留原模型／推理档位、对话历史、草稿文字与待发送 PNG 附件并提示可读错误。绝不修改 `~/.pi/agent/settings.json`。
- **模块化底部状态栏（`dist/pi-panel/status-bar.js`）**：
  - 底部紧凑摘要常显模型按钮、推理档位按钮、上下文占用（`上下文 12% / 1M` 或 `上下文 —`）与「详情」开关，并预留 `#100` 的 `<span data-role="usage-summary">` 和 `<div data-role="usage-details">` 插槽。
  - 点击模型／推理按钮在侧栏内打开可搜索选择器（按模型 `id` / `name` / `provider` 过滤，展示当前模型支持的推理档位筹码），忙碌时自动锁定禁用。
  - 点击「详情」展示真实可知字段：工作区、Git 分支、会话（名称与短 ID）、模型与推理、Token（输入／输出／缓存读／缓存写／总计）、缓存命中率、估算费用与上下文窗口；所有未知字段显示 `—`。全量使用纯 DOM API（零 `innerHTML`）。

### 自动化与真实 Pi 1.8.0 对照验证命令

```bash
# 1. Fake Pi 切换、空闲守卫、失败保留、未知值语义与 .git/HEAD 单元测试
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline
# 2. 真实 Pi 1.8.0 只读 RPC 对照探测（不切换默认配置，校验 ~/.pi/agent/settings.json 字节未变）
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline real_pi_status_and_models_rpc_cross_check -- --ignored --nocapture
# 3. 前端状态栏、详情面板、可搜索选择器及 app.js 联动单元测试
node "$workflow/test-status-models.mjs" "$scratch/dist"
node "$workflow/test-thread.mjs" "$scratch/dist"
```

- **自动化通过（Fake Pi 切换 + 单元测试）**：`cargo test --locked --offline` 67 通过 / 0 失败（新增 `.git/HEAD` 多形态读取、未知字段绝不伪造零、`set_model`/`set_thinking_level` 后下一次 `prompt` 生效、忙碌／不支持档位拒绝、失败保留原选择及 `modelChangedAtMs` 钩子）；`test-status-models.mjs` 与 `test-thread.mjs` 全部通过；`0001`–`0007` 对干净 Ligma `06b9bd77d460120a3330ac84c06fb37b270b9925` 通过 `git apply --check --whitespace=error-all`，离线 release 构建通过。
- **真实 Pi 1.8.0 只读 RPC 对照通过**：`real_pi_status_and_models_rpc_cross_check` 在独立临时 `--session-dir` 实测返回本机真实模型（`opencode-go/deepseek-v4.1-flash`，上下文 `1M`）、推理档位 `high`、45 个已配置模型、支持档位 `["low", "high", "max"]`、会话 ID、统计与工作区 Git 分支 `agent/pi-panel-99-status-models`，退出后 `~/.pi/agent/settings.json` 字节完全不变。
- **真实账号实机切换通过**：用户在空闲状态切换已配置模型和推理档位，确认切换前的对话、草稿与参考图保留，发送后正常回复。忙碌时锁定、失败保留原选择与未改 CLI 配置另由自动化和 RPC 对照验证。额度显示问题单列 #100。

## #100：订阅额度和重置时间

复用本机 `pi-subscription-usage` 的结构化事件，底部显示短／周额度，详情显示所有可用窗口和重置时间。不解析终端、不读取扩展凭据、不重置额度。切模型先清旧值，拒绝过期事件；状态刷新也不能用旧快照覆盖新额度。扩展不可用或桥接初始化失败时显示「额度不可用」，不阻止聊天。

- `node "$workflow/test-usage.mjs" "$scratch/dist"` 和 Rust RPC 测试覆盖字段过滤、摘要及详情、切换与乱序、额度桥接不可写时仍能聊天。Windows `test-chat.mjs` 的 Pi 替身流程同时验证额度界面、模型切换与无额度聊天。
- 真实 Pi 1.8.0 只读对照使用独立临时会话，收到本机扩展的短、周、月额度窗口及重置时间；CLI 配置和默认会话未变。实际采样值不作为自动化预期值。
- **实机报告与修正**：之前切回 GPT 或 DeepSeek 时，扩展为新选中的模型重发有效缓存，但面板把较早的额度采样时间当成迟到事件。`0012` 以本次发布时间和模型身份判定是否接收，仍显示原始采样时间；不同模型的迟到结果继续拒绝。重复选择当前模型不清空额度。合成 Design + 真实 Pi 扩展的 Windows WebView2 回归通过；用户随后用 `myfigma-ligma-pi-usage-0012.exe` 在真实 Design 复验 GPT → DeepSeek → GPT，确认额度及重置时间显示正常。

## #101：真实生成图预览与回贴（自动化通过，待实机复验）

`0013-pi-generated-image-insert.patch` 将 `#95` 已验证的 SharedBuffer 同步门与稳定目标回贴核心转入默认 Windows 构建（`#95` 的 `.pi-insert` 测试图入口、硬编码 16×16 测试 PNG 与 `Pi 测试图` 标签仍严格限定在 `pi-insert-acceptance` 特性内，默认构建不包含任何测试图入口、测试标签或测试 PNG 字节），并接入本轮 Pi RPC 返回的结构化图片字节：

- **同步门代次绑定（`src-tauri/src/pi_insert.rs`）**：提议阶段捕获并校验 `gate_epoch` 存入 `Confirmation`，提交阶段直接用 `pending.gate_epoch` 调用 `arm_gate`；即使 `source` 与 `documentEpoch` 未变，提议与确认之间发生的 `invalidate()` 也会立即令 `arm_gate` 返回 `None` / `Stale`。
- **严格按回合归类与有界存储（`src-tauri/src/pi_chat.rs`）**：只使用本轮 Pi RPC 已返回的结构化 `{ type: "image", data, mimeType }` 块，绝不解析 Markdown 路径或抓取外链（`dist/pi-panel/markdown.js` 保持不变）。按回合记录 `turn_started_at`、用户参考 PNG 的 SHA-256、生产工具（`bash`/`write`/`edit`）执行前的普通 `read` 图片 SHA-256、`read` 调用路径、生产工具写提示及已升格去重集合：普通 `read`、执行生产工具（如 `bash("git status")`）后再读到的磁盘既有旧图（仅用 `std::fs::metadata` 校验修改时间 `modified + 2s < turn_started_at`，绝不读盘内容）、生产前旧图、用户参考图、`isError: true`、SVG 或损坏／超限图均不升格；仅升格助手内联图（`assistant`）、非 `read` 生图工具图（`tool`）及本轮新产出的代码渲染图（`code-render`）。统一校验尺寸（`1..=8192`）与大小（`<= 16 MiB`），PNG 保持原字节、JPEG/WebP/GIF 重编码为 PNG，按单调不复用 `imageId` 存入最多 32 张的有界存储；`process_exited` 仅作废待确认回贴并重置交互态、保留已生成图以便继续预览／复制／重新发起确认，仅在新建会话与关闭面板时清空存储。收到生成图绝不自动写画布。
- **项目自有图片卡片与受控回贴（`dist/pi-panel/image-card.js` + `app.js` + `thread.js`）**：`thread.js` 保持纯展示且零画布写入调用，仅提供结果槽位，并在 `clear()` 回收 `blob:` 前先关闭预览灯箱；`image-card.js` 纯 DOM 渲染（零 `innerHTML`、严格 `blob:` URL）可点击放大的缩略图（复用现有灯箱）、像素尺寸、「插入当前页面」、「复制图片」、单活跃内联目标确认框（「确认插入」／「取消」）与状态行，并强制 `event.isTrusted && !document.hidden`。同轮后续助手消息到达时自动把卡片移至末条回复正文下方；目标变更、不可写或结果未知时保留预览与「复制图片」且不自动重试；确认成功按服务端存储的真实宽高在目标页视口中心新增 `Pi 生成图` 矩形图层，保留原图层与选区。

### 自动化验证命令与结果

```bash
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --features pi-insert-acceptance --locked --offline pi_
node "$workflow/test-image-card.mjs" "$scratch/dist"
node "$workflow/test-thread.mjs" "$scratch/dist"
node "$workflow/test-reading.mjs" "$scratch/dist"
node "$workflow/test-lifecycle.mjs" "$scratch/dist"
node "$workflow/test-status-models.mjs" "$scratch/dist"
node "$workflow/test-usage.mjs" "$scratch/dist"
# 以下默认构建 Windows WebView2 端到端替身测试（无 pi-insert-acceptance 特性）须在普通用户权限（Medium Integrity）终端运行：
node "$workflow/test-editor.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --generated-insert
```

- **自动化通过**：Rust 全量单测 86 通过 / 0 失败（5 忽略；`--features pi-insert-acceptance pi_` 29 通过 / 0 失败，3 忽略），覆盖 `invalidate()` 提议-提交竞态拒绝、`bash("git status")` + 既有磁盘旧图拒绝、`write` + `bash` + 新建磁盘 PNG 升格、`process_exited` 作废门控但保留已生成图、普通 `read` 拒绝、参考图排除、专用工具图与助手内联图升格、JPEG 重编码、错误／SVG／损坏拒绝、32 张上限淘汰、服务端字节查表确认／取消／陈旧／不可用／未知结果不重试／复制图片及新建会话清理；`test-image-card.mjs`（含 `process_exited` 重置确认态/保留卡片复制与 `new_session` 关闭灯箱）与既有前端回归（`test-thread.mjs`、`test-reading.mjs`、`test-lifecycle.mjs`、`test-status-models.mjs`、`test-usage.mjs`）全部通过；`test-editor.mjs --generated-insert` 与 `fake-pi-rpc.mjs` 通过 `node --check` 校验（当前提权终端为 High Integrity，WebView2 忽略调试参数，需在普通用户权限终端执行 `--generated-insert` 端到端跑通）；`0001`–`0013` 在干净 `06b9bd77d460120a3330ac84c06fb37b270b9925` 通过 `git show HEAD:... | git apply --check --whitespace=error-all -`；默认候选构建 `myfigma-ligma-pi-101.exe`、`myfigma-ligma-pi-test.exe` 与 `--features pi-insert-acceptance` 回归构建 `myfigma-ligma-pi-101-acceptance.exe` 均通过 `--locked --offline` release 编译，且默认构建二进制已验证不含 `#95` 硬编码测试 PNG、`Pi 测试图` 与 `打开测试结果` 字符串。
- **待实机验收（尚未在真实 Design 中验证）**：需先在普通用户权限（Medium Integrity）终端运行 `test-editor.mjs <path>/myfigma-ligma-pi-test.exe --generated-insert`，随后退出旧自用版并启动 `myfigma-ligma-pi-101.exe`，在可丢弃的真实 Design 中用代码绘图（如 GPT-6.2 Sol 输出 SVG → PNG）复验「发送参考 PNG → 面板在回复下方直接显示结果卡片（点击可放大）→ 点击『插入当前页面』核对目标 → 确认后仅在目标页新增对应尺寸的『Pi 生成图』且原图层与选区不变 → 切页／同名跨文件拒写且保留『复制图片』→ 新建会话清卡片与灯箱」。未完成实机复验前不关闭 `#101`；独立伴随窗口 `#93` 不受影响。

## `0014`：UI 精修、图片右键菜单、灯箱 `Ctrl+C` 复制与原生拖入画布

`0014-pi-panel-ui-polish-and-drag.patch` 在不新增任何 Cargo 或 npm 依赖的前提下，围绕 Figma 原生 Agents 侧栏视觉与图片操作体验完成五项升级：

- **统一圆角输入卡片与单一纯图标发送／停止按钮（`dist/pi-draft.html` + `pi-draft.css` + `pi-draft.js` + `app.js`）**：输入区整合为 `.pi-composer-box`（`border-radius: 12px`、无边框 `<textarea>`、底部工具条左侧放置弱对比模型与推理触发器、右侧仅保留一个 `28×28` 圆形纯图标按钮）；空闲时显示向上箭头 SVG（`data-mode="send"`），发送／流式／停止中原地切换为方块停止 SVG（`data-mode="stop"`）；空闲态默认状态文案（`data-idle="true"`）在视觉上隐藏，仅在活动、反馈或报错时展示；顶栏保持轻盈克制。
- **推理档位去「推理」前缀与图标化状态栏（`dist/pi-panel/status-bar.js`）**：推理档位触发器仅展示档位本身（如 `high` / `medium` / `—`，悬停 `title` 与 `aria-label` 保留完整中文语义）；上下文占用改用 14×14 纯 DOM SVG 环形进度条 + 百分比，订阅额度改用时钟／日历／不可用 SVG 图标 + 剩余百分比（不伪造缺失窗口，点击可展开详情弹层），详情开关改为纯图标信息按钮（`aria-expanded`），全部条目在 `306px` Agents 侧栏单行排布不换行。
- **生成图卡片精简与图片右键菜单（`dist/pi-panel/image-card.js` + `app.js`）**：移除卡片正文中常驻的「插入当前页面」「复制图片」按钮行，卡片仅保留可点击／可拖拽缩略图、紧凑尺寸说明及按需展开的内联目标确认框；右键生成图卡片弹出受视口裁切保护的自定义 Ligma 风格菜单（`插入当前页面` / `复制图片` / `查看大图`，敏感操作仍强制 `event.isTrusted && !document.hidden`），右键用户已发参考图弹出 `复制图片` / `查看大图`，支持外部点击、`Esc`、滚动、失焦与新建会话自动收起。
- **灯箱 `Ctrl+C` 真剪贴板复制与原生 Windows Shell 拖入画布（`src-tauri/src/pi_drag.rs` + `pi_chat.rs` + `thread.js` + `image-card.js`）**：
  - 灯箱打开时展示静默提示（`Ctrl+C 复制图片 · Esc 关闭`），按 `Ctrl+C` 或触发 `copy`（无文本选区时）通过 Rust 写入真实 Windows 剪贴板（生成图按 `imageId` 查服务端存储，参考图通过 `copy_image_png` 校验 PNG 头与 `<= 16 MiB`），并在灯箱内展示反馈提示。
  - 新增 `src-tauri/src/pi_drag.rs`（纯 `shell32.dll` FFI + RAII `ComPtr` 释放）：将校验后的 PNG 落盘至 `<app_local_data_dir>/pi-drag/`（最多保留 16 个文件，退出时清理），在主 STA 线程经 `webview2::left_button_down()` 防卡死检查后调用 `SHCreateItemFromParsingName` → `IShellItem::BindToHandler(BHID_DataObject)` → `SHDoDragDrop(DROPEFFECT_COPY)` 发起原生文件拖拽；前端禁用图片原生 HTML5 拖拽（`draggable = false`），左键拖动 `>= 6px` 触发 `start_generated_image_drag` / `start_image_drag` 并抑制紧随 `click` 误开灯箱。

### 自动化与构建验证结果

- **Rust 单元测试**：默认配置与 `--features pi-insert-acceptance` 均通过 `cargo test --locked --offline`（90 通过 / 0 失败 / 5 忽略），含 `pi_drag` PNG 校验、安全文件名、16 文件上限淘汰、退出清理、真实 Windows 11 COM `IShellItem -> IDataObject` 冒烟，以及 `pi_chat` `copy_image_png` / `start_generated_image_drag`（服务端字节优先）/ `start_image_drag` 验证。
- **前端与真实无头 Edge 验证**：`test-draft.mjs`、`test-reading.mjs`（真实 Edge `308px` 与 `200px` 验证单行工具条／状态栏、单图标按钮、右键菜单视口钳制、灯箱 `Ctrl+C`、零横向溢出与零 CSP 违规）、`test-thread.mjs`、`test-image-card.mjs`、`test-lifecycle.mjs`、`test-status-models.mjs`、`test-usage.mjs` 全部通过。
- **真实 Windows WebView2 端到端验证**：基于 `myfigma-ligma-pi-test.exe` 全部通过 `test-chat.mjs`、`test-editor.mjs --theme` 与 `test-editor.mjs --generated-insert`（真实右键菜单触发 `#101` 内联目标确认与 SharedBuffer 同步门全流程）。
- **补丁与离线 Release 构建**：`0001`–`0014` 在干净 `06b9bd77d460120a3330ac84c06fb37b270b9925` 通过 `git show HEAD:... | git apply --check --whitespace=error-all -`；离线构建产出 `myfigma-ligma-pi-polish-0014.exe` 与 `myfigma-ligma-pi-test.exe`，扫描确认生产候选 `myfigma-ligma-pi-polish-0014.exe` 不含 `#95` 硬编码测试 PNG、`Pi 测试图` 或 `打开测试结果`。

## `0015`：会话历史恢复、顶栏重命名／切换与右键菜单精简

`0015-pi-session-history-and-menu.patch` 在不新增任何 Cargo 或 npm 依赖的前提下完成三项迭代：

- **右键菜单隐藏「插入当前页面」（底层回贴引擎完整保留）**：生成图卡片右键菜单仅展示 `复制图片` 与 `查看大图`（与参考图菜单一致）；`pi_insert.rs`、`pi_chat.rs`、`image-card.js` 的提议／内联确认／`SharedBuffer` 同步门与 `#95` 验收特性全部保留且可测。
- **隔离会话目录扫描、启动自动恢复与 Pi RPC 会话操作（`src-tauri/src/pi_rpc.rs` + `pi_chat.rs`）**：
  - 仅扫描面板隔离 `--session-dir` 顶层 `*.jsonl`（逐行有界读取防大图内存尖峰，绝不遍历子目录或读取 `~/.pi/agent/sessions`／独立伴随窗口历史）；按 `last-session.txt`（单段安全文件名，防路径穿越）优先、其次最新非空会话自动通过 `--session <path>` 启动恢复（设 `MYFIGMA_PI_NO_RESUME=1` 可显式关闭恢复）。
  - 新增 Pi RPC 封装 `set_session_name`、`switch_session`、`get_messages`，以及 `pi-chat` 通道命令 `list_sessions`、`rename_session`、`switch_session` 与 `session_hydrated` 事件；前端只接触安全文件名 `key`（不暴露本机路径），切换与重命名均受空闲态守卫保护，切换时清空旧生成图缓存并作废未完成回贴门控，回放消息时同步重建生成图卡片与 `GeneratedImageStore`（上限 32 张，延续参考图与产图前 `read` 排除规则）；启动回放受 `turn_id == 0 && !is_busy()` 守卫，绝不覆盖用户刚发出的新对话。
- **Figma 风格顶栏会话条（`dist/pi-panel/session-bar.js` + `pi-draft.html` + `pi-draft.css` + `app.js`）**：左侧展示当前会话名（无名时回退首条用户消息预览，空会话显示 `新会话`），点击标题或编辑图标内联重命名（`Enter` 保存、`Esc` 取消、忙碌态锁定）；右侧放置紧凑纯图标按钮「历史会话」（下拉弹层支持搜索过滤、消息数／时间展示与当前指示点）与「新建会话」，在 `308px` 与 `200px` 侧栏宽度下保持单行零溢出。

### 自动化与构建验证结果

- **Rust 单元测试与实机 Pi 1.8.0 会话冒烟**：默认配置（95 通过 / 0 失败 / 6 忽略）与 `--features pi-insert-acceptance` 全部通过 `cargo test --locked --offline`；实时 Pi 1.8.0 冒烟 `real_pi_session_rename_switch_and_resume_smoke`（临时隔离目录内验证 `set_session_name`、`switch_session` 与 `--session` 重启恢复，且 `~/.pi/agent/settings.json` 零改动）通过。
- **前端与无头 Edge 验证**：新增 `test-sessions.mjs`，与 `test-image-card.mjs`、`test-draft.mjs`、`test-thread.mjs`、`test-lifecycle.mjs`、`test-status-models.mjs`、`test-usage.mjs`、`test-reading.mjs`（真实 Edge `308px` 与 `200px` 顶栏单行零溢出及右键菜单验证）全部通过。
- **真实 Windows WebView2 端到端验证**：基于 `myfigma-ligma-pi-test.exe` 全部通过 `test-chat.mjs`（含顶栏内联重命名、新建会话、历史弹层切回与关闭重启 Ligma 自动恢复原会话）、`test-editor.mjs --theme` 与 `test-editor.mjs --generated-insert`（验证右键菜单隐藏「插入当前页面」且底层 `#101` SharedBuffer 同步门全流程完好）。
- **补丁与离线 Release 构建**：`0001`–`0015` 在干净 `06b9bd77d460120a3330ac84c06fb37b270b9925` 通过 `git show HEAD:... | git apply --check --whitespace=error-all -`；离线构建产出 `myfigma-ligma-pi-sessions-0015.exe`（扫描确认不含 `#95` 硬编码测试 PNG、`Pi 测试图` 或 `打开测试结果`）。

## `0016`：项目工作区与斜杠指令

- 顶栏显示当前项目工作区；空闲时可切换最近目录、用 Windows 对话框选择已有目录，或输入文件夹名后选上级目录，新建空项目。不初始化 Git、不复制模板。仅选择信任的目录：沿用 Pi 的 `--approve` 启动契约，Pi 会加载该目录的项目资源。
- `pi-sessions/workspaces.json` 记录上次使用的目录及最近列表；旧会话仍留在原目录，归属默认 `MyFigma`，其他目录各用独立子目录。目标目录无效、Pi 启动失败或记录保存失败时，不替换当前会话；成功切换才换用目标 Pi 进程并回放其最近历史。切换不清未发文字和 PNG；重启恢复工作区与历史，不恢复草稿和附件。
- 输入框开头键入 `/`：菜单合并当前进程的 `get_commands` 和 `/compact`、`/name`、`/new`（别名 `/clear`），标记「项目」「全局」「内置」。支持不输 `skill:` 的模糊搜索、滚动及 `↑`/`↓`/`Tab`/`Enter`/`Esc`。选中 `/new` 或 `/clear` 立即开启新会话；其余先回填，显式发送才执行。需要终端弹窗的扩展指令会自动取消并提示去终端使用。

```bash
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline --features pi-insert-acceptance
node "$workflow/test-chat.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --workspace-slash
```

**已验证**：`0001`–`0016` 在干净 `v0.48.0` 严格应用；默认与回贴验收配置的 Rust 测试各 96 项通过、6 项忽略，离线 Release 构建通过。Windows WebView2 + Fake Pi 验证工作区隔离、失效目录、忙碌锁定、保留草稿与附件、命令排序／模糊补全、内置指令路由及终端弹窗取消，另复跑图文、历史重启恢复、主题和回贴回归。真实 Pi 1.8.0 的只读 `get_commands` 在临时目录中确认项目与全局技能来源字段，不发送模型请求。

**待人工复验**：退出当前自用版后启动独立 `myfigma-ligma-pi-workspace-0016.exe`，在已登录的 Ligma 测试稿走一遍「选择已有目录 → 新建空项目 → 切回 MyFigma → 退出并重启」。确认原历史未变化、最近工作区恢复、项目技能随目录变化。自动化没有操作实际 Windows 文件夹对话框或登录态 Design。

## `0017`：内嵌 Pi 原生 Figwright 画布编辑

- 打开可编辑的 Design 文件后，内嵌 Pi 自带 `figwright_canvas`，无需安装或启动插件，也不需要运行独立 Figwright 服务。发消息时绑定当时所在页签／文件，通过 Ligma 原生执行端探测随构建捆绑的 Figwright `0.7.0`。Pi 仍以 `--no-mcp` 启动，专用工具通过进程的本机 RPC 与宿主通信；不使用 `3055`、不读取或改写任意用户／项目 MCP 配置，不覆盖独立的 Figwright `0.8.1`。
- 首版提供页面目录和结构读取，以及分区、框架、矩形、文字的创建与已有图层的基础属性修改。用「在 A 页搭建一个简单界面」或「在当前页创建一个矩形」授权一页。只读、同名歧义、多个目标或无法明确解析的请求不写；不自动切换你正在看的页面。每项写入复核绑定的文件、文档代次、页面及图层归属，结果不完整时停止并带回已确认项，不自动重试。没有通用脚本、跨文件写入或删除工具；图片回贴与 Agents 不变。

```bash
node "$workflow/test-chat.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --native-canvas
```

使用隔离的 Windows WebView2 ＋ 合成 Design ＋ Fake Pi 验证同文件非当前页写入、切文件和切页不改投、只读及同名拒绝、原目标失效、部分写入与禁止重试。另用真实 Pi 1.8.0 在临时目录验证 `--no-mcp` 下专用工具注册和请求／响应，未调用模型。默认与回贴验收配置的 Rust 测试各 96 项通过、6 项忽略；前端及图文、会话、工作区、主题和图片回贴回归通过；`0001`–`0017` 在干净 `v0.48.0` 严格应用并通过离线 Release 构建。

**登录态仍待复验**：退出旧自用版后启动 `myfigma-ligma-pi-native-canvas-0017.exe`，在可丢弃的测试文件打开左下角 π，不启动 Figwright 插件。先发「只读当前文件有哪些页面」，再发「在 A 页搭建一个简单界面」，检查写入只出现在 A 页。

## `0018`：Pigma 改名、固定简体中文与 4K 生成图原件

- **品牌统一与数据保留**：自用版面向用户显示的名称统一为 **Pigma**（主窗口与页签外壳、设置窗、主页、关于页版本号及主程序名 `pigma`），保留既有 Tauri 标识 `io.github.leiyihai.myfigma.ligma-pi`，不迁移或破坏现有登录、设置、项目工作区与历史会话，不修改官方 Ligma／Figma 安装。
- **固定简体中文界面（`dist/pigma-zh.js`）**：自研最小词表与受限 DOM 映射，不引入第三方汉化程序或语言切换开关。仅作用于本地 Pigma 外壳（标题栏、主页侧栏、设置页）及 `https://www.figma.com/(design|file)/` 中的顶栏、工具栏、菜单、导出／分享／属性栏与原生 Agents 常用入口；明确跳过 `[contenteditable]`、`[role="log"]`、图层树、文件名、节点名、聊天记录与 `svg`，只替换文本节点不覆盖控件 `textContent`，未覆盖项保持英文。
- **生成图原件引用与预览分离（`src-tauri/src/pi_artifact.rs` + `pi_canvas_extension.js` + `pi_chat.rs` + `pi_drag.rs` + `dist/pi-panel/`）**：
  - 为内嵌 Pi 新增 `publish_generated_image` 工具，仅接受本轮生成、位于当前项目工作区内、格式与扩展名一致（PNG／JPEG／WebP／GIF，`<= 16 MiB`、尺寸 `<= 8192` 且总像素 `<= 40M`）的本地文件；只在会话隔离目录的 `original-image-index/<token>.json` 保存缩小聊天预览（最长边 `1024×896`）与原件相对路径／SHA-256，不额外拷贝原件，同原件重复交付去重为一张卡片。
  - 聊天卡片占满消息区可用宽度（不裁切），明确区分 `原图 W × H · 聊天预览 …` 与 `仅有预览 · …`；点击或右键「查看大图」打开原图并支持「实际大小（100%）／适应窗口」滚动查看，灯箱 `Ctrl+C`、右键「复制图片」、原生拖拽与右键「保存原图／保存预览」在原件校验通过时均直接使用无损原件（非 PNG 原件复制到剪贴板自动转 PNG；原生拖拽持共享读句柄防竞态）。
  - 历史回放与工作区切换严格绑定生成时的工作区；原件被移动、删除或同路径替换（SHA-256 不匹配）时立即降级并标注「仅有预览」，保留聊天预览且不误用新文件。显式回贴规则保持不变。

```bash
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --features pi-insert-acceptance --locked --offline pi_
node "$workflow/test-chat.mjs" "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --pigma
```

- **自动化与构建已通过**：
  - Rust 单元测试：默认配置 97 通过 / 0 失败 / 6 忽略，`--features pi-insert-acceptance pi_` 40 通过 / 0 失败 / 4 忽略（覆盖 `pi_artifact` 4K 原件登记、跨工作区隔离、重启加载、`./` 相对路径、JPEG 转剪贴板 PNG、早于本轮文件拒绝与同路径替换拒绝，且 `pi_artifact.rs` 零编译警告）。
  - 前端与无头 Edge 测试：`test-draft.mjs`、`test-thread.mjs`、`test-reading.mjs`、`test-lifecycle.mjs`、`test-status-models.mjs`、`test-usage.mjs`、`test-image-card.mjs`、`test-sessions.mjs` 全部通过（8/8）。
  - Windows WebView2 端到端验证：基于新编 `myfigma-ligma-pi-test.exe` 通过 `test-chat.mjs --pigma`（Figma Design 常用控件与原生 Agents 固定中文、图层／聊天／未知控件保护；4K 原件卡片去重、100% 实际大小滚动查看、重启恢复、同路径替换降级），并全量通过 `test-chat.mjs`（默认／`--workspace-slash`／`--native-canvas`）与 `test-editor.mjs`（`--theme`／`--generated-insert`）。
  - 补丁与离线 Release 构建：`0001`–`0018` 在干净 `v0.48.0`（`06b9bd77d460120a3330ac84c06fb37b270b9925`）通过 `git apply --check --whitespace=error-all`；离线构建产出独立候选 `pigma-0018.exe`，二进制扫描确认不含 `#95` 测试 PNG、`Pi 测试图` 或 `打开测试结果`。
- **实机登录验收待完成（阶段 5 & 6）**：退出旧自用版后启动独立 `pigma-0018.exe`，确认原有登录、工作区和会话历史仍在；在真实 Design 检查中文界面（工具栏、菜单、图层／属性区、分享／导出、Agents 及设置页）与用户内容未变；再在项目目录用 3840 × 2160 原图复验单卡预览、100% 大图查看、复制／拖拽／保存原图分辨率、重启恢复、切工作区不改绑，以及移动／删除／同路径替换原图后降级为「仅有预览」。

## `0019`：实机反馈修正（全区汉化补齐、4K 剪贴板秒贴与单卡去重）

针对 `pigma-0018.exe` 真实 Design 实机反馈的三项体验问题，在不新增任何依赖的前提下迭代修正：

- **全区增量汉化补齐（`dist/pigma-zh.js` + `dist/home.html`）**：
  - 将 `pigma-zh.js` 升级为基于 `MutationObserver` 脏子树的增量 `TreeWalker(SHOW_TEXT)`，解决旧版仅扫描少数 `data-testid` 容器导致真实 Figma 右键菜单（画布／图层／页面）、右侧属性栏、左栏 `Pages`/`Layers` 与图片工具栏（`Crop`/`Copy adjustments`/`Select object`/`Remove background`/`Heal`）漏翻的问题；同时扩展 `home.html` 主页正文、账号菜单与相对时间文案（`今天`/`昨天`/`分钟前`/`打开于`/`编辑于`）的简体中文覆盖。
  - 严格保护 `[role="treeitem"]`、`[class*="object_row--"]`、`[class*="pages_panel--pageRow"]`、`[class*="filename_view--title"]`、`[role="log"]`、`[contenteditable]`、`pre`/`code`/`svg` 等用户内容，并特意避开 Ligma 内部钩子词（`Free`、`Pencil` 与图像调整滑块标签），不破坏 Ligma 原生功能。
- **4K `Ctrl+C` → `Ctrl+V` 秒贴优化（`src-tauri/src/pi_insert.rs`）**：
  - Windows `copy_png_bytes` 改为通过原生 Win32 `user32`/`kernel32` FFI 在单次剪贴板事务中同时写入已注册的 `"PNG"` 原始压缩字节与 `CF_DIBV5`（32 位 BGRA 位图）；Chromium/WebView2（Figma）粘贴时直接消费 `"PNG"` 字节，彻底免去主线程对 33 MB 4K 位图的软件 PNG 重编码卡顿，同时兼容传统 Win32 应用。
- **同轮交付原件自动抑制 `read` 兜底预览卡（`src-tauri/src/pi_chat.rs` + `dist/pi-panel/image-card.js` + `app.js`）**：
  - 当 Pi 在同一轮先 `write`/`bash` 生成图片并调用 `read` 自检、随后通过 `publish_generated_image` 交付原件时，实时通过 `remove_generated_image` 撤除同轮 `CodeRender`（`read`）兜底卡并抑制后续同轮 `read` 升格，历史回放（`build_hydrated_event`）同步按回合过滤，保证聊天区仅展示高清原图单卡；未调用 `publish_generated_image` 的回合仍保留 `#101` 兜底行为。
- **自动化验证与独立交付**：Rust 默认 98 通过 / 0 失败 / 6 忽略（含新增 `pi_insert_dibv5_builder_converts_png_to_bottom_up_bgra`）、`--features pi-insert-acceptance pi_` 41 通过 / 0 失败 / 4 忽略；8 项前端测试全通过；Windows WebView2 `test-chat.mjs --pigma`（覆盖属性栏／图片条／右键菜单／Agents／用户内容与 `Free` 徽标保护，以及 `bash + read + publish_generated_image ×2` 实时与重启后均只留 1 张 4K 原图卡）及全量回归（默认、`--workspace-slash`、`--native-canvas`、`--theme`、`--generated-insert`）全部通过；`0001`–`0019` 严格应用并产出独立 `pigma-0019.exe`（扫描不含 `#95` 测试产物）。待实机复验 `pigma-0019.exe`。

## `0020`：`CF_HDROP` 文件剪贴板秒贴与账号设置／文件菜单汉化

- **4K `Ctrl+C` → `Ctrl+V` 改走 `CF_HDROP` 文件剪贴板（`src-tauri/src/pi_insert.rs` + `pi_drag.rs` + `pi_chat.rs`）**：
  - 针对 Chromium `ClipboardWin::ReadPng` 遇到 `"PNG"`/`CF_DIBV5` 时仍强制解码 33 MB `SkBitmap` 并软件重编码 PNG 导致的 4K 粘贴卡顿，改为写入与 Windows 资源管理器 `Ctrl+C` 相同的 `CF_HDROP` + `Preferred DropEffect = DROPEFFECT_COPY`（不附带 `CF_DIBV5`/`PNG`），使 WebView2/Figma 直接以磁盘 `File` 流零重编码粘贴，速度与原生拖拽一致。
  - 已登记的项目原件直接引用核验后的工作区原文件路径（零额外拷贝、零解码）；内存 PNG（如参考图或非原件图）复用退出自动清理的 `pi-drag/` 有限缓存目录生成 `CF_HDROP`，仅在无法落盘时回退 `PNG + CF_DIBV5`。
- **补齐剩余汉化与品牌残留（`dist/home.html` + `dist/pigma-zh.js`）**：
  - 替换 `home.html` 账号设置弹窗内残留的 `Ligma` 文案为 `Pigma`，补全 `Account`／`Community`／`Notifications`／`Security` 四个页签的常用中文标签，以及编辑器左上角文件标题下拉菜单（`Show version history`、`Library`、`Export...`、`Copy current page to Figma Slides...`、`Add to sidebar`、`Create branch...`、`File color profile`、`Move file...`、`Move to trash` 等）。
- **自动化验证与独立交付**：Rust 默认 99 通过 / 0 失败 / 6 忽略（含新增 `pi_insert_hdrop_builder_strips_extended_prefix_and_double_terminates`）、`--features pi-insert-acceptance pi_` 42 通过 / 0 失败 / 4 忽略；WebView2 全量 E2E 回归（6/6）通过；`0001`–`0020` 严格应用并产出独立 `pigma-0020.exe`（扫描不含 `#95` 测试产物）。待实机复验 `pigma-0020.exe`。

## `0021`：Pigma 图片工具栏整合自用图片工具

`0021-pigma-image-tools.patch` 将自用插件的核心图片能力以单源构建方式整合进 Pigma 编辑器图片工具栏（规格见 [pigma-image-tools-spec.md](../../docs/pigma-image-tools-spec.md)，架构决策见 [ADR-0003](../../docs/adr/0003-integrate-image-tools-into-pigma-image-bar.md)），不新增任何 Cargo 或 npm 依赖：

- **两插件双端数据兼容与 `hollow` 直达（`tools/figma-tools/nine-slice-plugin` + `image-matting-plugin`）**：
  - `nine-slice-plugin`（含远端 Power-Slice 修复 `e1fe3ac`）新增 `myfigma_nine_slice:record` 共享插件数据读写回退：官方 Figma 仍优先读写私有 `pluginData`（且非空时不触碰 `sharedPluginData`，不触碰历史 `myfigma` 命名空间），Pigma 控制台 API 无 `pluginId` 时无缝回退至 `sharedPluginData` 完成创建、编辑、升级与回滚。
  - `image-matting-plugin` 新增 `myfigma_matting:role` 共享标记双写／回退（与 Pigma 原生工具栏互认结果列与图标块避让），并支持 `figma.command === "hollow"` 在 `ui-ready` 后单张图片直达 `720×720` 点选去镂空大图编辑器（非法选区报错且不放大窗口）。
- **单源构建脚本与内置插件加载器（`prepare-image-tools.mjs` + `src-tauri/build.rs` + `plugins.rs`）**：
  - 编译 Pigma 前运行 `node tools/ligma-pi-panel/prepare-image-tools.mjs <scratch>`，自动构建两插件并把 `packages/image-matting` 打包为 IIFE（`matting-core.js`），将 5 份产物暂存至 `<scratch>/src-tauri/gen/pigma-image-tools/`；`build.rs` 复制进 `OUT_DIR/pigma-image-tools/`（缺失时写入安全空桩，确保干净补丁验证可直接 `cargo test`）。
  - `plugins.rs` 新增 `run_builtin`（并在 `RUNNER_JS` 注入 `__pigmaNoPluginId: true`）：优先运行用户已导入且启用的同 `manifest.id` 本地开发插件，否则直接运行随二进制打包的内置版本。
- **Pigma 图片工具栏 5 项原生零弹窗 + 2 项同级插件入口（`src-tauri/src/pigma_image_tools.rs` + `pigma_image_tools.js` + `ai_actions.rs` + `tabs.rs`）**：
  - 适用于全部可编辑 Design 文件（不限 Free 项目），在原生图片工具栏追加紧凑「工具箱」按钮（兼容 Ligma Free 隐藏逻辑与图标模式，带 `data-no-translate`）；点击展开 7 项横向条：`白底抠图`、`特效抠图`、`图标拆分`、`反相`、`描边`、`镂空`、`九宫格`。多选纯图片且 Figma 隐藏原生图片栏时在底栏正上方自动弹出兜底条，并置灰 `镂空`（悬停提示单张限制）。
  - 原生 5 项直接复用 `window.PigmaImageMatting` 在页面内无弹窗非破坏性执行（右侧 `+40px` 独立图层、结果列/图标块避让、原图与选区不变、单活跃任务锁与切页保护）；`特效抠图`／`图标拆分`／`描边` 展开会话内记住参数的轻量行内条，非白底不透明合图在 `图标拆分` 中提示先点工具栏「移除背景」。

```bash
# 1. 准备单源构建产物到 scratch 目录
node tools/ligma-pi-panel/prepare-image-tools.mjs "$scratch"
# 2. Rust 单元测试（默认及 pi-insert-acceptance）
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --locked --offline pigma_image_tools
cargo test --manifest-path "$scratch/src-tauri/Cargo.toml" --features pi-insert-acceptance --locked --offline pi_
# 3. Windows WebView2 端到端验证
node tools/ligma-pi-panel/test-chat.mjs "$scratch/src-tauri/target/release/myfigma-ligma-pi-test.exe" --image-tools
```

- **自动化验证与独立交付**：
  - 插件单元测试：`nine-slice-plugin` Node 单元测试（81/81）+ Playwright（11/11）全部通过；`image-matting-plugin` Node 单元测试全部通过（含新增双端共享数据回退与 `figma.command === "hollow"` 直达用例）。
  - Rust 单元测试：`pigma_image_tools`（2/2，含干净补丁空桩编译验证）与 `--features pi-insert-acceptance pi_`（42/42，4 忽略）全部通过。
  - Windows WebView2 端到端验证：基于 `myfigma-ligma-pi-test.exe` 通过 `test-chat.mjs --image-tools`（覆盖非 Free Design 挂载、7 项展开条、原生 5 项非破坏性写回与结果列避让、非白底合图提示、多选兜底条与镂空置灰、`hollow` 直达 720×720 与 `Power-Slice` 宿主信号启动、非 Design 隐藏），以及 `--pigma`、默认图文/会话、`--native-canvas`、`test-editor.mjs --theme`、`test-editor.mjs --generated-insert` 回归；`0001`–`0021` 在干净 `v0.48.0` 严格应用并产出独立 `pigma-0021.exe`（34,021,888 字节，二进制扫描不含 `#95` 测试产物）。
- **待真实 Design 实机验收**：退出旧自用版后启动独立 `pigma-0021.exe`，在可丢弃的真实 Design 文件（含 Free 与非 Free 文件）中实测单选图片展开「工具箱」、执行原生 5 项与多选兜底条、点击「镂空」直达 720×720 编辑器及点击「九宫格」创建与再次编辑九宫格组件。
