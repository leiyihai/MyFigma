# Windows 自用 Ligma Pi 面板：#94

基于官方 Ligma `v0.48.0`（`06b9bd77d460120a3330ac84c06fb37b270b9925`）。依次应用 [Pi 草稿补丁](0001-pi-draft.patch)、[Agents 竖栏入口](0002-agents-rail.patch)、[Agents 左栏定位](0003-agents-sidebar-geometry.patch)和 [真实 Agents 边界](0004-agents-native-boundaries.patch)。这里只维护补丁、构建与验收流程，不提交上游源码或二进制。独立 Pi 伴随窗口不变。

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
  for patch in 0001-pi-draft.patch 0002-agents-rail.patch 0003-agents-sidebar-geometry.patch 0004-agents-native-boundaries.patch; do
    git show "HEAD:tools/ligma-pi-panel/$patch" | git -C "$scratch" apply --check --whitespace=error-all -
    git show "HEAD:tools/ligma-pi-panel/$patch" | git -C "$scratch" apply --whitespace=error-all -
  done
  cd "$scratch"
  npm ci --ignore-scripts
  npm run tauri -- build --no-bundle -- --locked
)
```

直接运行 `$scratch/src-tauri/target/release/myfigma-ligma-pi.exe`。不打包安装程序，不注册或借用系统 `figma://`，不启用 updater 或 Ligma MCP 后端，不提供修改外部 MCP 配置的命令。Tauri 标识为 `io.github.leiyihai.myfigma.ligma-pi`，设置和浏览数据分别使用 `%APPDATA%`、`%LOCALAPPDATA%` 下该标识对应的目录；不导入官方客户端会话。依赖系统 `figma://` 回调的 Google 登录不可用；不为此改动系统关联。[默认构建](0001-pi-draft.patch)不打开调试端口。若候选版共用构建缓存，用 `npm run tauri -- build --no-bundle --config '{"mainBinaryName":"myfigma-ligma-pi-sidebar"}' -- --locked --offline` 单独命名（使用已有依赖），避免覆盖现有 exe；候选版正式身份不变，不要与当前人工作业会话同时启动。

## 边界与已知限制

- Pi 入口跟随编辑器竖栏。File 使用 `left-panel-body`；真实 Agents 使用对齐的对话与工具栏锚点，保留上方文件标题及原生调整宽度的边缘。多个测点验证区域和重叠，不猜宽度，也不代用户切到 File。左栏折叠、无法确认区域或超过几何限制时不打开，已打开的面板会隐藏。Windows 主窗口的普通 Design 页签受支持；分屏、独立窗口和其他文件类型未适配。
- 本地草稿由同窗口内单独的 **WebView2** 承载，使用自己的 `PiDraftWebView` profile，不注入远程页面、没有 Tauri 应用命令权限，不发网络请求。Figma 侧只请求显示、移动、隐藏；Rust 校验来源页签和位置范围。面板隐藏不重载，退出不保存草稿。允许最多 4 张 PNG，每张 16 MiB；只粘贴和移除，没有发送、读取选区、图层写入、Pi RPC 或 assistant-ui。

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

- **自动化通过**：Edge 无头测试验证 PNG 粘贴、预览、移除不改文字草稿。Windows 测试用独立身份运行 Ligma/WebView2，只替换 Figma 文档和粘贴输入。加入真实 Agents 的 1px 外层装饰、原生工具栏与拖拽边缘后，旧版再次复现等待面板超时，`0004` 恢复显示并验证边缘未覆盖。折叠或重叠时不打开；切侧栏和 Design 仍保留草稿与附件。
- **自用构建通过**：未修改上游先通过 `npm ci --ignore-scripts`、`npm run tauri -- build --no-bundle`，只构建未运行。补丁正式版和测试版均通过带 `--locked` 的 release 构建，无 installer；上游被停用的功能保留部分未使用代码，Rust 有 `dead_code` 警告。环境为 Windows 11 23H2 x64、Node 24.15.0、npm 11.12.1、Cargo 1.100.1、WebView2 Runtime 159 已安装，已有 VS/MSVC 与 Windows SDK 10.0.26100.0。
- **真实 Windows 剪贴板通过（合成文档）**：由 PowerShell STA 把合成位图写入系统剪贴板，再用 CDP 向真实 WebView2 输入 `Ctrl+V`。面板解码显示 8×6 的 PNG 预览；切页签、切文件后仍可移除。没有读取旧剪贴板、用户文件或使用 Figma 的「复制为 PNG」。脚本只接受一次性测试产物名称，在该进程内临时启用 loopback CDP，结束后关闭测试页签并清理测试进程。不要用测试身份登录实际账户。
- **与官方版同启通过**：正式自用版和已运行的官方版同时存在，各有独立进程和主窗口；这不代表已登录编辑器的验收通过。
- **真实 Figma 验收通过（Windows、普通邮箱登录）**：在原生 Agents 点击 π 后，Pi 仅占左侧对话区，文件标题仍在；重切 Agents 可恢复原对话界面。在真实测试 Design 选中 2048×2048 图片，使用原生「复制为 PNG」并确认 Windows 剪贴板包含 PNG；在 Pi 粘贴显示预览和「移除」，不发送或改画布。切到另一个同名的空白 Design 并重新打开 Pi，文字草稿和预览仍在；移除只清附件，空白文件的图层列表仍为空，原文件的图片层保留。仅新建一个空白测试草稿供复验。Google 登录候选未纳入本次构建。
