# Figma+汉化+EX 客户端部署与更新机制调查报告

只读调查，未修改安装目录任何文件。调查产物（脚本/提取件）均在本目录。
调查时间：2026-12-02。目标客户端：C:\Program Files\Figma+汉化+EX（Figma 126.10.7 + FigmaEX）。

## 1. app.asar 结构

- 文件：`C:\Program Files\Figma+汉化+EX\resources\app.asar`（9,537,089 B）。标准 @electron/asar 格式（header pickle：@0 载荷长 4、@4 headerPickle 总长 27804、@8 字符串长 27800、@12 JSON 27794B、文件区起点 27812）。
- 根目录 25 项：`.codesign`（伪条目 size=-1000, offset="0", 空串 SHA256 —— 水印/防呆，运行时无人引用）、assets/、bindings.node（unpacked）、bindings_worker.js、build.json、desktop_rust.node（unpacked）、desktop_shell.css、desktop_shell.js、detached_window_binding_renderer.js、element_resolver_bundle.js、i18n/、lazy/external（空）、loading_screen/、loading_screen.html、main.js（1,588,051 B）、make_local/、node_modules/（chokidar 及依赖 15 个目录）、overlay_window_binding_renderer.js、package-lock.json、package.json（452 B）、popout_binding_renderer.js、shell.html、shell_app_binding_renderer.js、tray/、web_app_binding_renderer.js。
- package.json 完整内容（无 integrity / build / publish 字段）：name=figma-desktop, version=126.10.7, author=Figma Inc, main=main.js, dependencies={chokidar ^3.6.0}。
- main.js：单行 esbuild 打包 + 尾部许可注释（可执行代码止于 char 1584595）；CommonJS 主进程入口。开头（char 72 处为 `fg01`）：
  `"use strict";var zZ=Object.create;var ah=Object.defineProperty;require("fg01");var YZ=Object.getOwnPropertyDescriptor;...`
  `require("fg01")` 是第 4 条语句，在 app ready 之前执行。
- app.asar.unpacked/：bindings.node（215,040）、desktop_rust.node（2,508,288）、assets/*.png。

## 2. 主进程外部加载面

main.js / desktop_shell.js / web_app_binding_renderer.js 中：NODE_PATH、Module._resolveFilename、createRequire、originalRequire、eval(、new Function、绝对路径 require、`require(...+...)` 拼接 —— **全部 0 命中**。

- 唯一不在 asar 内部 node_modules 的裸 require 是 **`fg01`**，解析到 `resources\node_modules\fg01`（已证实 Electron 的 asar 解析器会回退到 resources/node_modules，fg01 全部文件在 asar 之外、磁盘上）。
- fg01/index.js：app 事件钩子（browser-window-created→injectWindow、web-contents-created→injectWebContent、ready），全局 `_figmaEX_*`，`global.fgmm/fgml`，`process.env.f7`。
- fg01/lib/injectJsToWebContents.js：模块加载时一次性读 `js/figmaEX.js`（2,326,817 字符），每次 webContents `dom-ready` 时 `executeJavaScript(figmaEX_code)` 整包注入渲染层（第 9-15、22-40 行）。
- fg01/lib/useStore.js（第 8-38 行）：配置读写 `%APPDATA%\Figma\fimgaEX.config.json`（当前内容 {"enableFigmaCN":true,"enableFigmaEX":false}）——仅 JSON，无代码执行。
- main.js 官方自带的外码入口（非 EX 特性）：
  - `user_settings`（@593725）：读 `%USERPROFILE%\figma_desktop_settings.json` / 同名点文件；FIGMA_APP_SHA 环境变量。
  - `LocalFileExtensionRegistry`（@377700-390500，IPC 注册入口 @1357184/@1361581）：渲染层指定目录里的 manifest.json，chokidar 监听、`build` 字段经 child_process.exec(cwd=扩展目录) 执行、main/ui 源文件经 `desktop-file://` 协议 + 一次性 token（@881815-882312）提供给渲染层。这是唯一「从用户指定目录读代码」的现成面，但需渲染层 IPC 驱动（Dev/Make 本地扩展功能）。
  - FigmaAgent（@1385650-1386400）：`%LOCALAPPDATA%\FigmaAgent\figma_agent.exe`（自更新副本）或内嵌 `resources\FigmaAgent\figma_agent.exe`；Program Files 安装（Oi=true）时启动内嵌版。可执行文件，非 JS。
- userData = `%APPDATA%\Figma\DesktopProfile\v43`（oR=Electron 主版本=43；启动时先临时 setPath 到 `%APPDATA%\Figma\Desktop` 抢单实例锁，再切到 DesktopProfile\v43，main.js @1577478、@514936-515241）。
- 自定义协议：file://（白名单 qY=shell.html/desktop_shell.css/js/loading_screen.html，@1561629）、desktop-file://、原生预览流方案（@1497903）——均不可由用户扩展。

**结论：不存在不改 app.asar 就能从用户目录加载主进程代码的官方钩子；但 fg01 整体位于 asar 之外（resources\node_modules\fg01），改 fg01 的 JS 文件即可注入主进程，无需碰 app.asar。**

## 3. EX 自身更新机制 —— 纯渲染层

- 主进程 fg01 无任何自更新代码；每次启动注入的是磁盘上固定的 figmaEX.js。
- figmaEX.js 模块 83892 `webBoot(appId, builtin, startFn)`（@2233441）：读 IndexedDB `IDBStorage_moonvy_figmaEX`/store `moonvy_figmaEX`/key `local_app`；若 `local_app.start` 存在且本地版本 > 内置版本，则 `<script>` innerHTML=start 注入执行；否则执行内置 startFigmaEx。内置版本 **1.5.100**（@947304）。
- figmaEX.js 模块 88103 `checkAndDownloadLatestVersion`（@2230099）：先 `https://registry.npmjs.org/@moonvy/figma-ex-js/latest?<ts>`，失败换 `registry.npmmirror.com`，再失败换 `https://moonvy.com/versions/figmaEX/latest.json?<ts>`；下载 tgz 取 `package/dist/boot.js` JSON{version,start}，base64 解码后写 IndexedDB `local_app`（@2232850-2233441，"effective at next boot"）。
- bootBar（模块 71429，@761880）：手动 doCheckNewVersion + checkNewVersionLazy（6 小时节流 216e5 ms，@765929）。
- app.js（1,885,063 字符，内置 1.4.0，自含 webBoot）不被桌面主进程注入（fg01 lib 只引用 js/figmaEX.js）。

**结论：EX 更新完全发生在渲染层（www.figma.com 源的 IndexedDB 缓存 bundle），主进程 fg01 只随整包客户端重装变化。**

## 4. fg01 第三方/外部扩展支持

fg01 全部文件 + figmaEX.js/app.js 检索 第三方/扩展市场/extension/external/addon/userData/getPath/import(url)/executeJavaScript：只有 Figma 官方界面翻译串与官方社区插件调用（figma API installPlugin/uninstallPlugins/runPluginWithCommand，figmaEX.js @493811-501399；皮肤为纯 CSS）。**不存在任何 EX 自己的第三方代码加载入口。**

## 5. 安装/升级方式

- 安装目录：`C:\Program Files\Figma+汉化+EX`（Figma.exe 239MB v126.10.7、Figma_ExecutionStub.exe、squirrel.exe 2,271,312B、locales\*.pak、resources\）。三个 exe 均带 Figma, Inc. Authenticode 有效签名。**无** app-update.yml、SquirrelSetup.exe、RELEASES、Packages、update 目录。
- 注册表无 Figma 卸载项（仅有 Figma Agent 126.11.9 / %LOCALAPPDATA%\FigmaAgent）→ 非标准注册安装，实为「官方 Squirrel app 目录整体拷贝到 Program Files + 塞入 fg01 + 改 asar」。
- main.js 内保留官方 Squirrel 更新器（@1374197-1382894）：feed = `FIGMA_APP_UPDATER_BASE_URL || updaterBaseURL`（字面量 `https://desktop.figmaxcom/win`，@477135-478500，域名不可解析；JS 与两个 .node 中均无还原逻辑），RELEASE.json / Figma-<ver>.exe + .verify，每 3h 一查；另有 `FIGMA_APP_VERSION`、`FIGMA_TEST_UPDATER` 环境变量覆盖点。
- 更新器被双重禁用：`_Xe()` 要求「可写 app 目录」`i3()`（win32 上对 Program Files 目录做 R|W access，普通用户不可写，@512075）→ 实际永不激活；feed 域名本身也解析不了。
- fork 升级 = 手动整包重装：EX 菜单「去检查最新版本」→ `https://moonvy.com/subpage/figmaEX/donwload-windows.html`（fg01/lib/moreFeat.js 第 60-68 行）。
- 残留物（与 fork 无关）：`%LOCALAPPDATA%\Figma`（官方 Figma 旧 Squirrel 根：Update.exe、.dead、app-126.10.13 只剩 squirrel.exe）与 SquirrelTemp 日志（记录 Discord/GitHubDesktop/kando/官方 Figma 126.10.11 的安装，2026-10-21）。

## 6. asar 重打包可行性

- 标准 @electron/asar 格式；header 中每个文件带 `integrity`（SHA256, blockSize 4194304）——纯元数据，Electron 运行时**不**校验。
- 包级 package.json 无 integrity/build/publish；main.js 内无任何 codesign 校验逻辑（"codesign" 0 命中）；`.codesign` 伪条目（size=-1000）是水印/防呆，非强制。
- Figma.exe 中 Electron 保险丝：`EnableEmbeddedAsarIntegrityValidation` 的 wire 名称不存在（仅类方法符号存在）→ 默认关闭；`OnlyLoadAppFromAsar` 同理。**实证：本 fork 的 asar 本来就是改过的（fg01 require + figmaxcom + build.json），可正常运行。**
- 重打包可行：可用 @electron/asar 全量重打（偏移与 integrity 自动重算）或字节级手术（改 main.js 后修正后续文件 offset 与受影响文件 integrity blocks）。注意保留 unpacked .node 指针；**不要动 exe**（签名会失效）。

## 推荐注入点

- **首选（零 asar 手术）**：`resources\node_modules\fg01\index.js`（磁盘文件）末尾追加 `require("./lib/plugin-dock.js")`（或新包 `resources\node_modules\figma-plugin-dock` + `require("figma-plugin-dock")`）。main.js 里 `require("fg01")` 已存在且稳定；该处代码在 ready 前执行、握有完整 electron/app 能力（可建 BrowserWindow 停靠窗、加菜单、挂 app/web-contents 事件）。
- **次选（asar 补丁）**：main.js char 63 处 `require("fg01");` → `require("fg01"),require("figma-plugin-dock");`，载荷放 resources\node_modules\figma-plugin-dock（依赖 Electron 解析器回退到 resources/node_modules）。需重打包 asar，但对 moonvy 未来改动 fg01/index.js 更稳。
- **渲染层替代**：仿 fg01/lib/injectJsToWebContents.js 的 dom-ready executeJavaScript 通道注入停靠栏 UI（EX 的 bootBar 即此通道）。

## 整包更新后需重打钩子的触发条件

1. 用户从 moonvy.com 下载新整包重装（EX 菜单检查更新）→ resources\ 全部被替换 → 重验/重打 fg01 注入与（若用）asar 补丁。
2. 新 asar 的 main.js 头部不再有 `require("fg01")`（打包方式变化）→ 需 asar 补丁方案。
3. EX 渲染层 IndexedDB 自更新：**不需要**重打钩子（不动磁盘）；但若停靠栏 UI 依赖 figma DOM，需适配。
4. Electron 主版本升级（DesktopProfile v43→vNN）只影响 userData 路径，不影响钩子。
5. 注意：Program Files 下写文件需管理员权限；exe 勿改（Authenticode/SmartScreen）。

## 关键本地依据

- asar：`C:\Program Files\Figma+汉化+EX\resources\app.asar`；header JSON/提取件/搜索输出在本目录（app_asar_header.json、main.js、desktop_shell.js、web_app_binding_renderer.js、search_main_output.txt 等）。
- fg01：`C:\Program Files\Figma+汉化+EX\resources\node_modules\fg01\{index.js,lib\*.js,js\figmaEX.js,js\app.js,verison.js}`。
- 用户侧：`C:\Users\Administrator\AppData\Roaming\Figma\fimgaEX.config.json`、`DesktopProfile\v43`、`C:\Users\Administrator\AppData\Local\Figma\{Update.exe,.dead,app-126.10.13}`、`SquirrelTemp\Squirrel-Install.log`。
