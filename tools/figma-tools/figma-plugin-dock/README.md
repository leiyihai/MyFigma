# 插件启动栏（figma-plugin-dock）

常驻 Figma 设计编辑器画布顶部的独立横向插件启动栏：手动固定普通 Figma 插件，点图标即可运行。不依赖 EX 代码；安装器只给 Figma 主进程打一处等长加载钩子，启动栏代码全部放在用户目录。

## 状态

v0.1 首版及后续顶部横排、启动路径修复的验证范围见 [VALIDATION.md](VALIDATION.md)。

## 使用

本机已安装，可直接从第 4 步使用；重装或换新环境时从第 1 步开始。

1. 双击 `构建.bat`（或执行 `npm run build`，无第三方依赖）。
2. 保存工作并**完全退出 Figma**，双击 `installer\安装.bat`。安装器会：
   - 备份当前 `app.asar` 到 `%LOCALAPPDATA%\figma-plugin-dock\backups`；
   - 安装启动栏程序到 `%LOCALAPPDATA%\figma-plugin-dock`；
   - 在 `resources\node_modules\figma-plugin-dock` 放一个极小钩子包；
   - 在 `app.asar` 的 `main.js` 中写入加载钩子。需要时自动请求管理员权限。
3. 重新启动 Figma 并打开设计文件，启动栏在画布顶部居中悬浮。
4. 点击栏右侧的 `+` 读取 Figma「插件 → 已保存的插件」、插件菜单中带图标的最近条目，以及「开发」子菜单中本地导入的插件（如 Power-Slice、Figwright），搜索并固定；点击图标运行；右键取消固定、左移、右移；失效条目可右键重新安装。
5. 点击栏右侧的上箭头收起启动栏并恢复 ExBar；顶部短条可重新展开。固定面板底部的开关控制是否与 ExBar 互斥。
6. 卸载：退出 Figma，双击 `installer\卸载.bat`。钩子和程序文件会移除，`store.json` 清单与备份保留；重新安装后原样恢复。

客户端整包更新后，重新运行一次安装器即可恢复；不做常驻自动检测，也不自动更新。

## 数据与边界

- 固定清单：`%LOCALAPPDATA%\figma-plugin-dock\store.json`；切换 Figma 账号仍显示同一份，不随账号同步。同一客户端的多个 Figma 窗口通过主进程广播同步清单。
- 只在设计编辑器（`/design/`、`/file/`）显示；首页、FigJam、原型预览不显示。
- 插件身份优先取 Figma 插件 ID：从最近运行的插件元数据和 `figma.pluginId` 回填；两者都取不到时退回名称标识，此时插件改名会使入口失效，需要重新固定。
- 已固定入口和 `+` 面板搜索结果共用图标规则：Figma 提供的图标 → 可用的本地图标 → 插件名首字。图片不可用时尝试下一项，搜索结果仍显示完整插件名。
- 插件目录通过短暂打开 Figma 原生「插件」菜单读取「已保存的插件」、带图标的最近条目，以及「开发」子菜单中的本地导入插件；只保留插件行，开发菜单里的工具项会过滤。
- 启动通过点击 Figma 原生菜单项完成；切到同级子菜单使目标项失效时，会重开它所在的菜单再定位。工具栏「操作 → 最近」与主菜单近期条目来源不同。主菜单找不到入口时，社区插件可通过工具栏「操作」的近期列表或原生搜索启动。只接受 Figma 插件 ID 一致的运行入口；有记住的命令时还要匹配该命令，不按同名替换，也不会为了启动自动安装插件。目录刷新没找到的条目仍可点按尝试运行。多命令插件会自动执行记住的那条命令（首次为第一个非「设置」命令），点击即可一步运行；右键「选择命令…」可手动挑命令，此时只列出列表、不记忆。固定的是插件本身。
- 启动失败、菜单超时、失效插件都会给出中文提示；不会自动移除失效条目。
- 界面固定简体中文；首版没有拖拽排序、常驻搜索框和快捷键。

## 给本地插件添加图标

1. 找到通过 Figma「开发」菜单实际导入的那份 `manifest.json`。
2. 在它旁边放一张 `icon.png`（推荐透明底、128 × 128；文件不超过 256 KiB，宽高各不超过 2048 像素）。不修改 manifest，也不需要发布到社区。只取同目录的这一个文件，不搜索子目录。
3. 在启动栏 `+` 面板点击右上角「刷新」，或重启 Figma，即可让已固定入口和搜索结果读取新图。替换、删除图标后也用同样的方法更新，不必重新固定。

如果已有能正常显示的 Figma 图标，启动栏仍优先用它。本地图标只用于能对应到本地导入记录的插件；缺图、文件无效或加载失败时，仍可用插件名首字识别入口。

## 目录

| 路径 | 内容 |
| --- | --- |
| [src/main/boot.js](src/main/boot.js) | 主进程入口：注入渲染层、轮询桥接、写入清单 |
| [src/main/store.js](src/main/store.js) | 清单 JSON 校验、原子写入、损坏隔离 |
| [src/hook/index.js](src/hook/index.js) | 装到 `resources/node_modules` 的极小转发包 |
| [src/renderer/](src/renderer/) | 菜单目录、插件元数据补全、启动器、状态与 Shadow DOM UI |
| [installer/](installer/) | 安装/卸载脚本、asar 等长补丁、payload |
| [test/](test/) | store、构建、asar、安装器 e2e、主进程桥接、Playwright 测试 |
| [VALIDATION.md](VALIDATION.md) | 真实客户端验收记录与未覆盖项 |
| [research/RESEARCH_FINDINGS.md](research/RESEARCH_FINDINGS.md) | 客户端注入点、EX 更新与 asar 可行性调查 |

## 实现要点

- **钩子**：在 `app.asar` 的 `main.js` 中把 `require("fg01");` 之后插入 `require("figma-plugin-dock");`，同时从文件末尾的许可注释里截掉等长字节。`main.js` 与整个 asar 的长度、头部 JSON、其他文件偏移全部不变，因此不需要重打包，也不依赖 EX 文件；Hook 包只做 `require(%LOCALAPPDATA%\figma-plugin-dock\boot.js)`。
- **渲染层通信**：Figma 窗口启用 sandbox（无 Node/IPC），因此主进程每 400ms 通过 `executeJavaScript` 取一次渲染层暂存的 JSON，再由主进程写盘。
- **插件 ID 与图标**：菜单 DOM 不一定提供 ID/图标。启动栏读取 `recent-plugins-*` 白名单 ID，调用 Figma 的 `/api/plugins/batch` 取官方名称/图标并缓存；启动后读取 `figma.pluginId` 回填稳定 ID。本地图标由主进程根据 Figma 本地导入记录读取，图像数据不写入固定清单。
- **UI**：Shadow DOM 隔离 Figma 样式；画布顶部居中悬浮，图标横排并可横向滚动，右端的 `+` 和收起按钮保持可用，悬停提示与固定面板向下展开；深浅色跟随 Figma 页面。
- **菜单闪现**：读取目录或启动插件时，给 `body` 加临时类，用 `opacity: 0.01` + `clip-path: inset(50%)` 隐藏 Figma 原生菜单及其 portal 浮层（包括菜单子节点插入前的空浮层）；只在新菜单出现（命令子菜单）时恢复，菜单逐级关闭期间保持隐藏，完全关闭后才恢复。另参考 ExBar 的快速点击缩短了等待。
- **备份**：首次打补丁前备份；安装器保留最近 5 份 `app.asar.*.bak`。卸载采用反向等长补丁，不直接覆盖备份，避免 Figma 更新后回退到旧版本。

## 开发与验证

```powershell
构建.bat           # 双击或命令行运行，生成 installer/payload
npm test           # 清单、构建、安装器、主进程桥接、本地图标读取
npm run test:ui    # Playwright：固定、搜索、菜单、本地图标优先级与回退等
```

`npm run test:ui` 依赖本机 Python Playwright 与 Chromium；截图输出到 `test/ui/screenshots/`（本地生成，不入库）。

本地图标与图标刷新：19 项 Node 测试及 Chromium 界面回归通过；已在真实客户端通过 9222 调试端口核对，固定栏五个入口全部显示图标，无一首字兜底。

v0.1 首版验证记录：

- `npm test`：15/15 通过。asar 用例在真实 `app.asar` 的临时副本上验证补丁等长、幂等、卸载复原；安装器用例在假客户端目录验证安装、重复安装、卸载与清单保留。
- `npm run test:ui`：通过。覆盖固定/取消、搜索回车固定、右键排序、失效置灰与重新安装、折叠/ExBar 互斥、明暗主题、原生菜单读取与启动器，以及插件元数据补全。
- 真实客户端（126.10.7）：安装、启动栏显示、`+` 面板、读取 4 个已保存插件、官方 ID/图标补全、固定并启动 Mockplus、折叠/恢复均已验证；详见 [VALIDATION.md](VALIDATION.md)。

尚需单独验证（不阻塞当前使用）：

- 真实客户端卸载未执行，当前保留已安装状态；假客户端目录 e2e 已通过。
- 本机 EX 配置为关闭（无 `.figma-ex-root`），ExBar 互斥只做了 DOM 逻辑验证。
- 多命令插件逐条选择、多窗口真实验收、重启后固定清单恢复未逐项实机复验（自动化测试覆盖）。
- 其他 Figma 版本与整包更新后的重新安装。

## 复验步骤

本机已安装，可直接使用。修改源码后复验：

1. 双击 `构建.bat`，生成 `installer/payload`。
2. 保存并完全退出 Figma；已打钩子时把 `installer\payload\runtime` 里的文件复制到 `%LOCALAPPDATA%\figma-plugin-dock` 即可，不必重跑安装器，也不改动 `app.asar`。
3. 重新打开设计文件，确认画布顶部启动栏、`+` 读取目录、固定和启动正常。
4. 搜索一个没有 Figma 图标的本地插件（如 Power-Slice），对照搜索结果和已固定入口。替换或临时移走本地 PNG 后点击「刷新」，确认图标更新或回退首字，且固定项没有移除或重排。最后恢复该 PNG 并刷新。
5. 检查卸载时运行 `installer\卸载.bat`，确认钩子移除且 `store.json` 保留。
6. 若菜单读取失败，检查 `%LOCALAPPDATA%\figma-plugin-dock\install.json` 与 Figma 控制台；选择器集中在 [25-menu.js](src/renderer/25-menu.js) 顶部。


