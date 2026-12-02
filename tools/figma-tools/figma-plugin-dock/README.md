# 插件启动栏（figma-plugin-dock）

常驻 Figma 设计编辑器右侧的独立插件启动栏：手动固定普通 Figma 插件，点图标即可运行。不依赖 EX 代码；安装器只给 Figma 主进程打一处等长加载钩子，启动栏代码全部放在用户目录。

## 状态

v0.1 功能开发完成，自动化测试通过（14 项 Node 测试 + Playwright UI/菜单测试）。
**真实 Figma 客户端尚未重启验收**：安装器与补丁已验证，但当前客户端正在使用，未强制退出；实际显示与菜单选择器需按下方步骤做一次真实验收。

## 使用

1. 在 `tools/figma-tools/figma-plugin-dock` 执行 `npm run build`（无第三方依赖）。
2. 保存工作并**完全退出 Figma**，双击 `installer\安装.bat`。安装器会：
   - 备份当前 `app.asar` 到 `%LOCALAPPDATA%\figma-plugin-dock\backups`；
   - 安装启动栏程序到 `%LOCALAPPDATA%\figma-plugin-dock`；
   - 在 `resources\node_modules\figma-plugin-dock` 放一个极小钩子包；
   - 在 `app.asar` 的 `main.js` 中写入加载钩子。需要时自动请求管理员权限。
3. 重新启动 Figma 并打开设计文件，编辑器右侧出现启动栏。
4. 点击底部 `+` 读取 Figma「插件 → 已保存的插件」以及插件菜单中带图标的最近条目，搜索并固定；点击图标运行；右键取消固定、上移、下移；失效条目可右键重新安装。
5. 点击底部 `‹` 收起启动栏并恢复 ExBar；右侧细条可重新展开。固定面板底部的开关控制是否与 ExBar 互斥。
6. 卸载：退出 Figma，双击 `installer\卸载.bat`。钩子和程序文件会移除，`store.json` 清单与备份保留；重新安装后原样恢复。

客户端整包更新后，重新运行一次安装器即可恢复；不做常驻自动检测，也不自动更新。

## 数据与边界

- 固定清单：`%LOCALAPPDATA%\figma-plugin-dock\store.json`；切换 Figma 账号仍显示同一份，不随账号同步。同一客户端的多个 Figma 窗口通过主进程广播同步清单。
- 只在设计编辑器（`/design/`、`/file/`）显示；首页、FigJam、原型预览不显示。
- 插件身份优先取 Figma 插件 ID；菜单 DOM 中取不到时退回名称标识，此时插件改名会使入口失效，需要重新固定。
- 插件目录通过短暂打开 Figma 原生「插件」菜单读取「已保存的插件」，并收集上一层带图标的最近条目；只保留插件行，读取完自动关闭。
- 启动通过点击 Figma 原生菜单项完成；多命令插件由 Figma 弹出命令列表，固定的是插件本身。
- 启动失败、菜单超时、失效插件都会给出中文提示；不会自动移除失效条目。
- 界面固定简体中文；首版没有拖拽排序、常驻搜索框和快捷键。

## 目录

| 路径 | 内容 |
| --- | --- |
| [src/main/boot.js](src/main/boot.js) | 主进程入口：注入渲染层、轮询桥接、写入清单 |
| [src/main/store.js](src/main/store.js) | 清单 JSON 校验、原子写入、损坏隔离 |
| [src/hook/index.js](src/hook/index.js) | 装到 `resources/node_modules` 的极小转发包 |
| [src/renderer/](src/renderer/) | 菜单目录、启动器、状态与 Shadow DOM UI |
| [installer/](installer/) | 安装/卸载脚本、asar 等长补丁、payload |
| [test/](test/) | store、构建、asar、安装器 e2e、主进程桥接、Playwright 测试 |
| [research/RESEARCH_FINDINGS.md](research/RESEARCH_FINDINGS.md) | 客户端注入点、EX 更新与 asar 可行性调查 |

## 实现要点

- **钩子**：在 `app.asar` 的 `main.js` 中把 `require("fg01");` 之后插入 `require("figma-plugin-dock");`，同时从文件末尾的许可注释里截掉等长字节。`main.js` 与整个 asar 的长度、头部 JSON、其他文件偏移全部不变，因此不需要重打包，也不依赖 EX 文件；Hook 包只做 `require(%LOCALAPPDATA%\figma-plugin-dock\boot.js)`。
- **渲染层通信**：Figma 窗口启用 sandbox（无 Node/IPC），因此主进程每 400ms 通过 `executeJavaScript` 取一次渲染层暂存的 JSON，再由主进程写盘。
- **UI**：Shadow DOM 隔离 Figma 样式；悬浮在属性面板左侧，单列图标、超出滚动、底部 `+` 常驻、悬停显示名称；深浅色跟随 Figma 页面。
- **备份**：首次打补丁前备份；安装器保留最近 5 份 `app.asar.*.bak`。卸载采用反向等长补丁，不直接覆盖备份，避免 Figma 更新后回退到旧版本。

## 开发与验证

```powershell
npm run build      # 生成 installer/payload
npm test           # 14 项：store / 构建 / asar / 安装器 e2e / 主进程桥接
npm run test:ui    # Playwright：固定、搜索、排序、失效、互斥、主题、菜单自动化
```

`npm run test:ui` 依赖本机 Python Playwright 与 Chromium；截图输出到 `test/ui/screenshots/`（本地生成，不入库）。

已实际执行：

- `npm test`：14/14 通过。asar 用例在真实 `app.asar` 的临时副本上验证补丁等长、幂等、卸载复原；安装器用例在假客户端目录验证安装、重复安装、卸载与清单保留。
- `npm run test:ui`：通过。覆盖固定/取消、搜索回车固定、右键排序、失效置灰与重新安装、折叠/ExBar 互斥、明暗主题、原生菜单读取与启动器。

尚未验证：

- 真实 Figma 重启后的启动栏显示与交互（需先退出正在使用的客户端）。
- 真实 Figma 菜单 DOM 是否与 `research/RESEARCH_FINDINGS.md` 记录的 126.10.7 结构一致，以及 React props 中是否稳定带插件 ID。选择器已按 EX 的实现与中文翻译表交叉核对，但必须以真实客户端为准。

## 真实验收步骤（待执行）

1. 保存并退出 Figma，运行 `installer\安装.bat`，确认输出“安装完成”。
2. 重新打开 Figma 与一个测试设计文件，确认右侧出现启动栏且 ExBar 默认隐藏。
3. 点击 `+`，确认能读到已保存插件；固定 2–3 个，逐个点击运行，检查是否启动、是否弹出命令列表。
4. 右键取消固定/排序；制造一个失效条目检查置灰与提示；折叠再展开，确认 ExBar 恢复。
5. 退出重启 Figma，确认清单保留；运行 `卸载.bat` 后确认钩子移除、清单保留。
6. 若菜单读取失败，在 Figma 开发者工具或 `%LOCALAPPDATA%\figma-plugin-dock\install.json` 附近记录现象；选择器集中在 [src/renderer/25-menu.js](src/renderer/25-menu.js) 顶部，便于按真实 DOM 调整。

