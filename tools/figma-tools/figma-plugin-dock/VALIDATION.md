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

## 2026-12-03 补充：本地开发插件

用户反馈固定面板搜索不到本地导入的 Power-Slice、Figwright。

- 原因：旧目录只打开「已保存的插件」和最近条目，未展开「开发」子菜单；开发插件不在保存列表中。
- 修复：展开「开发」子菜单收集本地插件，并过滤 Run last plugin、View API documentation、Show/Hide console、Use developer VM、Hot reload 等工具项；同时修正启动器只在已保存列表中查找、找不到合并列表的问题。
- 实测：真实客户端目录现在包含 Power-Slice、Figwright、CornerEditor、MyFigma 内发光，工具项不出现；面板搜索 `Fig` 能看到 Figwright。
- 回归：Playwright 菜单 harness 增加 Development 子菜单、工具项过滤和开发插件启动断言。

## 2026-12-03 补充：原生菜单闪现

用户反馈点击插件或刷新目录时，左上角 Figma 原生菜单会闪现。

- 原因：目录读取与启动都通过原生菜单自动化完成；旧实现等待较长，菜单在屏幕上停留可见。
- 处理：自动化期间给 `body` 加临时类，用 `opacity: 0.01` + `clip-path: inset(50%)` 隐藏菜单及其 portal 层；点击插件项或命令子菜单出现时立即恢复，异常路径 `finally` 恢复；同时缩短轮询与关闭等待，并清除合成 hover 留下的“主菜单”提示。
- 实测：目录打开期间 3 个菜单 `opacity=0.01`、`clip-path=inset(50%)`，portal 层同样裁剪，截图无菜单矩形；启动 Mockplus 时 ghost 先激活、命令/插件界面出现后立即关闭，窗口无菜单闪现或“主菜单”提示。
- 回归：Playwright harness 断言 ghost 类、菜单 opacity/clip、关闭后恢复，以及开发插件启动时 ghost 释放。
- 二次修正（用户反馈仍有极短闪现）：portal 浮层可能先于菜单子节点绘制，ghost 期间改为裁剪全部 `web_stacking nonStaticLayer`；关闭动画期间保持 ghost 直到菜单数量为 0；取消 `pluginId` 变化时的提前 reveal。真实 4ms 采样：Power-Slice 启动期间菜单存在（61–430ms）时 ghost 始终开启、菜单与浮层均已裁剪，430ms 菜单归零后才恢复；目录读取 282 个采样中无未裁剪浮层。
- 三次修正（用户反馈只有前两个插件闪烁）：4ms 采样 Mockplus 发现插件 UI 打开后菜单按 3→2→0 逐级关闭，旧逻辑把“菜单数量变化”误判为命令子菜单出现，在菜单仍有 2 个时提前 reveal，产生约 65ms 可见窗口。修正为只有“新增菜单或数量增加”才视为命令子菜单；纯关闭期间保持 ghost 直到 0。复测 Mockplus：ghost 在 112–388ms 始终开启，菜单归零后才恢复，无菜单泄漏；新增 Playwright 用例模拟菜单逐级移除并断言 5ms 采样中无 ghost 关闭时仍存在的菜单。

## 未覆盖

- 真实客户端卸载：未执行，当前保留已安装状态；假客户端目录的安装/重复安装/卸载 e2e 已通过。
- ExBar 实际互斥：本机 EX 配置为关闭（无 `.figma-ex-root`），只验证了隐藏/恢复逻辑与 DOM 条件。
- 多命令插件逐条命令选择：只验证了 Figma 会打开命令子菜单，未逐条执行。
- 多窗口广播：仅自动化测试覆盖，未开两个真实窗口复验。
- 重启后固定清单恢复：本次重启后验证了空清单与 `hidden` 持久化，未单独验证“固定后重启仍显示”。
- 其他 Figma 版本、整包更新后重跑安装器、插件改名后的重新固定。

## 复验

1. 保存并退出 Figma。
2. 更新源码后双击 `构建.bat`，再运行 `installer\安装.bat`。
3. 打开测试文件，按上表逐项检查；卸载另用 `installer\卸载.bat`。
4. 菜单读取失败时查看 Figma 控制台与 `%LOCALAPPDATA%\figma-plugin-dock\install.json`；选择器在 `src/renderer/25-menu.js`。
