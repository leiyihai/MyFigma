# 真实客户端验收记录（v0.1）

- 日期：2026-12-03
- 客户端：`C:\Program Files\Figma+汉化+EX`，Figma 126.10.7 + FigmaEX 整包
- 测试文件：`起床战争`（file key `r498eKqeeyHdYelUsoGMCJ`）
- 自动化：`FIGMA_TEST=1` + `--remote-debugging-port=9222` 仅用于 CDP 读取；日常使用不需要该模式
- 安装：`installer\install.ps1` 执行成功，`app.asar` 9,537,089 B 保持不变，生成备份 `app.asar.20261203-095031-746.bak`；钩子包与运行时已写入

## 结果

| 项目 | 结果 |
| --- | --- |
| 钩子写入与启动 | 重启后主进程加载钩子，编辑器注入启动栏（host + Shadow DOM） |
| 启动栏显示 | 右侧悬浮单列，空清单时仍可见；属性面板左侧，不遮挡面板 |
| `+` 固定面板 | 点击打开；自动读取 Figma「插件 → 已保存的插件」 |
| 插件目录 | 读取到 4 个插件；短暂打开菜单后自动关闭 |
| 插件 ID/图标 | 通过最近运行 ID + `/api/plugins/batch` 补全 4 个插件的官方 ID 与图标 |
| 固定 | 固定 Mockplus 后写入 `store.json`（ID `1139890211473832048`、图标 URL），启动栏显示官方图标 |
| 启动 | 点击图标后 Figma 原生菜单被点击，Mockplus 插件 UI 打开；`figma.pluginId` 回填为同一 ID |
| 折叠/恢复 | 收起后启动栏隐藏，右侧出现 12×52 细条；点击恢复，`hidden` 状态写入清单 |
| 清单持久化 | 折叠后的 `hidden` 状态经主进程桥接写入 `store.json`，刷新页面后保持 |

已清理测试状态：取消测试固定项、`hidden=false`、关闭插件窗口；未主动修改设计内容。

## 未覆盖

- 真实客户端卸载：未执行，当前保留已安装状态；假客户端目录的安装/重复安装/卸载 e2e 已通过。
- ExBar 实际互斥：本机 EX 配置为关闭（无 `.figma-ex-root`），只验证了隐藏/恢复逻辑与 DOM 条件。
- 多命令插件逐条命令选择：只验证了 Figma 会打开命令子菜单，未逐条执行。
- 多窗口广播：仅自动化测试覆盖，未开两个真实窗口复验。
- 重启后固定清单恢复：本次重启后验证了空清单与 `hidden` 持久化，未单独验证“固定后重启仍显示”。
- 其他 Figma 版本、整包更新后重跑安装器、插件改名后的重新固定。

## 复验

1. 保存并退出 Figma。
2. 更新源码后执行 `npm run build`，再运行 `installer\安装.bat`。
3. 打开测试文件，按上表逐项检查；卸载另用 `installer\卸载.bat`。
4. 菜单读取失败时查看 Figma 控制台与 `%LOCALAPPDATA%\figma-plugin-dock\install.json`；选择器在 `src/renderer/25-menu.js`。
