# Windows 自用 Ligma Pi 面板：#94

基于官方 Ligma `v0.48.0`（`06b9bd77d460120a3330ac84c06fb37b270b9925`）。这里只维护一份[补丁](0001-pi-draft.patch)、构建与验收流程，不提交上游源码或二进制。独立 Pi 伴随窗口不变。

## 构建

需要 Windows x64、WebView2 Runtime、MSVC 与 Windows SDK、Rust MSVC 工具链、Node.js 和 npm。以下命令在 **Git Bash** 中运行；只对基于该标签的干净、可编辑 scratch worktree 应用补丁，不对参考克隆、官方安装目录或已有自用构建执行。已经应用补丁时，跳过 `git apply` 与干净检查。

```bash
scratch=E:/GitRay/ligma-pi-panel-94
workflow=E:/GitRay/MyFigma-pi-panel-94/tools/ligma-pi-panel
base=06b9bd77d460120a3330ac84c06fb37b270b9925
(
  cd "$scratch" &&
  test "$(git rev-parse HEAD)" = "$base" &&
  test -z "$(git status --porcelain)" &&
  git apply --check "$workflow/0001-pi-draft.patch" &&
  git apply "$workflow/0001-pi-draft.patch" &&
  npm ci --ignore-scripts &&
  npm run tauri -- build --no-bundle -- --locked
)
```

直接运行 `$scratch/src-tauri/target/release/myfigma-ligma-pi.exe`。不打包安装程序，不注册或借用系统 `figma://`，不启用 updater 或 Ligma MCP 后端，不提供修改外部 MCP 配置的命令。Tauri 标识为 `io.github.leiyihai.myfigma.ligma-pi`，设置和浏览数据分别使用 `%APPDATA%`、`%LOCALAPPDATA%` 下该标识对应的目录；不导入官方客户端会话。依赖系统 `figma://` 回调的 Google 登录不可用；不为此改动系统关联。[默认构建](0001-pi-draft.patch)不打开调试端口。

## 边界与已知限制

- Pi 入口使用上游已识别的编辑器竖栏与 `left-panel-body` 锚点。Windows 主窗口的普通 Design 页签受支持；分屏、独立窗口和其他文件类型未适配。左栏锚点不可识别时不放置面板。真实 Figma 的位置、主题和变体仍需要验收。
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

- **自动化通过**：Edge 无头测试验证合成 PNG 粘贴、解码预览、移除且不改文字草稿。Windows 测试在单独的测试身份中运行实际 Ligma/WebView2 客户端：用 CDP 替换 Figma 文档响应，点击 Pi、Agents、画布和属性区的合成控件，验证 Pi 的可见状态和宽度、往返两个 Design 页签时保留草稿与附件、附件移除。未替换生产的面板及原生桥接。红灯分别观察到 `ENOENT ... dist\pi-draft.html` 和 `未找到 button[aria-label="Pi"]`，随后转绿。
- **自用构建通过**：未修改上游先通过 `npm ci --ignore-scripts`、`npm run tauri -- build --no-bundle`，只构建未运行。补丁正式版和测试版均通过带 `--locked` 的 release 构建，无 installer；上游被停用的功能保留部分未使用代码，Rust 有 `dead_code` 警告。环境为 Windows 11 23H2 x64、Node 24.15.0、npm 11.12.1、Cargo 1.100.1、WebView2 Runtime 159 已安装，已有 VS/MSVC 与 Windows SDK 10.0.26100.0。
- **真实 Windows 剪贴板通过（合成文档）**：由 PowerShell STA 把合成位图写入系统剪贴板，再用 CDP 向真实 WebView2 输入 `Ctrl+V`。面板解码显示 8×6 的 PNG 预览；切页签、切文件后仍可移除。没有读取旧剪贴板、用户文件或使用 Figma 的「复制为 PNG」。脚本只接受一次性测试产物名称，在该进程内临时启用 loopback CDP，结束后关闭测试页签并清理测试进程。不要用测试身份登录实际账户。
- **真实 Figma 验收未做**：没有可用于本次验收的已登录隔离会话及获准使用的测试设计文件；合成端点不能证明真实布局、Figma 原生复制链路或与官方版同启。#94 保持开启。下一步：在正式自用版中使用一次性测试账户/设计文件，在两个合成设计文件间检查 Pi/Agents、侧栏位置、缩放、画布和属性；从 Figma「复制为 PNG」，粘贴到 Pi 草稿，切页及跨文件切换后核验草稿与附件，再移除并确认没有发送或写画布；同时确认官方安装仍可正常开启。
