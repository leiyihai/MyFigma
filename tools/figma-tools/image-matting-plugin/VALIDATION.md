# 图片工具箱：验证记录

本文件只记录**本机实际执行过**的命令与结果，供 #47–#57 的评审修复追溯。没有执行过的项目列在文末「未验证项」，不写成通过。

## 图片描边

- `npm run build`、`npm run typecheck` 通过；像素核心 67 项、插件 Node 131 项、Chromium 宿主替身 102 项通过。
- 像素用例覆盖四侧扩边、透明孔洞、抗锯齿与半透明像素合成、透明边不裁、全透明与 0% 不产出。主线程验证批量锁定参数、允许合理扩边、输出位置与输入不变。
- 浏览器验证收起时只开预览、参数即时更新、会话内保留、确认才编码 PNG、超过图片上限提示、批量首图预览及过期回执隔离。检查了 440 px 描边页的浅／深主题截图。
- 贴边留白优化后：重新构建、类型检查通过；像素核心 68 项、插件 Node 131 项、描边浏览器用例 3 项通过。覆盖单侧贴边触发四周对称扩边、最外圈仍透明、已有留白及全不透明图片行为不变。
- 未在真实 Figma 客户端验收；大图连续调参的响应耗时尚未实测。

## 反相

- `npm run build`、`npm run typecheck` 通过；像素核心 63 项、插件 Node 129 项、Chromium 宿主替身 99 项通过。
- 覆盖 RGB 反相与 Alpha 保留、收起快捷执行与展开页签、真实 PNG 保留透明边、混合选区批量写回、完整源图尺寸和不改动输入图层。检查了 400px 窗口中反相页的浅／深主题截图。
- 修正 #84 溢出回归用例的测量对象：实际承担单行省略的是内层文字节点，不是外层状态容器。状态提示条实现未改动。
- 未在真实 Figma 客户端验收。

## 图标拆分：四种输出模式

- 构建、类型检查通过；像素核心 61 项、插件 Node 127 项通过。
- Chromium 宿主替身 96 项通过、1 项失败；图标拆分相关用例全部通过，覆盖四种模式互斥、真实 PNG 的可见面积、技能裁切蒙版与一键原样拆分。浅／深主题截图用例通过。
- 唯一失败为 #84 状态提示条长文溢出断言；从未改动的 HEAD 单独构建并运行该测试，在同一断言复现（scrollWidth 与 clientWidth 均为 344）。未调整状态提示条。
- 未在真实 Figma 客户端验收。

## 先前重复提示合并：统一顶部状态提示条

- 六功能页统一移除重复选图说明与名称／尺寸块；顶部状态提示条收起24px、展开固定40px，最多两行。单张显示名称与尺寸，多张显示数量，无选区只留一句选图引导；错误、进度与结果仍沿原优先级显示。
- 普通32px缩略图保留在顶部提示条内；裁切空舞台仅标注「裁切预览」，不重复选图要求。跳过明细、助手、处理参数和像素算法不变。
- `npm run build`、`npm run typecheck`、Node126项通过；浏览器全量97项通过。最后收敛裁切空态文字后重跑六页统一提示／浅深主题截图2项通过，Node126项及类型检查再次通过；`git diff --check`通过。
- 新增六页空选区、有选区、元数据不重复、缩略图位于提示条内、收起恢复24px的验证；原错误／进度替换不撑高回归保留。检查浅深六页截图，未进行真实 Figma 客户端验收。
- 后续将单行／两行提示文字改为水平、垂直居中，不改变固定高度；重新构建并运行六页统一提示、浅深主题截图、名称恢复与详细状态4项浏览器回归，全部通过，包含文字垂直中心的几何断言。

## 先前展开面板精简：六图标页签与动态高度

已按用户确认调整：收起仍为六工具快捷执行；展开后六图标改为六逻辑页签，只切换不执行，移除旧三页签。普通缩略图44px、裁切舞台192px；每页只显示相关参数，更多设置一层收纳且不改变输出，拆分副本由独立开关决定。助手和结果详情按需出现。

本机实际验证：

- `npm run build`、`npm run typecheck` 通过。
- `node --test tests/*.test.cjs`：126通过，0失败；新增面板高度类型／范围／重复请求校验，两种大图忽略迟到高度请求及恢复紧凑高度。
- `npx playwright test`：96通过，0失败；测试数由本轮前89增加至96，原像素与交互覆盖未删减。
- 浏览器宿主真实响应 `panel-expand`／`panel-collapse`／`panel-resize`，同步两层iframe尺寸，而非在624px固定窗口中模拟收起内容。
- 覆盖展开六页签的鼠标／键盘导航、无选区／运行中只切不跑、收起快捷守卫、最近执行记录、共享参数和副本折叠后仍输出、助手上下文、200–624px高度与无横向溢出、状态／悬浮及已展开批次详情的长短文本替换不撑高。
- 保留原有像素、批次、助手请求、裁切生成、缩放平移、大图及草稿回归；修复舞台指针捕获吞掉角上放大按钮点击的问题。
- 检查六页浅／深主题截图；普通拆分成功也可查看图标／副本数量，保留单块拆分超300px的成功警告及可见详情，并覆盖配对失败后成功连接清除旧错误。
- `git diff --check` 通过。

真实 Figma 未验收：本次没有重启／操作用户客户端或写入画布，以上为浏览器、宿主与像素接缝证据。真实窗口高度手感、双模式图标理解成本、触控板、字体及屏幕阅读器仍需客户端核对。以下为较早改动的历史验证记录，其固定624px／三页签描述不代表当前面板。

## 先前面板调整：图片工具箱、PNG 与底部功能名称

本机实际执行并通过：

- `npm run build`、`npm run typecheck`。
- `node --test tests/*.test.cjs`：124 通过，0 失败。
- `npx playwright test`：89 通过，0 失败。
- `git diff --check`：通过。

浏览器新增／更新覆盖：六张 128 × 128 PNG 内嵌 data URI、实际解码与 28px 显示；44 × 40 功能热区与 360px 宽无溢出；底部悬停／键盘简名（镂空不带长说明）；悬停期间选区更新、移出后恢复最新选区／结果；进度和失败优先于名称；点击后操作反馈立即显示；窗口高度不因名称切换而变化。检查了浏览器浅／深主题截图，布局与彩色图标正常。

未验证：真实 Figma 原生窗口更名、PNG 清晰度、屏幕阅读器播报及启动栏旧固定入口刷新；不将浏览器替身验证视为真实客户端验收。插件 ID、代码目录、像素算法与助手协议未改。

## 范围与基线

- 基线提交：`fe061e3`（`merge: #51 批量回贴、失败重试与切页保护`），即本次修复前的集成分支。
- 修复分支：`fix/review-47`（工作树 `.agents/worktrees/fix-review-47`）。
- 环境：Windows；Node.js v24.15.0；npm 11.12.1；本机 Python 3.14（智能抠图依赖 rembg / pymatting / onnxruntime / scipy / numpy / Pillow 已存在）。
- ISNet 模型：`%USERPROFILE%\.u2net\isnet-general-use.onnx` 已存在（约 170 MiB），因此智能助手的真实推理测试在本机默认测试中实际执行，没有被跳过。

## 修复前基线（fe061e3）

以下结果在本次修改前运行，用于确认修复起点；命令与下方修复后相同。

| 范围 | 通过数 | 失败 | 说明 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 12 | 0 | `node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 46 | 0 | `node --test tests/*.test.cjs`（含主线程、助手客户端、manifest） |
| `image-matting-plugin` 浏览器 | 14 | 0 | `playwright test` |
| `matting-helper` Python | 54 | 0 | `python -m unittest discover -s tests -v` |
| `nine-slice-plugin` Node | 78 | 0 | `node --test tests/*.test.cjs` |

## 修复后（fix/review-47 工作树）

按验收命令逐项执行；数字为本机当次实际输出。

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 12 | 0 | `node ../../node_modules/typescript/bin/tsc --noEmit`、`tsc`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 49 | 0 | `node build.mjs`、`node ../node_modules/typescript/bin/tsc --noEmit`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 14 | 0 | `node ../node_modules/playwright/cli.js test` |
| `matting-helper` Python | 55 | 0 | `python -m unittest discover -s tests -v` |
| `nine-slice-plugin` Node | 78 | 0 | `node ../node_modules/typescript/bin/tsc --noEmit`、`node --test tests/*.test.cjs` |

本插件 Node 用例从 46 增至 49：新增「结果写入 `myfigma.matting=result` 标记」「同名用户图层不影响结果列」「只认带标记且左边缘对齐的结果」「页面加载失败给出可操作提示」；原有单张／批量用例改为断言**不修改页面选区**、只把视口滚到首个结果。助手用例从 54 增至 55：新增命令行入口测试，断言控制台只打印令牌文件路径、不打印令牌本身。核心与九宫格用例数不变，仍全部通过。

修复合并进集成分支后（合并提交 `e9d5ed4`），在集成分支工作树按同一组命令重跑，结果与上表一致：核心 12、插件 49、浏览器 14、助手 55、九宫格 78，失败 0。

完整命令（与验收单一致，均在本机实际执行）：

```sh
cd tools/figma-tools/packages/image-matting
node ../../node_modules/typescript/bin/tsc --noEmit
node ../../node_modules/typescript/bin/tsc
node --test tests/*.test.mjs

cd tools/figma-tools/image-matting-plugin
node build.mjs
node ../node_modules/typescript/bin/tsc --noEmit
node --test tests/*.test.cjs
node ../node_modules/playwright/cli.js test

cd tools/figma-tools/matting-helper
python -m unittest discover -s tests -v

cd tools/figma-tools/nine-slice-plugin
node ../node_modules/typescript/bin/tsc --noEmit
node --test tests/*.test.cjs
```

## 真实推理证据

`matting-helper/tests/test_real_inference.py` 在本机实际执行了 3 个用例并通过（`Ran 3 tests ... OK`）：

- 本机模型状态为 `ready`；
- 64 × 64 不透明小样返回 RGBA PNG、尺寸不变、alpha 同时存在高值与低值；
- 全透明小样在推理前按 `existing-alpha` 跳过。

另用同一模型路径单独执行了一次推理探针，读取会话实际的执行提供器，输出为 `['DmlExecutionProvider', 'CPUExecutionProvider']`，即本机走 **DirectML**、CPU 兜底。触发条件：`%USERPROFILE%\.u2net\isnet-general-use.onnx` 存在且推理依赖可导入；模型或依赖缺失时这些用例会跳过，不能据此声称真实推理已验证。

## 依赖锁文件校验

新增的 `package-lock.json` 从仓库内已有锁文件派生（未联网 `npm install`）：

- `image-matting-plugin/package-lock.json`：复制 `nine-slice-plugin/package-lock.json`，只改插件名；devDependencies 版本与 `package.json` 相同。
- `packages/image-matting/package-lock.json`：从 `packages/nine-slice/package-lock.json` 派生，只保留本包需要的 `typescript@5.9.3`。

用 `npm ci --dry-run --offline` 在临时目录实际校验通过：插件 7 个包、核心 1 个包，退出码 0。未在真实空目录执行完整 `npm ci`；首次安装仍需联网获取 tarball。

## 真实客户端验收（2026-12-04）

- 客户端：Figma 126.10.7（Electron 43.7.9，Chromium 150），Windows 桌面端，`--remote-debugging-port=9222`。
- 文件：`起床战争`（`r498eKqeeyHdYelUsoGMCJ`），页面「测试页面」，使用其中预备的 7 张测试图（`Image 342 1` 等）。
- 操作方式：Playwright 经 CDP 连接真实客户端，点击图层列表与插件面板控件；开发插件从集成分支工作树导入。验收结束后删除本次生成的 9 个结果图层，7 张抠图原图保持原位。

| 场景 | 实际结果 |
| --- | --- |
| 单张自动判底 | `Image 342 1`（源图 1024×1024，白底）→ 生成 `Image 342 1 特效抠图（自动判断·白底）`，1024×1024，位置 `(-1144, -1)`，即原图右缘 `-1184` + 40。 |
| 单张智能抠图 | 启动真实助手并配对后，对同一原图执行 → `Image 342 1 智能抠图`，1024×1024，位置 `(-1144, 1063)`，紧接上一个结果下方（+40）。 |
| 透明结果验证 | 对生成结果再次执行智能抠图，返回「源图已有透明区域（alpha<10 的像素占比 ≥5%）」并按规则跳过，证明回贴图片确有 Alpha，不是不透明副本。 |
| 批量特效 | 选中 `Image 345 1`、`Image 331 1`、`Image 323 1` 一次运行自动判底 → 汇总「成功 3 · 跳过 0 · 失败 0」；三张结果同列 `x=2008`，尺寸分别为 1536×1024、2048×2048、1024×1024，纵向槽位互不重叠。 |
| 切页保护 | 三张智能批量运行中切到「精粹通行证」再切回「测试页面」：只回贴 2 张，进行中的一张被拒绝，面板提示「已切换页面，本批结果不再回贴；原图未修改。」 |
| 手动白底 + 去边 + 重建 Alpha | 对 `Image 331 1`（2048×2048）选「去白底」、去边强度 0.5、勾选重建 Alpha → 生成 `Image 331 1 特效抠图（白底）`，2048×2048，位于 `x=2008`（原图右缘 1968 + 40）。 |
| 原图未修改 | 验收前后 7 张测试图数量、名称与位置尺寸不变。 |

验收中发现、但**不属于本规格要求**的问题：

- **单张结果会与目标位置上的其它图层重叠**：`Image 342 1` 右侧 40px 正好是 `Image 345 1` 的左边缘，结果覆盖了后者；批量列只按整批包围盒计算，也不回避无关图层。若需要更稳妥的落位，应另开任务加障碍物避让。
- **复制为 PNG 不能用于透明度断言**：从真实客户端复制出的位图 Alpha 全为 255（Windows 剪贴板路径），因此改用「对结果再跑一次智能抠图会按已有透明跳过」作为透明度证据；导出面板的保存对话框未走通，未做像素级导出比对。
- 助手控制台在 GBK 代码页下中文显示乱码（不影响端口、令牌与推理）。

## 智能抠图策略调整（2026-12-04）

真实客户端试用发现 ISNet 对白底卡通图标效果差：细黑描边被吃掉、右下出现深色残留；2048×2048 的图标合图超过 300 万像素不精修，问题更明显。核对确认助手输出与 ArtistToolkit 原版 `matting()` 逐字节一致（RGBA 最大差 0），不是移植错误。

调整为：助手先看四边 4px 窄带，若均匀且为白底（均值 ≥ 223/255）或黑底（≤ 32/255），改走底色反解（与特效抠图同源，`X-Matting-Strategy: chroma`）；否则仍走 ISNet（`isnet`）。只认白/黑底，彩色背景仍交给模型，避免把同色系内容当背景去掉。

| 样本 | 旧（ISNet） | 新（chroma） |
| --- | --- | --- |
| `Image 342 1`（1024×1024 白底拳头） | 描边缺损、右下深色残留 | 边缘干净、无残留 |
| `Image 331 1`（2048×2048，4×4 图标合图） | 多个图标残缺、白底斑驳 | 16 个图标全部干净切出 |

自动化：助手 66 项 unittest（新增 11 项：白/黑底检测、彩色/灰底不误判、部分透明不参与、白/黑底反解、把 8 位半透明像素、纯色底不创建推理会话、非纯色底仍走模型）；插件 49 + 14 项不变。真实客户端再次运行 `Image 342 1` 的智能抠图，回贴结果无残留。

## 面板双 Tab 重构（#53，2026-12-04）

- 工作树：`.agents/worktrees/issue-53`，分支 `feat/53-tabs`；起点 `01ca1a5`，完成前执行 `git merge integration-matting-52`（Already up to date，集成分支无更新）。
- 变更范围：`figma.showUI` 改为 420 × 700；`ui.html` 顶部两个 Tab（默认「抠图」，「图标拆分」仅说明占位）；消息协议、抠图算法与 `packages/image-matting` 语义未改；`manifest.json` 与构建产物文件名不变。
- 本轮实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 12 | 0 | `node ../../node_modules/typescript/bin/tsc`、`tsc --noEmit`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 50 | 0 | `node build.mjs`、`node ../node_modules/typescript/bin/tsc --noEmit`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 16 | 0 | `node ../node_modules/playwright/cli.js test` |

本插件 Node 用例 49 → 50：新增「`figma.showUI` 以 420 × 700 打开」断言，其余 49 项不变。浏览器 14 → 16：新增「默认落在抠图、420 × 700 无横向滚动、滚动后状态区仍可见」与「图标拆分只显示占位且不发消息、切回后抠图仍可用」；原有 14 项在 420 × 700 宿主下全部通过。

视觉与交互核对（Chromium 截图，420 × 700、DPR 2）：深色 Figma 插件风格；页头与 Tab 固定、`#app-scroll` 独立纵向滚动、`#status` 固定底部；Tab 用 `role="tab"`、`aria-selected` 与底部 2px 强调线表达选中态；420px 下所有卡片与按钮收缩换行，文档、`body` 与滚动容器的 `scrollWidth` 均不大于 `clientWidth`。截图仅用于本地自查，未入库。

## 助手自启与免配对（#57，2026-12-04）

- 工作树：`.agents/worktrees/issue-57`，分支 `feat/57`；起点 `21a17c3`（集成分支 `integration-matting-52`）。本票自测阶段 `git merge integration-matting-52` 为 `Already up to date`；合入集成分支前 #54 已经落地，故改为先合并 #54 的内容再重跑，见下面「合并 #54 与 #57」。
- 变更范围：助手 `--install-startup` / `--uninstall-startup`（Windows 当前用户启动文件夹）、`POST /v1/claim`、插件无配对时自动认领与手动回退；抠图算法、消息协议、`manifest.json` 与既有认证/体积限制未改。

本票自身的用例数变化：插件 Node 50 → 60（新增认领成功／403／坏令牌／超时，以及启动配对顺序：已有配对优先、未配对认领并保存、认领／保存／读取失败回退）；浏览器 16 → 19（新增自动认领成功、认领被拒回退手动、已有配对不重复认领）；助手 66 → 86（新增认领允许／拒绝路径 9 项、启动快捷方式 7 项、命令行自启 4 项）。原有 50 项插件测试、16 项浏览器测试、66 项助手测试全部保持通过。

认领防护边界（`POST /v1/claim`，实测于真实 HTTP 临时端口）：

| 条件 | 结果 |
| --- | --- |
| 回环地址 + `Host` 为 `localhost:<port>`/`127.0.0.1:<port>` + `Origin` 缺省或 `https://www.figma.com` + `User-Agent` 含 `Figma/` | 200，返回 `{"token":"<当前令牌>"}` |
| 普通浏览器 UA、缺 UA、空 UA | 403 `forbidden`，响应体不含令牌 |
| `Origin: null`、`https://evil.example`、其它来源 | 403 `forbidden` |
| 非回环客户端地址（`192.168.*` / `10.*` / 公网） | 403（对纯判定函数实测） |
| 错误 `Host`（如 `evil.example:38474`） | 403 `forbidden` |
| 非 `POST` 方法 | 405 `method-not-allowed` |
| 业务接口无 Bearer（认领成功后） | 仍为 401 `unauthorized` |

登录自启：自动化在临时目录经 Windows Shell（PowerShell `WScript.Shell`）创建**真实** `.lnk`，再用独立的 PowerShell 读取路径断言目标为当前解释器、参数为 `-m myfigma_matting`；覆盖安装后仍只有一个快捷方式且内容有效；卸载后目录为空、重复卸载返回「无需卸载」。测试与 `--startup-dir` 均未指向真实 `%APPDATA%` 启动文件夹。

## 白底抠图（#54，2026-12-04）

- 工作树：`.agents/worktrees/issue-54`，分支 `feat/54`；基于 `integration-matting-52`（含 #53 的两 Tab 面板）；完成前执行 `git merge integration-matting-52`。
- 变更范围：`packages/image-matting` 新增 `white-background.ts`（泛洪保洞纯函数）并导出；插件 `code.ts` 新增 `white-bg` 模式与结果命名 `原图层名 白底抠图`（复用现有批次、逐项失败、切页保护与结果列写回）；`ui.html` 在抠图 Tab 的特效与智能之间新增「白底抠图」卡片与按钮；特效／智能的选项、默认值、命名与消息语义未改。`icon-cutout-plugin` 目录与根 `GLOSSARY.md` 未改。

本票自身的用例数变化：核心 12 → 19，新增 7 项白底抠图用例（背景估计、边框连通与保洞、软边斜坡、颜色反解、输出尺寸、字节 α 下限、非法输入）。插件 Node 50 → 54：新增模式透传、单张结果命名／尺寸／位置／标记／原图不动、批量同列、切页停止 4 项。浏览器 16 → 17：新增白底抠图按钮的禁用／启用、`mode: 'white-bg'` 请求与真实回传透明 PNG 1 项。其余既有用例全部保持通过。

算法与 `icon-cutout-plugin` 一致性的实测范围：用独立构造的 6 组小样（软边彩色边界、黑环围住的内部白块、220 灰暗环、4 图标合图、非方形噪环、纯白）分别运行本包 `cutoutWhiteBackground` 与 `icon-cutout` 的 `core()` 默认参数，逐字节比较 `maxByteDiff = 0`，且 `estimateWhiteBackground` 与 `core().report.background` 完全一致。该对照脚本是一次性开发期验证，不入库、测试不依赖 `icon-cutout`；未运行其黄金语料，未覆盖手动模式（本轮范围外）。

## 合并 #54 与 #57（2026-12-04）

- 合并方式：在 `feat/57` 上 `git merge integration-matting-52`（该分支已含 #54）；集成分支随后 `git merge --no-ff feat/57`。
- 冲突三处，均在文档：`tools/figma-tools/AGENTS.md`、`image-matting-plugin/README.md`、`image-matting-plugin/VALIDATION.md`。代码与测试（`code.ts`、`ui.html`、`tests/*`）自动合并通过。解决原则是两边意图全部保留：420 × 700 两个 Tab、抠图 Tab 内的白底抠图卡片、助手登录自启与免配对认领；README 的入口列表、使用步骤编号（白底抠图为第 4 步、智能抠图为第 5 步）、测试覆盖与未验证项逐条合并而不是二选一。
- 合并后本轮实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 19 | 0 | `node ../../node_modules/typescript/bin/tsc --noEmit`、`tsc`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 64 | 0 | `node build.mjs`、`node ../node_modules/typescript/bin/tsc --noEmit`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 20 | 0 | `node ../node_modules/playwright/cli.js test` |
| `matting-helper` Python | 86 | 0 | `python -m unittest discover -s tests` |

合并后共 189 项、0 失败，等于两条线的增量叠加：插件 Node 50 基础 + 4（#54 白底）+ 10（#57 认领／自启）= 64；浏览器 16 基础 + 1（#54）+ 3（#57）= 20；核心 12 + 7 = 19；助手 66 + 20 = 86。没有用例因合并被删除或改写，两票的既有断言都保持通过。

## 图标拆分（#55，2026-12-05）

- 工作树：`.agents/worktrees/issue-55`，分支 `feat/55`；基于 `integration-matting-52`（含 #53 两 Tab、#54 白底抠图、#57 免配对）。完成前执行 `git merge integration-matting-52`，结果为 `Already up to date`（集成分支没有新提交），随后重跑下表全部命令。
- 变更范围：
  - `packages/image-matting` 新增 `src/icon-split.ts`：4 邻接连通域、碎块过滤、`> 300 px` 大块的行／列投影白缝切分、重叠合并、行优先排序、按外接框原样裁剪；`white-background.ts` 新增均匀白底判定 `isUniformWhiteBackground`；两者从 `index.ts` 导出。
  - 插件 `code.ts` 新增 `split` 模式：单张合图限制、占位为一项的批次、`result.icons` 多图回传、按合图内相对坐标写回独立图层、名称 `原合图名 001` 三位补零、私有标记 `myfigma.matting=icon`、逐项失败与切页保护；拆分结果不参与抠图结果列避让，`y` 不随已有结果下移。
  - 插件 `ui.html` 把「图标拆分」占位换成可用面板：合图预览／元信息、单张限制提示、拆分按钮、结果卡片；点击后走「均匀白底检查 → 白底反解抠底 → 连通域／白缝拆分 → 逐个 PNG 编码 → 回传」。
  - `icon-cutout-plugin` 目录与根 `GLOSSARY.md` 未改。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 27 | 0 | `node ../../node_modules/typescript/bin/tsc --noEmit`、`tsc`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 69 | 0 | `node build.mjs`、`node ../node_modules/typescript/bin/tsc --noEmit`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 23 | 0 | `node ../node_modules/playwright/cli.js test` |

用例数变化：核心 19 → 27（新增 8 项图标拆分用例：阈值常量、4 邻接紧贴外接框、碎块过滤、超大块白缝切分、重叠合并、行优先排序、外接框原样裁剪、均匀白底检测）；插件 Node 64 → 69（新增 5 项：多图标写回的名称／坐标／尺寸／标记／字节、原合图不动、已有结果时 `y` 不下移、白缝不足失败、切页停止、多选拒绝）；浏览器 20 → 23（删掉「图标拆分只有占位」1 项，新增 4 项：拆分成功并回传图标 PNG、多选禁用并提示、非均匀白底失败、白缝不足失败）。原有 19 项核心、64 项插件 Node、20 项浏览器测试全部继续通过。

布局与命名实现：主线程按批次列锚点 `columnX = 合图右缘 + 40` 与 `slotY = 合图页 y` 摆放，每个图标坐标再加合图内 `x`／`y`；名称 `原合图名 + 空格 + 三位序号`，序号按核心返回的行优先顺序。Node 测试在 Figma API 替身上断言了 2 个图标的图层数量、名称、坐标、尺寸、图片哈希、字节与私有标记，以及原合图、原容器、选区、已有结果不变。

## 图标拆分批量、抠图方式与统一尺寸副本（#56，2026-12-05）

- 工作树：`.agents/worktrees/issue-56`，分支 `feat/56`；基于 `integration-matting-52`（含 #53 两 Tab、#54 白底抠图、#55 单张图标拆分、#57 免配对）。完成前执行 `git merge integration-matting-52` 并重跑下表全部命令。
- 变更范围：
  - `packages/image-matting` 新增 `src/icon-tile.ts`（方形／原比例／圆形／圆角统一尺寸裁切，规则对齐 `icon_export.crop_icon`：最小边撑满 + 1.08 倍中心裁切、原比例居中、4 倍超采样蒙版，圆角比例默认 0.14 且夹到 1%–50%）与 `src/icon-layout.ts`（`planSplitLayout`：每张合图各自成块、副本网格、块间下移避让）；`icon-split.ts` 新增 `montageHasTransparency`（`alpha < 10` 占比 ≥ 5%）；三者从 `index.ts` 导出。
  - 插件 `code.ts`：取消单张限制，图标拆分按 `planSplitLayout` 写出每张合图自己的结果块；新增 `splitMode`（auto／white／model）与可选 `tiles` 参数透传、参数校验与夹取、副本图层 `原合图名 001 · 128` 与 `myfigma.matting=icon-tile` 标记、批次汇总追加图标／副本数量；重跑时把新块下移到已有 `icon`／`icon-tile` 结果下方，不覆盖旧结果。其它抠图模式的结果列、命名、批次与切页行为未改。
  - 插件 `ui.html`：图标拆分 Tab 支持多选清单与逐项状态（批次清单移到两个 Tab 共用区域）、「自动／白底反解／智能模型」选择（默认自动）、默认收起的高级选项（统一尺寸、形状、圆角比例）；拆分处理按模式选择「已有透明直接拆／白底反解／调助手拿整张图再拆」，副本逐个裁切编码；助手客户端新增 `window.ImageMattingSmart.matting`，等待启动配对完成后复用同一客户端，不改智能抠图既有流程。
  - `icon-cutout-plugin` 目录与根 `GLOSSARY.md` 未改；`#54` 白底抠图、`#57` 认领、特效／智能抠图的既有行为与文案未改。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 37 | 0 | `node ../../node_modules/typescript/bin/tsc --noEmit`、`tsc`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 76 | 0 | `node build.mjs`、`node ../node_modules/typescript/bin/tsc --noEmit`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 26 | 0 | `node ../node_modules/playwright/cli.js test` |
| `matting-helper` Python | 86（未改动，沿用 #57 记录） | 0 | 本票未修改助手代码与测试 |

用例数变化：核心 27 → 37（新增 10 项：统一尺寸常量与参数边界、方形裁切、圆形／圆角蒙版、原比例、批量布局与副本网格、块间下移避让、已有透明区域判定）；插件 Node 69 → 76（删掉「多选拒绝」1 项，新增 8 项：多张合图批量各自成块、模式／副本参数透传、非法参数拒绝、副本名称／位置／行列关系／标记、副本缺失整项失败、失败隔离、批量切页停止、重跑下移不覆盖）；浏览器 23 → 26（把「多选禁用」改为「多选批量逐项处理」1 项，新增高级选项收起／展开与副本参数 1 项、助手离线时白底继续而非白底失败 1 项、显式智能模型路径 1 项；原「非均匀白底」用例改为显式选白底反解，仍断言同一失败原因）。原有核心 27、插件 Node 69、浏览器 23 项中除上述按 #56 行为调整的 3 项外全部保持通过。

布局取舍：散图仍按「合图页坐标右边 + 40、顶边不变 + 合图内像素坐标」摆放，单张行为与 #55 一致；多张合图各自以自己的包围盒为锚点，同批块真实相交时整块下移（间距 40），因此相邻合图的结果块不会连成一列。副本块从散图块右侧 40 开始，顶部对齐散图首行图标，按中心聚类得到的行列序号排成 `size × size` 网格（间距 8），不按原始像素坐标直接叠加，避免固定 128 的副本互相盖住。重跑用同一锚点先算块，再按已有 `icon`／`icon-tile` 图层把整块下移，因此旧结果保留且不会被新结果覆盖；同列已有抠图结果（`myfigma.matting=result`）不参与图标拆分布局，与 #55 断言一致。

## 两轴评审修复（#52–#57，2026-12-05）

- 工作树：`.agents/worktrees/fix-review-52`，分支 `fix/review-52`，基于 `integration-matting-52`（`92b0df9`）。
- 修复范围（两轴评审 P0／P1／P2 共 9 项）：
  - **P0 认领**：`POST /v1/claim` 的来源规则改为与业务接口一致，允许 `Origin: null`（Figma 插件 iframe 的不透明来源）；其它外来源仍 403，`User-Agent` 仍要求含 `Figma/`。测试把 `null` 从拒绝清单移到成功用例，并补 CORS 回显断言。
  - **P0 缩放**：`planSplitLayout` 新增 `scaleX`／`scaleY`，散图偏移与结果图层宽高按「图层宽高 ÷ 源图宽高」换算，副本块跟随缩放后的散图块；图片字节仍是原始像素、不缩放。插件按 `source.layerWidth / imageWidth` 传入比例。
  - **P0 托盘**：新增 `myfigma_matting/tray.py`（标准库 ctypes + `Shell_NotifyIconW`，系统默认图标、菜单只有「退出」）；Windows 默认启用，`--no-tray` 关闭。托盘窗口与图标在托盘线程创建，退出回调 `server.shutdown()`，关闭端口后 `main` 正常返回；无交互桌面或系统 API 失败时降级为无托盘并打印提示。自启快捷方式改为 `pythonw.exe`（无控制台）+ `-m myfigma_matting --tray`；`start-matting-helper.bat` 仍带控制台方便排障。
  - **P1 文档**：`tools/figma-tools/README.md` 的「图片抠图」补白底抠图与图标拆分；界面与现行文档统一用「白底抠图」，「白底反解」只作为自动选路的内部叫法在插件 README 说明；`tools/figma-tools/AGENTS.md` 主线程职责补「结果布局规划与参数夹取」。
  - **P2 清理**：删除核心 `original`（原比例）形状分支，只保留方形／圆形／圆角，`16–2048` 作为防护性尺寸夹取在插件 README 说明；抽出 `validate.ts`（图片尺寸／RGBA 长度）、`icon-cluster.ts`（行／列聚类容差）、白底环采样去暗与均值；`MattingMode` 改名为语义准确的 `RunMode`。
- 用例数变化：核心 37（删「原比例」1 项、新增「缩放换算」1 项，并在参数边界用例补 `original` 非法断言）；插件 Node 76 → 77（新增「缩放图层」1 项，原有 76 项保持通过）；浏览器 26（只把「白底反解」用例名与注释改为「白底抠图」，断言未改）；助手 86 → 101（新增托盘单测 9、入口托盘接线 4、自启 pythonw／`--tray` 1，认领 `null` 的成功用例与「外来源拒绝」拆开净增 1）。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 37 | 0 | `node ../../node_modules/typescript/bin/tsc --noEmit`、`tsc`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 77 | 0 | `node build.mjs`、`node ../node_modules/typescript/bin/tsc --noEmit`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 26 | 0 | `node ../node_modules/playwright/cli.js test` |
| `matting-helper` Python | 101 | 0 | `python -m unittest discover -s tests` |

- 托盘真实适配器只在本机做了一次「启动 → 停止」冒烟（确认 `Shell_NotifyIconW` 可用、窗口与消息循环能正常收尾），没有自动化的真实右键菜单点击；菜单内容、退出回调与降级路径由注入假件的单测覆盖。
- 本轮未验证：Figma 画布上缩放图层下散图的实际观感、登录后 `pythonw` + `--tray` 的自启进程、真实客户端 iframe 的 `Origin: null` 认领复测（修复依据是其不透明来源行为，浏览器测试仍用伪造宿主）。

## 真实客户端验收（2026-12-05，#52 扩展）

客户端 Figma 126.10.7，文件「起床战争」/「测试页面」，用集成分支构建产物从工作树路径导入（临时改名「图片抠图·验收」用于区分旧条目，验收后还原）。

| 场景 | 实际结果 |
| --- | --- |
| 面板与 Tab | 420×700 打开，顶部「抠图 / 图标拆分」可切换；抠图 Tab 同时含特效、白底、智能三块。 |
| 自动认领 | 点「忘记配对」后关闭重开插件，状态自动变为「已连接」；助手日志出现 `POST /v1/claim 200`，另用普通 Chrome UA 请求同接口得到 403。 |
| 白底抠图 | `Image 342 1`（1024×1024 白底）→ `Image 342 1 白底抠图`，1024×1024，位置 `(-1630, 886)` = 原图右缘 + 40；原图未改。 |
| 图标拆分（单张） | `Image 331 1`（2048×2048，4×4 合图）→「拆出 15 个图标」（右下格为空），命名 `Image 331 1 001…015`，按原相对坐标排在合图右侧。 |
| 批量与副本 | 同批选中 `Image 331 1`、`Image 323 1`：331 成功拆 15 个并输出 15 个 128×128 副本（名称 `… 001 · 128`）；323 报「疑似白缝不足」，单项失败、未影响 331。 |
| 清理 | 验收后删除本次生成的 46 个图层（30 个散图 + 15 个副本 + 1 个白底抠图结果），原始素材保持 9 个。 |

未在这一轮验收中覆盖：真实托盘右键菜单点击（助手日志显示已常驻托盘、单测覆盖菜单与退出回调）、登录自启后的实际启动、助手异常退出/模型损坏、旋转或翻转图层的缩放换算。

## 抠图结果裁边（#58，2026-12-05）

「抠图」Tab 新增共用开关「裁掉多余透明边」，默认开启：按 `alpha > 10` 取内容包围盒裁切结果，关闭时保持抠图原图像素尺寸。裁切后结果按偏移贴回原相对位置；整张几乎全透明时退回原尺寸并在报告注明。

自动化：核心 43 项（新增 7 项包围盒/裁切用例）、插件 Node 78 项、浏览器 29 项（新增默认裁切与关闭两个用例、宿主转发 trim），助手 101 项。未在真实客户端验收。

## 点选去镂空（#70，2026-12-05）

- 工作树：`E:/MyFigma-worktrees/t70`，分支 `ticket/70`，基于 `integration-matting-69`。完成前执行 `git merge integration-matting-69` 并重跑下表全部命令。
- 变更范围：
  - `packages/image-matting`：`white-background.ts` 把环种子泛洪、距离场、收边、软边与反解抽成内部共用主体，新增 `cutoutWhiteBackgroundWithHoles`（额外点选种子按顺序判定 `filled`／`transparent`／`not-background`／`outside`）与对应类型；`cutoutWhiteBackground` 改为不传点的同一主体，逐字节行为不变。`index.ts` 导出新函数与类型。
  - 插件 `code.ts`：新增固定会话（节点、图片哈希、原图字节、页面版本）与主线程消息 `editor-open`／`editor-generate`／`editor-close`；打开时 `figma.ui.resize(720, 720)` 并记住尺寸/位置，成功、失败、取消、切页都恢复 360 × 624 与位置。生成时只开一个单项链批次（`mode: 'white-bg-holes'`），写回沿用结果列、`原图层名 白底抠图`、`myfigma.matting=result`、裁边偏移校验与 `applyResult` 的切页保护。点选坐标在主线程按原图尺寸与 512 个上限校验。
  - 插件 `ui.html`：单图缩略图可点、图角新增「点选去镂空」按钮；同一窗口内新增全屏大图视图（棋盘格 canvas、适应窗口、滚轮缩放、拖动平移、点击按原图坐标点选、撤销、取消、生成结果）。打开即调用核心显示白底抠图结果；预览不写画布，只有生成时把坐标交回主线程，再走原有解码 → 核心 → 裁边 → 编码。编辑期间收下选区变更、关掉大图后再上屏，不静默换图。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 50 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 85 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 31 | 0 | `npx playwright test` |
| `matting-helper` Python | 101（未改动，沿用 #57 记录） | 0 | 本票未修改助手代码与测试 |

用例数变化：核心 43 → 50（新增 7 项：无点选逐字节一致、点掉一个封闭白区的透明与内缘 α=88、未选白区与远处主体不变、厚主体只改内缘、多点顺序与重复点、非白底／已透明／原图外、彩色样图基准一致）；插件 Node 78 → 85（新增 7 项：打开时放大并固定原图、选区变化时拒绝打开、同页改选后按原会话生成并写回、无点选基准路径、取消恢复窗口、编辑中切页拒绝晚到生成、非法坐标整次拒绝）；浏览器 29 → 31（新增打开大图点掉内洞并生成 5 × 5 结果、撤销／提示／取消／改选不换图两项）。

TDD 证据：核心首次以「缺少导出」红（3 项点选行为测试在暂时移除额外种子时全部红），补齐共用泛洪后转绿；主线程 7 项编辑会话测试在实现前红、实现后绿；浏览器 2 项在宿主消息协议补齐前红（首轮还修正了失败预期：内洞填充后内容包围盒是 5 × 5、内缘斜角 α=88，以及黑环最外列已被收边透明）。

未在真实 Figma 客户端验收：720 × 720 临时窗口在屏幕边缘的表现、深色底内缘观感、大图点选耗时与内存。窗口位置不再依赖 `getPosition`／`reposition`（#77 修复后只 resize），已由 2026-12-08 真机记录覆盖。

## 缩放平移后的精确点选（#71，2026-12-06）

- 工作树：`E:/MyFigma-worktrees/t71`，分支 `ticket/71`，基于 `integration-matting-69`（含 #70 合并提交）。
- 问题与修复：旧实现用 `left/top` 定位画布，浏览器布局取整导致大图缩放时指针下的原图坐标漂移；滚轮锚点又以舞台边框外沿为原点，未扣掉 1px 边框。改为 `transform: translate()` 保留小数偏移，缩放锚点以舞台内容盒为原点、按画布实际显示尺寸计算比例，点击仍按画布实际 `getBoundingClientRect()` 映射到原图像素。
- 浏览器回归新增两项：大图适应窗口、滚轮缩放前后同一整数屏幕点下的原图坐标不漂移、拖动 28 × 18px 只平移不误点、平移后点击命中指定洞；以及缩放平移后连续点掉两个洞、非底色与已透明点击不进入历史、撤销只恢复最近一次、生成 PNG 与最终预览在洞／保留白区／主体／外部背景上逐点一致、取消不写入。
- TDD 证据：先加「滚轮以指针为锚点」断言，旧实现在整数指针点上漂移 `0.2108` 原图像素而红；改用 transform 平移并按实际显示尺寸计算后为 `0.0000` 原图像素（断言阈值 `< 0.05`）转绿。第二项浏览器用例在补测试时直接通过，属于对 #70 已有行为的回归覆盖，没有为它改动生产代码。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 50 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 85 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 33 | 0 | `npx playwright test` |

## 点选去镂空：连续点选多个洞并支持撤销（#72，2026-12-07）

- 工作树：`E:/MyFigma-worktrees/t72`，分支 `ticket/72`，基于 `integration-matting-69`（含 #70 合并提交 `04e571e`）。完成前执行 `git merge integration-matting-69` 并重跑本表命令。
- 变更范围：
  - 新增 `src/editor-viewport.ts`：把大图编辑的视口几何抽成纯函数——`fitEditorScale`／`fitEditorViewport`／`clampEditorViewport`／`zoomEditorViewport`／`editorPixelAt`／`editorDragMoved` 与常量（最大适应 8 倍、最大缩放 32 倍、平移留 32px、拖动阈值 4px）；不碰 DOM、Canvas、Figma，也不做像素处理。
  - `build.mjs`：把该模块打成 IIFE 注入 `ui.html` 的新占位 `<!--__MATTING_VIEWPORT__-->`，并输出 `dist/viewport.mjs` 供 Node 测试共用同一份源码。
  - `ui.html`：删掉内联的适应／夹取／缩放／命中／阈值算法，改为调用 `MattingViewport`；缩放锚点按大图区域内容框坐标（扣掉 1px 边框）换算。视口行为不变，唯一修正是命中换算改为先乘后除：显示位置正好落在原图像素边界时，原来的 `116 / 200 × 50 = 28.999999999999996` 会被向下取整到前一像素。
  - 测试：新增 `tests/editor-viewport.test.cjs`（8 项纯函数用例）；`tests/browser/ui.spec.cjs` 新增 3 项浏览器用例——33 × 33 三腔样图打开即适应窗口、连续点掉两腔并撤销、生成按裁边规则输出且关闭裁边保持原尺寸；滚轮放大与拖动 60 × 30 后仍按显示矩形命中原图像素、拖动不误触；400 × 200 大图按比例缩小并居中。#70 的两个用例原样通过，未调整既有断言。
- 本票实际执行命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 50 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node（含 #72 视口纯函数 9 项） | 94 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器（含 #71 两项、#72 三项） | 36 | 0 | `npx playwright test` |

## 集成分支评审修复（#69／#70／#71／#72，2026-12-07）

- 工作区：`E:/MyFigma`，当前分支 `integration-matting-69`；按评审结果就近修复，不新开工作树。
- 修复范围：取消回执改为中性取消语义（`cancelled: true`，UI 不显示成功态）；点选提示去掉预览 alpha 预判，统一按核心 `filled`／`transparent`／`not-background`／`outside` 判定；合并重复的算法守卫与文案常量；清理核心对已声明类型的多余防御；整理本文与 README 的票节、列表与矛盾数字。
- 界面设计与改动遵循 `frontend-design` 技能（#70 验收项要求）。
- 真实 Figma 客户端验收**按用户要求暂停**（用户正在使用画布），不代表已通过。后来的 #77 真机排查确认 `reposition` 会跳位，现已移除该调用。
- 以下属于实现取舍，规格未逐条要求，记录后**不因此删除功能**：视口换算抽成 `src/editor-viewport.ts` 纯函数模块；`window resize` 时重新适应窗口；开始新抠图时关闭大图编辑会话；`EDITOR_MAX_HOLES = 512` 的防护性上限。
- TDD 证据：先在主线程取消用例断言 `ok: false` 与 `cancelled: true`，旧实现回执 `ok: true` 而红；浏览器新增「内缘已归零的黑环像素点击」断言，旧实现因预览 `alpha === 0` 预判误报「已经是透明区域」而红；新增取消回执中性样式用例，旧实现按 `ok`／`error` 二选一而红。修复后三处转绿。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 50 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 94 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 37 | 0 | `npx playwright test` |

## 真实 Figma 客户端验收（#69／#70／#71／#72，2026-12-07）

- 客户端：Figma 桌面端 126.10.7（Electron 43.7.9 / Chrome 150），调试端口 9222 仅监听回环。
- 文件：用户授权的「起床战争」（文件 key 以链接核对），当前页「测试页面」（`6170:3144`）。
- 构建：`main` 分支 `3d1efd3` 上的插件产物（`dist/code-v1.js`、`dist/ui-v1.html`），在客户端重新运行开发插件加载。
- 样本：320 × 320 白底圆环（深色环体，内孔半径 70 为真镂空，环体上两个小白圆可点掉，另有一个应保留的白方块），由 Figwright 导入帧 `#69 点选去镂空验收`（`6204:231`）内的图层 `6204:232`。
- 驱动：Playwright 通过 CDP 连接客户端，操作真实插件面板（不是桥接或替身）；像素证据用 Figwright 导出原始 IMAGE 填充字节后本地比对。

实际结果：

| 验收项 | 观察到的结果 |
| --- | --- |
| 入口与临时放大 | 点单图缩略图后面板从 360 × 624 变为 720 × 720，编辑器出现；标题为抠图原图名，meta 为「抠图原图 320 × 320」 |
| 打开即白底抠图结果 | 画布按可用区域适应为 610 × 610（约 1.906 倍）；外部背景 alpha 0，内孔与环体 255 |
| 点掉真镂空 | 点内孔中心后提示「已点掉第 1 处镂空。」，该处 alpha 由 255 变 0，保留白方块与环体仍为 255 |
| 连续点第二个洞 | 环体左小白圆同法变透明，提示「已点掉第 2 处镂空。」，保留白方块不变 |
| 已透明提示 | 点外部背景提示「这里已经是透明区域，没有改动。」，图未变 |
| 非白底提示 | 点深色环体提示「这里不是白底（与背景色差超过现有容差），没有改动。」，该像素仍 255 |
| 撤销 | 两次撤销依次提示「已撤销最近一处，还剩 1 处。」「已撤销全部点选，回到白底抠图结果。」，被撤销的洞恢复 alpha 255 |
| 缩放平移 | 滚轮把画布从 610 × 610 放大到 957 × 957；拖动 40 × 20 只平移（撤销按钮仍为禁用，说明未产生点选），平移后按原图像素点选仍精确命中内孔 |
| 生成结果 | 面板回到 360 × 624、编辑器关闭；生成图层 `#69 甜甜圈样图 白底抠图`（`6204:233`），239 × 239、位于原图右上方（`x=401, y=41`），按裁边规则去掉四周透明 |
| 结果像素 | 导出填充字节核对：内孔 (160,160) alpha 0；保留白方块 (158,248)、两个未点小白圆、环体 (160,60) 均 255 且 RGB (38,42,52) 与源图一致；alpha 只出现 0、255 与软边 212／88 两档（共 1080 个半透明像素） |
| 原图未改 | 抠图原图填充字节与导入的样图 SHA-1 完全一致（`3e0916…`），尺寸仍 320 × 320 |
| 取消 | 重开编辑器点掉一个洞后取消：面板回到 360 × 624、编辑器关闭，节点搜索未出现新的结果图层（仍只有 `6204:233`） |
| 深色底内缘观感 | 把导出的结果叠到 (18,20,26) 深色底上查看：内缘平滑、无白色残留圈，环体边缘无可见白边 |

本轮未覆盖的真实场景（#77 之后已改为只 resize）：2048 × 2048 大图每次点选的重算耗时与内存峰值；触控板缩放与拖动跟手体感；连续多次生成同一张图的结果列追加；切页发生在生成途中的极端时序。测试节点 `6204:231`／`6204:232`／`6204:233` 保留供复查，可按需删除。

## 白底抠图：1px 导出边框导致扣不干净、裁边失效（缺陷修复，2026-12-07）

- 现象（真实客户端「测试页面」）：`image 1` 勾选裁切多余透明边后结果仍是 1280 × 720；`image 2` 抠完几乎和原图一样。
- 复现循环：用 Figwright 导出两张原图的 IMAGE 填充字节，写成本地 RGBA 小样，直接调核心 `cutoutWhiteBackground`（约 0.2 秒、确定性）。
  - 修复前：`image1` 背景估计 {239,240,239}、透明 24.47%、裁切 1280 × 720@(0,0)；`image2` 背景估计 {224,224,224}、透明 0.65%、裁切 1280 × 720@(0,0)。
  - 最小化：把最外 1px 裁掉再跑同一函数 → `image1` {253,253,254} / 裁切 1100 × 685@(89,5)；`image2` {253,253,252} / 透明 65.74% / 裁切 1126 × 588@(85,64)。唯一的承载元素是最外 1px 深色边框。
- 根因：背景估计只看最外 3px 环，1px 深色边框占环约三分之一，超过「丢最暗 25%」的修剪量，把估计拉暗（`image2` 到 224），白底像素随即超出容差 24、泛洪播不下种子；同时边框本身不透明又贴着画布边，内容包围盒永远是整幅画布，裁边因此不生效。
- 修复（方案 1）：
  - `estimateWhiteBackground`：去暗修剪后再按容差做两轮内点重估，压掉深色伪影带的影响。`isUniformWhiteBackground` 共用这条稳健均值，并把「每个环像素都在容差内」放宽为「至少 60% 的环像素在容差内」，避免把带 1px 边框的正常白底图误判成非白底。
  - 白底泛洪：最外 `WHITE_BG_ARTIFACT_RING = 1` 像素无条件按背景处理（与收边 1px 的既有判据一致），深色边框不再留下、裁边恢复生效。
  - 兜底：白底抠图排除最外 2px 后仍透明不足 1% 时该项失败并提示「四边看不出可识别的白底…请确认图片是纯白底，或改用「智能抠图」」，不再静默产出与原图差不多的结果。
- TDD 证据：先加 3 项核心用例（1px 深色边框的估计、边框透明与裁切、均匀白底判定）与 1 项浏览器用例，均先红；实现后转绿。既有「背景估计」用例期望按新规则改为内点重估后的纯环色，「软边」「颜色反解」用例的期望值按「最外 1px 强制背景」重新计算，未放宽断言。
- 修复后在真实客户端重跑：`image 1` → `image 1 白底抠图` 1100 × 685（`6204:247`），`image 2` → `image 2 白底抠图` 1126 × 588（`6204:248`）；导出填充字节核对：四角与边中点 alpha 全为 0，`image 1` 透明 7.6%、`image 2` 透明 52.5%，叠到 (18,20,26) 深色底上内缘干净、无边框残留。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 53 | 0 | `npm run build`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 94 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 38 | 0 | `npx playwright test` |

## 图标拆分：单个大图标被误判「疑似白缝不足」（缺陷修复，2026-12-07）

- 现象（真实客户端「测试页面」）：`image 1`（1280 × 720 的对话框底板）用图标拆分直接报「疑似白缝不足」，未输出任何图标。
- 复现循环：`node split-min.mjs`（约 0.1 秒、确定性），用真实图字节与一个最小合成样本跑「白底抠图 → `segmentIconMontage` → 插件判据」。
  - 修复前：`image 1` 拆出 1 块 1100 × 685；合成「单个 400 × 120 大面板」拆出 1 块 398 × 118，两者都落入「1 块且任一边 > 300」→ 失败；对照「单个 240 × 120 小面板」正常输出 1 个图标。
  - 证明与上一轮边框缺陷无关：手工把最外 1px 裁掉（最理想输入）后仍拆出 1 块 1100 × 685；同样带边框的 `image 2` 拆出 4 块并成功。
- 根因：判据只有「拆出 1 块且任一边 > `ICON_SPLIT_MIN_EDGE`(300)」→ 按白缝不足失败，用尺寸区分不了「一个大图标」和「多图标粘连」。
- 修复（方案 A）：只有拆出 0 块才失败；单块超过 300px 照常输出这 1 个图标，回执带 `singleBlock: true`，主线程在通知与逐项结果里追加「只拆出 1 个图标…如果合图里有多个图标，请先补白缝再重试」，UI 状态同样说明尺寸与阈值。
- TDD 证据：先改浏览器用例（单块 420 × 160 应输出 1 个图标并带 `singleBlock` 回执；全透明合图仍失败），再补主线程用例（成功建 1 层且提示含「只拆出 1 个图标」「补白缝」），均先红后绿。
- 修复后在真实客户端重跑：`image 1` → `image 1 001`（`6204:260`，1100 × 685，位于合图右侧 + 40 加图内偏移），填充字节与同图的「白底抠图」结果一致（同一 imageHash `310a32f7…`）；状态与通知都带「只拆出 1 个图标」。
- 本票实际执行的命令与结果：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 53 | 0 | `npm run build`、`node --test tests/*.test.mjs` |
| `image-matting-plugin` Node | 95 | 0 | `npm run typecheck`、`npm run build`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 39 | 0 | `npx playwright test` |

## 手动裁切（#74／#75／#76，2026-12-08）

- 分支：`feat/image-matting-crop`（集成分支），未推送、未合入 `main`。
- 先写的失败用例：核心 `crop.test.mjs`（保留区尺寸／偏移／全透明保留区／非法边距）、`crop-margins.test.cjs`（取整夹取／命中边／指针换算）、主线程 `plugin.test.cjs`（裁切模式透传、回贴、非法参数、多选、过期结果）、浏览器 `ui.spec.cjs`（输入边距、拖线、最大倍率线宽、保留原尺寸）；实现前均先红，补实现后转绿。
- 本机实际执行（`npm test`，含 `npm run build` 与 `npm run typecheck`）：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 57 | 0 | `npm test`（`tsc` + `node --test tests/*.test.mjs`） |
| `image-matting-plugin` Node | 110 | 0 | `node --test tests/*.test.cjs`（含主线程、裁切几何、视口、助手、manifest） |
| `image-matting-plugin` 浏览器 | 43 | 0 | `npx playwright test`（含 4 项裁切用例） |

- 浏览器用例覆盖：无选区禁用；四边输入与换图重置；生成 2 × 2 保留区 PNG；拖线吸附整数像素；最大倍率下线宽 ≤1.5 CSS px、线心落在像素边界；空格拖动只平移；保留原尺寸 4 × 3 的框外 Alpha 为 0。
- 未验证：真实 Figma 客户端、深浅主题遮罩对比度、触控板手势、超大图耗时与真实窗口层级；见 README「未验证项与遗留风险」。

## 抠图工具条（#78，2026-12-08）

- 分支：`feat/matting-78`（工作树 `E:/MyFigma-worktrees/78`，入口提交 `15d6a4d`，基于 `integration-matting-77`），未推送。
- 先写的失败用例（实现前均先红）：
  - 浏览器 `tests/browser/ui.spec.cjs` 新增 7 项：默认收起与箭头开合、快捷白底、快捷拆分、运行中改选 B、失败详情、部分失败摘要、键盘与 ARIA。实现前 5 项报「找不到 toolbar／展开设置」等断言失败；另外 2 项在补齐收起逻辑前同样不可达。截图与错误上下文见 Playwright 的 `test-results/`（未入库）。
  - Node `tests/plugin.test.cjs`：既有「面板打开尺寸」用例改为断言 360 × 72 后先红；新增「展开与收起只改尺寸且不调用 reposition」「没有窗口位置能力也能换尺寸」「大图编辑期间忽略开合」3 项先红。
  - 既有浏览器用例按票面要求统一由共享 helper `openPanel(page, origin, options)` 在需要完整面板时先点最右箭头展开（`collapsed: true` 专门验证收起），未删除任何旧断言；面板容纳用例因顶部工具条占用 72 px，改为断言「溢出不超过工具条高度 + 窗口尺寸不变 + 状态区仍可见」。
- 本机实际执行（`cd tools/figma-tools/image-matting-plugin && npm test`，含 build 与 typecheck）：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `packages/image-matting` 核心 | 57 | 0 | `tsc` + `node --test tests/*.test.mjs`（算法未改，仅回归） |
| `image-matting-plugin` Node | 113 | 0 | `node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 50 | 0 | `npx playwright test` |

- 浏览器覆盖（#78）：默认只显示工具条且完整面板不在可访问树；白底抠图／图标拆分／裁切的 `title` 与 `aria-label`、悬停与聚焦显示名称；无选区时两个执行入口禁用而裁切可用；箭头只发 `panel-expand`／`panel-collapse`、不发 `start`，开合后保留 Tab 与拆分方式；裁切入口只展开并选中裁切 Tab、不进入大图；快捷白底只发一次 `mode: 'white-bg'`、运行中禁用、完成摘要「完成 1 张」且不展开、再次点击已高亮入口仍执行；快捷拆分沿用 `splitMode: 'auto'` 并给摘要；运行中改选 B 图不自动执行也不排队，结束后按 B 的 id 恢复并提交；单张失败与「完成 1 张 · 失败 1 张」的部分失败都保留「查看详情」，点开才展开面板；键盘 Tab 顺序、焦点可见与 `aria-expanded`；浅／深主题 token 覆盖工具条；运行中开合不丢「正在处理…」。
- Node 覆盖（#78）：`showUI` 初始为 360 × 72；`panel-expand`／`panel-collapse` 只调用一次 resize 且全程不调用 reposition，不产生 `process`、不建图层；宿主没有位置能力时仍换尺寸；大图编辑期间忽略开合，退出按进入前的视图恢复完整面板。
- 已于 2026-12-08 真机补验（仅窗口位置）：真实窗口为 360 × 72，拖动到任意位置后展开／收起、执行与进出大图都不再移动窗口（见末尾「工具条跳位排查」）。仍未验证：屏幕边缘的极端尺寸、宿主拒绝 resize 的降级、名称区／悬停提示与旋转弧的观感、`prefers-reduced-motion`、连续开合的体感。

## 抠图方式菜单（#79，2026-12-08；已于 #83 移除）

- 该版曾在工具条提供分体按钮、方式菜单与「当前方式」偏好；#83 已整体删除分体按钮、菜单、`matting-mode-load/save` 偏好与主线程 `mode-menu-open/close` 协议，改为六工具直接执行。当前行为、测试与未验收项见「六工具平铺与方式菜单移除（#83）」及文末「代码评审修复（#82／#83／#84／#85）」。
- 本节原有的菜单加高、偏好保存与键盘菜单验收不再作为现行验收依据。

## 精简设置面板（#80，2026-12-08）

- 分支：`feat/matting-80`（工作树 `E:/MyFigma-worktrees/80`，基于 `integration-matting-77` 的 `d182245`，已含 #78 工具条；当时的方式菜单已在后续 #83 移除），未推送。
- 先写的失败用例（`tests/browser/ui.spec.cjs` 新增 6 项），红灯命令：把 `ui.html` 的本次改动 `git stash` 掉、`npm run build` 后重跑同一批用例，6 项全部失败（0 通过）；恢复改动并重新构建后 6 项全绿。红灯断言的落点：
  1. `展开默认最近使用的工具`——折叠前在面板里点回抠图、再用工具条跑一次拆分，展开后断言「图标拆分」被选中；基线实现只会保留上次视图，断言 `aria-selected` 为 `true` 时拿到 `false`。
  2. `工具切换是紧凑的图标分段控件`——断言每个 tab 内有一个 `<svg>`、高度 ≤ 32 px；基线只有文字 Tab，`toHaveCount(1)` 拿到 0。
  3. `批次失败只在首屏留计数与一句摘要`——基线没有 `#batch-summary-line`、`#batch-detail-open`、`#batch-details`、`#selection-details`，定位与断言均超时。
  4. `工具条失败详情打开面板后直接定位到批次明细`——基线点「查看详情」只展开面板，`#batch-list` 仍隐藏、不会获得焦点。
  5. `助手异常只影响依赖它的路径`——基线在无配对时直接展开助手卡片（`#helper-token` 可见）且没有 `#helper-recovery`；断言「平时收起 + 恢复入口出现」失败。
  6. `360 × 624 首屏（全部收起）`——基线没有三个折叠容器（`#selection-details`、`#batch-details`、`#helper-recovery`），`toHaveCount(1)` 失败。
- 既有用例只做了「只增不删」的最小调整：`助手离线时自动模式的白底合图仍可拆分…` 补两条断言（白底拆分成功时没有恢复入口；智能模型失败时出现「打开本机助手」），其余 62 项浏览器用例与 119 项 Node 用例未改断言、未删覆盖。新增用例里「每屏唯一 primary」按既有 #54 决定断言：抠图页三种方式保持平级、不新增 primary，拆分／裁切各一个 primary。
- 本机实际执行（`cd tools/figma-tools/image-matting-plugin && npm test`，含 `npm run build`、`npm run typecheck` 与 Playwright）：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `image-matting-plugin` Node | 119 | 0 | `node --test tests/*.test.cjs`（主线程、裁切几何、视口、助手、manifest，未改） |
| `image-matting-plugin` 浏览器 | 68 | 0 | `npx playwright test`（既有 62 项 + #80 新增 6 项） |

- 浏览器覆盖（#80）：展开默认最近工具（无记录为抠图；面板内切回抠图后快捷拆分，再展开为拆分；手动点裁切后收起再展开仍为裁切）；工具切换是图标＋名称的紧凑控件、只换视图不发 `start`；批次失败首屏只有计数与一句摘要、`#batch-list` 与逐项原因隐藏、点「查看详情」后展开并出现失败行；工具条失败详情展开面板后 `#batch-list` 可见、含原因且获得焦点；助手离线时点智能抠图出现恢复入口而不展开助手卡片，点「打开本机助手」后令牌输入与「忘记配对」可见、手动配对后白底抠图仍能提交；多选摘要压缩为「共 N 个对象」＋一句跳过说明，逐项原因在「跳过的对象」里；360 × 624 全部收起时无横向/纵向滚动、`#status` 完整可见、`#preview-wrap` 与「点选去镂空」入口仍在。
- 未验证（真实 Figma 客户端）：紧凑工具切换的图标清晰度与点击热区、深浅主题下的分段控件选中态、三条折叠行同时出现时的视觉密度、首屏「不用滚动」在真实窗口里的表现、恢复入口与 `#status` 在屏幕阅读器里的播报顺序、「收起→快捷执行→再展开」的真实手感都未实测。真实验收前只声称构建产物在 Chromium iframe 里通过。
- 给 #81 的接缝：`#quick-crop` 仍只发 `panel-expand` 并选中裁切 Tab，`#crop-stage` 与 `cropState` 的边距、草稿、输出语义未改；大图改造只需替换点击裁切入口后的展示层。

## 大图裁切（#81，2026-12-08）

- 分支：`feat/matting-81`（工作树 `E:/MyFigma-worktrees/81`，基于 `integration-matting-77` 的 `b74c3eb`，已含 #78 工具条与 #80 精简面板；当时的 #79 方式菜单已在后续 #83 移除），未推送。
- 先写的失败用例（实现前均先红；红灯命令：把本次的 `ui.html` 与 `code.ts` 改动 `git stash push` 掉、`npm run build` 后重跑同一批用例）：
  - 浏览器 `tests/browser/ui.spec.cjs` 新增 6 项：无效选区原地提示、有效单图进入大图、大图内的输入／拖线／缩放平移与两种输出、收起与草稿恢复、大图内快捷回切、从面板裁切 Tab 进入与退出。宿主替身补齐 `crop-open`／`crop-close`／`crop-generate` 与 `crop-ready`／`crop-closed`／`process`／`done`／`batch-done` 回执，并在进入大图时把两层 iframe 从 360 × 624 改成 720 × 720（退出按视图回退）以模拟主线程 resize；这 6 项在基线上全部失败（0 通过），红灯落点是找不到 `#crop-view`／`#crop-view-name`／`放大裁切`，以及 `#quick-status` 没有原地提示、`window.cropOpens` 为空。
  - Node `tests/plugin.test.cjs` 新增 10 项：`crop-open` 固定图片与放大窗口、无效选区不建会话、生成按会话图层写回且留在大图、收起不写图层并恢复尺寸位置、从面板进入退出回面板／`toQuick` 回工具条、切页作废会话与晚到生成、token 不匹配拒绝、非法边距不拆会话、源图被替换作废会话、处理中不开会话且新任务先收起会话。基线 10 项全部失败（`crop-ready`／`crop-closed`／`crop-generate-failed` 不存在）。
  - 既有用例按本票新语义改写 1 处、未删除覆盖：`#78`「启动默认收起…」中原来断言「裁切入口只展开并切到裁切 Tab」的段落改为「无效选区时留在工具条原地提示、`#crop-view` 隐藏、不发 `crop-open` 与 `start`」。`#80`「展开默认最近使用的工具」仍点面板里的裁切 Tab，未改。
- 本机实际执行（`cd tools/figma-tools/image-matting-plugin && npm test`，含 `npm run build`、`npm run typecheck` 与 Playwright）：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `image-matting-plugin` Node | 124 | 0 | `node --test tests/*.test.cjs`（主线程、裁切几何、视口、助手、manifest） |
| `image-matting-plugin` 浏览器 | 74 | 0 | `npx playwright test`（既有 68 项 + #81 新增 6 项） |

- 浏览器覆盖（#81）：空选区／多选／容器点裁切只改 `#quick-status`，面板不展开、`window.cropOpens` 为空；有效单图发 `crop-open`，进入 720 × 720 的 `#crop-view` 并显示 `光效底图` 与「源图 2 × 2 · 图层 472 × 606」，进入即适应窗口居中、只读不提交；40 × 20 样图里四边输入与拖线只改预览、左边距线心落在第 2／3 列之间且线宽 ≤1.5 CSS px、指针锚放大后线仍在同一像素边界、空格拖动只平移且边距不变，生成走 `crop-generate`（不是 `start`）得到 37 × 19、偏移 3／1 的保留区 PNG，再开「保留原尺寸」得到 40 × 20 且框外 Alpha 为 0，两次生成后都留在 `#crop-view` 且保留区、生成按钮保持可用、`cropCloses` 仍为空；收起后 `#crop-view` 隐藏、回工具条（`innerHeight` 72）、`cropCloses` 记到 `toQuick: false`、没有生成与 `start`，再开同图恢复四边 4／2、保留原尺寸勾选、缩放文本与画布相对舞台的位移，换成另一图片哈希（草稿键变化）后四边与开关重置、缩放回到 `8×`，页版本变化同样重置；大图里改选 B 图不会换会话图，点抠图主区／图标拆分都先发 `crop-close`（`toQuick: true`）再按 B 图发 `start`／拆分、`crop-generate` 为空、`startMessages` 里没有 `crop`、最近工具照常记录且主按钮保持选中；面板裁切 Tab 的「放大裁切」进入后 `#panel-body` 为 inert、`#crop-stage` 只有一份且在大图里，收起回面板裁切 Tab、inert 复位，面板裁切仍能输入边距并走原来的 `start` + `crop`。
- Node 覆盖（#81）：`crop-open` 回 `crop-ready`（token、源图、字节、`0:page-0:source-0:image-0` 的草稿键、`view: 'quick'`）、窗口只 resize 到 720 × 720、不调用 reposition；多选／选区已变化／空选区不建会话也不 resize；同页改选后生成仍用会话节点并沿用结果列（`632 + 100`／`80 + 50`）、名称 `按钮底图 裁切` 与 `myfigma.matting=result`，生成后不关会话也不恢复小窗；收起回 360 × 72、`cancelled: true`、不产生 `process`／图层；从面板进入 `view: 'panel'` 且退出回 360 × 624，`toQuick` 回 360 × 72；切页后恢复小窗、`crop-closed` 带页面说明、晚到生成回 `crop-generate-failed` 且不派发像素处理；token 不匹配同样拒绝；非法边距报错但会话保留、改正后可生成；源图填充变化时作废会话并回小窗；正在处理时 `crop-open` 失败且不 resize，开始新任务时先收起会话（`cancelled: true`）再跑新任务且没有 `crop` 批次。
- 未验证（真实 Figma 客户端）：真实窗口层级与工具条／`#crop-view` 的布局、720 × 720 在屏幕边缘是否被截断（普通位置的锚点已于 2026-12-08 真机补验：放大／收回都不移动窗口）、最大倍率下线心与像素缝隙的目测对齐、触控板缩放与空格拖动跟手体感、超大图（4096 × 4096）在大图里的渲染与裁切耗时、深浅主题下的遮罩对比度与 `#crop-view-status` 可读性，以及一次真实写回后的结果位置观感；草稿恢复只在浏览器内存内验证。浏览器宿主的 720 × 720 是把两层 iframe 直接改尺寸，不能替代真实 `figma.ui.resize`。

## 评审修复（#77，2026-12-08；菜单部分已被 #83 移除）

- 仍有效的结论：所有窗口几何只调用 `figma.ui.resize`，绝不调用 `reposition`；工具条执行入口用 `aria-disabled` 而不是原生 `disabled`，无选区时仍可悬停／聚焦读名称；从工具条进入大图裁切记为最近工具；大图生成期间入口保持不可用，结束后按最新选区恢复。
- 当时的方式菜单、方式偏好与 `mode-menu-open/close` 验收已在 #83 删除，不再作为现行依据；当前六工具行为见 #83 与本文件末尾的评审修复记录。

## 未验证项

- **#78 工具条真实客户端未验收**：详见上一节；浏览器宿主固定 624 高，不能证明真实收起尺寸、窗口锚点、边缘避让、悬停／聚焦提示与动效观感。
- **#79 方式菜单已被 #83 移除**：不再作为现行功能或未验收项；只保留 2026-12-08「窗口不跳位」的既有结论。
- **#81 大图裁切真实客户端**：2026-12-08 已补验普通位置进入／退出时窗口不移动；仍未覆盖真实窗口层级、屏幕边缘避让、最大倍率目测对线、触控板手势与超大图耗时。
- **#80 精简设置面板真实客户端未验收**：详见上一节；浏览器固定 360 × 624 的宿主 iframe，不能证明真实窗口里的首屏密度、紧凑工具切换的观感、恢复入口与折叠行的播报顺序，「收起→快捷执行→再展开」时的入口位移已于 2026-12-08 真机补验不移动。
- **点选去镂空真实客户端的剩余缺口（#70／#71／#72）**：2026-12-07 已在真实客户端完成主流程验收（见上一节）；仍未核对 2048 × 2048 大图每次点选的重算耗时与内存峰值、触控板缩放与拖动跟手体感、连续多次生成的结果列追加，以及生成途中切页的极端时序。
- **#55／#56 图标拆分真实客户端未验收**：只验证了构建产物的消息协议、按钮状态与 Chromium 内的真实像素处理；Figma 画布上多张合图的结果块位置、副本网格与散图的对齐观感、透明边缘观感、大合图的耗时与内存、真实选区点击顺序均未核对。
- **#55 失败判定是启发式**：只有「拆出 0 个」才按疑似白缝不足失败；「只拆出 1 个且任一边 > 300 px」改为照常输出并提示「只拆出 1 个图标」。1 px 白缝不切分，此时会把多个图标当 1 块输出，需要看提示核对；2% 以下的连通残片会被视为可切分并可能留在散图外接框里。
- **#55／#56 均匀白底判定未在真实素材统计**：只检查最外 3px 环并丢弃最暗 25%，阈值 223/24；图标或阴影贴边、渐变底可能被判为非均匀白底。自动模式下这类合图会转去调用智能模型（助手离线时该项失败并提示启动助手），不会静默按白底抠图。
- **#56 智能模型拆分路径未接真实助手**：只验证了助手离线时的失败提示与 `/v1/matting` 分支；真实 ISNet/chroma 对非白底合图的抠图质量、模型缺失、返回尺寸不一致的失败路径未在真实助手与真实 Figma 中核对。
- **#56 统一尺寸副本与旧版不是位级一致**：核心用 TS 的 Lanczos3 逐通道重采样与 4 倍超采样形状蒙版，规则与 `icon_export.crop_icon` 相同，但边界处理与整数取整可能和 Pillow 有 ≤1–2 LSB 差异；形状只有规格要求的方形／圆形／圆角（`original` 原比例分支已删除）。副本在 Figma 中的实际渲染与缩放观感未核对。
- **#56 结果块避让范围**：只避免同批结果块之间、以及已有 `icon`／`icon-tile` 结果之间的重叠；不回避用户自建图层或其它相邻合图，合图彼此相邻时结果可能盖住旁边的合图或无关内容（与 #55／#48 的既有边界一致）。
- **#54 白底抠图真实客户端未验收**：只验证了构建产物的消息协议、按钮状态与 Chromium 内的真实像素处理；Figma 画布上透明边缘的观感、内部白色在真实图标上的保留、暗底／渐变底／彩色底的误判均未在真实客户端核对。
- **#54 算法一致性范围有限**：6 组小样逐字节一致，不等于 `icon-cutout` 黄金语料的完整回归；本包不保留其手动模式、去污染开关与置信度报告。
- **#54 白底抠图只有粗粒度拒识**：排除最外 2px 后透明不足 1% 时失败并提示改用智能抠图；介于 1% 与真实白底之间的误判没有质量评分，效果仍由设计者判断。
- **#57 自动认领未在真实 Figma 客户端验收**：浏览器回归只验证了构建产物在伪造宿主中的认领流程与请求形态；真实客户端插件 iframe 的 `Origin: null` 与 `User-Agent`（是否含 `Figma/`）能否满足认领条件未实测。本轮已按 iframe 不透明来源允许 `Origin: null`；若不满足，面板回退手动配对，不影响智能抠图。
- **#57 登录自启未写入真实启动文件夹**：只在临时目录验证了真实 `.lnk` 的创建／覆盖／删除，目标为 `pythonw.exe` + `-m myfigma_matting --tray`；未在真实 `%APPDATA%\...\Startup` 安装，也未实测登录 Windows 后是否静默进入托盘、换 Python 解释器后的失效表现。
- **#53 真实客户端未验收**：本轮只验证构建产物在 420 × 700 Chromium iframe 中的行为；未在真实 Figma 客户端重新导入插件核对 420 × 700 打开、Tab 切换与配色渲染。键盘方向键切换 Tab 已实现，但只有人工交互路径，没有自动化断言。
- **固定深色主题**：面板未使用 Figma 主题变量，客户端切到浅色主题时仍是深色面板（票面允许深色方案，但未在真实客户端核对对比度）。

- **真实 Windows Figma 桌面端**：2026-12-04 已完成一次桌面端验收（见上一节）；未覆盖切页瞬间正在写入的极端时序、超大批次与真实选区顺序差异。
- **插件 UI 与真实助手的故障态**：已连通真实助手跑通智能抠图；助手异常退出、模型损坏、端口被占用等故障态的面板表现未实测。
- **旧版本结果不参与避让**：本次改为只认 `myfigma.matting=result` 私有标记；修复前生成、没有标记的抠图结果不会被识别，重试时可能与其重叠。真实客户端中标记写入／读取未实测。
- **批量规模、真实选区顺序、`currentpagechange` 时机、大图传输内存峰值**均未在真实客户端实测。
- **未运行 ArtistToolkit Rust 的 291 条录制用例**，不能声称与 Rust 内核全量位级一致。
- 未验证浏览器 ICC/sRGB 色彩转换对抠图原图字节的影响。


## 工具条跳位排查与修复（#77／#78／#79／#81，2026-12-08）

真实客户端（Figma 126.10.7）复现：把插件窗口拖到任意位置后，展开／收起、执行或进出大图，窗口都会瞬间跳到左下角固定位置（y = 977），偶尔还会跳到其他坐标。当时的方式菜单也会触发同一问题，该菜单已在 #83 删除。

**反馈回路**：用 CDP 连接客户端，逐帧记录插件 iframe 的屏幕矩形；同时临时在宿主记录 `getPosition → resize → reposition`（标记 `[DEBUG-a4f2]`，已删除）。记录显示：

- `figma.ui.resize` 前后位置不变（例如 `getPosition` 都是 `(838, 308)`，iframe 也停在 `(838, 348)`）。
- 调用 `figma.ui.reposition(838, 308)` 后，`getPosition` 变成 `(-232, 2675)`，实际窗口被夹到 `(0, 977)`；差值正好等于当时画布的平移量（该文件 viewport 的 pan 约 `(-1097, 2557)`）。
- 结论：该客户端里 `reposition` 的入参坐标系与 `getPosition` 返回的 `windowSpace` 不一致，会把画布平移量叠加进去；数值越界后 Figma 把窗口夹回默认位置。每次开合都调用它，于是每次都跳。

**修复**：所有窗口几何只调用 `figma.ui.resize`，彻底不调用 `figma.ui.reposition`。真机复测：把窗口拖到 `(838, 348)` 后依次展开（360 × 624）、收起（360 × 72）、再次展开、进入裁切大图（720 × 720）并退出，iframe 左上角始终保持 `(838, 348)`，`getPosition` 事件也始终为 `(838, 308)`，没有任何 `reposition` 调用。当时的方式菜单加高已随后续 #83 删除。

**测试**：Node 宿主替身改为断言 `uiPositions.length === 0`（任何开合／菜单／大图都不得调用 reposition），并覆盖菜单只向下加高；浏览器用例改为断言菜单在触发按钮下方且用插件内部坐标检查不越界。

## 六工具平铺与方式菜单移除（#83，2026-12-08）

- **实现**：收起工具条改为一行平铺白底、特效、智能、镂空、图标拆分、裁切六个工具，各自直接执行；删除分体按钮、方式菜单、键盘菜单交互、`matting-mode-load/save` 偏好、`figma.clientStorage` 的“当前方式”与主线程 `mode-menu-open/close` 协议。最近工具只在本会话内用于淡高亮，重开不恢复。图标统一为 20 px 视觉、1.5 px 描边的 UI3 几何风格。
- **红/绿**：实现前六工具与无菜单用例先红（找不到六个入口、仍存在方式菜单节点与偏好消息）；实现后转绿。Node 移除菜单加高与偏好用例，新增「这些消息被忽略、几何仍只 resize」契约；插件 Node **124 通过 / 0 失败**，浏览器 **77 通过 / 0 失败**，`npm run typecheck` 通过，核心包 **57 通过**。
- **覆盖**：六工具各自只提交一次对应 `start`／`editor-open`／`crop-open`；点击不展开面板；无方式菜单 DOM、无方式偏好与窗口菜单加高消息；无选区只原地提示；悬停／聚焦名称、六图标可区分、最近高亮与再次执行；收起窗口高度只由开合改变。原 #79 的方式菜单、偏好与键盘用例改写为六工具语义。
- **未在真实 Figma 客户端验收**：六图标的辨识度与点击热区、「镂空」名称提示、深浅主题下的选中态、真实标题栏旁的一行布局、收起重开后的淡高亮是否完全清空，均只有 Chromium 宿主替身证据；需实机核对后再声称客户端通过。

## 常驻一行状态提示条（#84，2026-12-09）

- **分支与基线**：`feat/matting-84`（工作树 `E:/MyFigma-worktrees/84`），基于集成分支 `integration-matting-82` 的 `b7322b8`（已含 #83 六工具平铺）；提交前已把集成分支最新 tip 合并进本分支。未推送、未关闭 Issue。
- **实现**：把 `#quick-status`、失败入口与名称提示从 `#quick-bar` 内部移出。工具条压到 48 px，下方新增 24 px 固定高度的 `#quick-status-bar`（左右内缩 8 px、`--surface` 底色、圆角、轻分隔）；收起总高 72 px，展开仍为 360 × 624。状态文字单行省略、原位替换、`role="status"`，优先级为失败 > 处理中 > 最近一次结果 > 当前选区摘要；处理中显示「处理中 已处理/总数」，成功显示「完成 N 张」并补「跳过 N 张」，失败或部分失败显示失败张数与完成数。失败时唯一「详情」按钮展开面板并定位批次明细（多选）或底部失败说明（单张）。删除面板里的第二个「查看详情」按钮、`#quick-label` 盖住整条工具条的旧提示层与相关 JS；名称提示改由按钮自身的 `::before` + `data-hint` 显示。大图编辑与大图裁切仍使用各自原有状态行，`body:has(...)` 隐藏提示条避免重复。窗口几何仍只调用 `figma.ui.resize`，绝不 `reposition`。
- **TDD 红/绿**：
  - 先新增浏览器 3 项（`状态提示条常驻…`、`状态优先级…`、`展开面板中提示条…`）并更新 `QUICK_SIZE` 为 72。实现前运行 `npx playwright test -g "状态提示条|状态优先级|展开面板中提示条"`：3 项全部失败，红灯落点为找不到 `#quick-status-bar`、`#quick-status` 为空、展开面板里无提示条。
  - Node 先改 `tests/built-plugin.cjs` 的 `QUICK_SIZE` 并新增精确 72px 断言；实现前 `node --test tests/plugin.test.cjs` 失败于收起高度不是 72。
  - 实现后同两条命令转绿；最终插件 Node **124 通过 / 0 失败**，浏览器 **80 通过 / 0 失败**，`npm run typecheck` 通过，核心包 `packages/image-matting` **57 通过 / 0 失败**。
- **浏览器覆盖（#84）**：提示条父节点是 `body`、不在 `#quick-bar` 内；`#quick-bar` 48 px、`#quick-status-bar` 24 px、收起 `innerHeight` 72 px；空选区「未选择图片」、单选「已选中 1 张图片」、超长说明单行省略、处理中 `0/5` → `3/5`、成功「完成 4 张 · 跳过 1 张」、部分失败「完成 1 张 · 失败 1 张」等状态切换时工具条与提示条几何不变；失败覆盖处理中与结果、结果覆盖选区摘要、选区变化回摘要、成功文字 250 ms 后仍保留；失败时「详情」可见并展开面板、打开批次明细、焦点落在 `#batch-list`，无 `#batch-detail-open`；成功与纯跳过时详情隐藏、跳过不带 `.error`；展开面板内提示条仍可见且位于工具条与面板之间；浅／深主题下 `--surface` 底色与 danger 文字颜色正确、`role="status"`。另将旧 `#quick-label` 断言改为按钮 `::before` 的 `display`/`content` 检查。
- **既有用例改动（未删除失败／进度／助手覆盖）**：窗口尺寸断言改为精确 72（`QUICK_SIZE`），工具条高度单独断言 48；状态文案由「正在处理…」改为「处理中 0/1」；「查看详情」改为「详情」；面板批次用例改从 `#quick-details` 进入；重开插件的空摘要改为「未选择图片」；键盘顺序改为六个工具 → 开合箭头，无选区提示不再出现失败详情；工具条不再请求加高的用例改为在 72 px 内验证提示条完整可见。
- **未验证（真实 Figma 客户端）**：48 + 24 px 的真实窗口观感、提示条是否像独立窄条而不是输入框、真实字体下的单行省略位置、深浅主题对比度、失败详情点开后的滚动定位与焦点、屏幕阅读器对 `role="status"` 的播报节奏、拖动窗口后显示／替换／清除文字与开合是否完全不移动窗口。浏览器宿主只证明 DOM／ARIA／消息协议与计算样式，不能替代真实窗口截图。
- **给 #85 的接缝**：展开面板顶部被工具条 48 px + 提示条 24 px 占用，`#app-scroll` 可用高度相应缩短 24 px；面板新增内容或最近工具映射（#85）应继续放在可滚动的 `#app-scroll` 内，不要假设 624 − 48 的旧内容高度，也不要让新内容覆盖固定在底部的 `#status` 与 `#helper-recovery`。`#quick-status-bar`、`#quick-status`、`#quick-details` 与 `QUICK_BAR_HEIGHT`／`QUICK_STATUS_HEIGHT`／`QUICK_SIZE` 是本次公开的尺寸与状态接缝。

## 展开面板跟随最近工具（#85，2026-12-09）

- **分支与基线**：`feat/matting-85`（工作树 `E:/MyFigma-worktrees/85`），基于集成分支 `integration-matting-82` 的 `cdb018b`（已含 #83 六工具平铺与 #84 常驻状态提示条）；提交前已把集成分支最新 tip 合并进本分支。未推送、未关闭 Issue、未改父 Issue。
- **实现**：把「最近工具」收敛成 UI 内唯一一份六工具 id（`quick-white-bg`／`quick-effect`／`quick-smart`／`quick-hole`／`quick-split`／`quick-crop`），由顶部工具切换模块持有并公开 `select`／`note`／`recent`／`recentTab`；淡高亮与展开默认分组都读这一份。固定映射：任意抠图工具 → 抠图设置，图标拆分 → 拆分设置，裁切 → 裁切设置；无记录时展开显式落在抠图设置。工具条点击、面板内显式执行（白底／特效／智能／拆分）、面板「点选去镂空」与「放大裁切」都记入最近工具；面板页签点击只换视图，不再写记录。运行完成／失败与改选图片都不改写最近工具，重开插件从无记录开始。没有新增窗口消息或持久化偏好。
- **TDD 红/绿**：
  - 先新增 5 项浏览器用例（`展开面板跟随最近点过的工具…`、`面板内显式执行也记为本会话最近工具…`、`本会话无记录默认抠图…`、`72px 顶部占用下…`、`最近工具只改展开默认分组…`）。实现前 `npx playwright test -g "#85"` 中 3 项行为用例稳定红：页签点击后展开拿到 `aria-selected="false"`（最近记录被页签覆盖）、面板内执行拆分后 `#quick-split` 仍是 `aria-pressed="false"`、无记录时点过拆分页签再展开落在 `tab-split`。另外两项是 72 px 接缝与既有能力回归守卫，其几何断言在 #84 已满足，保留为回归覆盖。
  - 实现后 `npx playwright test -g "#85"` 5 项全绿；再跑整套时 #83「启动默认收起…」与 #80「展开默认最近工具…」按旧语义断言失败：前者的六个工具点击循环最后停在裁切、展开应落在裁切；后者手动点裁切页签不再制造记录。两处均按新六工具语义改写（前者改为断言落在裁切，后者改为页签不写记录 + 从工具条进入大图裁切后展开落在裁切），没有删除覆盖。
- **验证结果**：`cd tools/figma-tools/image-matting-plugin && npm test` → 插件 Node **124 通过 / 0 失败**，浏览器 **88 通过 / 0 失败**；`npm run typecheck` 通过。核心包 `packages/image-matting` **57 通过 / 0 失败**（本地未安装核心包依赖，使用插件目录的 TypeScript 构建 `dist` 后运行 `node --test tests/*.test.mjs`）。主线程规则与窗口几何协议未改，Node 接缝保持原样。
- **浏览器覆盖（#85）**：无记录展开为抠图且六工具无高亮；点拆分／裁切页签只换视图、不发 `start`／`editor-open`／`crop-open`、不改高亮；工具条点过拆分／裁切后展开分别落在拆分／裁切组，四个抠图工具（白底／特效／智能／镂空）都映射回抠图组；面板内显式执行拆分与白底也更新淡高亮并决定下次展开分组，结果卡片仍显示图标数；改选图片、运行完成与 `page.reload()` 都不恢复旧分组或高亮；72 px（48 工具条 + 24 提示条）占用下面板从 72 px 开始、窗口仍 360 × 624、根／body／`#app-scroll` 均无横向滚动，长批次明细只在 `#app-scroll` 内滚动，滚到底后 `#status` 与 `#helper-recovery` 仍在窗口内且恢复按钮可见；最近工具只改默认分组时，特效高级选项（去边强度、重建 Alpha）仍按面板设置提交，批次计数／「批次明细」仍可展开。
- **未验证（真实 Figma 客户端）**：真实窗口里「收起→快捷执行→展开」是否确实落在对应设置组、四个抠图工具连续切换时面板是否闪动、面板内执行后再次展开的连续手感、淡高亮在深浅主题下的辨识度都只有 Chromium 宿主证据；72 px 接缝仍只证明 DOM 几何与计算样式，真实字体与屏幕边缘的观感未实测。

## 代码评审修复（#82／#83／#84／#85，2026-12-09）

- **分支与基线**：主工作区 `E:/MyFigma`，分支 `integration-matting-82`，基线 `2e41c45`（已含 #83 六工具、#84 状态提示条与 #85 最近工具）。未推送、未关闭 Issue、未改父 Issue。
- **修复范围**：
  - 名称提示从越出按钮的 `::before` 改为工具条内部右侧名称区：首尾按钮名称完整可见、不越出窗口、不压住 24 px 状态提示条；鼠标移出／失焦清除，键盘聚焦显示。
  - 六个工具与开合箭头点击热区统一为 36 × 36，工具条仍为 48 px；360 px 宽下六个图标、名称区与箭头不横向溢出。
  - 六个图标根与内部所有描边元素统一 1.5 px，删除 0.8／1.2 细描边，层次只保留 opacity／fill。
  - 状态优先级改为失败 > 处理中 > 临时说明 > 最近结果 > 选区摘要；运行中被守卫拦下的说明不再顶掉「处理中 x/y」。
  - 最近工具只在真正提交任务或打开大图时记录；无选区、运行中、镂空无效、裁切无效不再改淡高亮或展开默认分组。
  - `batch-done` 只在 token 明确相等时收尾，`null` 或其它 token 一律忽略，不结束当前批次。
  - 合并 `QUICK_TOOLS.tab`／`TOOL_TABS`／`quickToolIdOf` 为单一映射；删除无读取的 `quick.finished`；更新已删菜单的注释与文档。
  - `#quick-status` 不再写原生 `title`；`#quick-details` 补 `aria-label="查看失败详情"`；Node 收起高度断言改为精确 72 px。
- **先写／改的失败用例**：
  - 浏览器新增 3 项：`工具条名称区与点击热区…`、`运行中点的工具不记为最近工具…`、`batch-done 只在 token 明确相等时收尾…`；并把 `启动默认收起…`、`无选区时点任一…`、`智能工具复用…`、`#85` 最近工具与映射用例改成「只有真正执行才记录」。
  - 图标用例补「根与所有元素 computed stroke-width 都是 1.5px」；状态提示条用例补无 `title` 与「详情」`aria-label`。
  - Node `tests/plugin.test.cjs` 把收起高度 70–76 px 区间改为精确 72 px。
- **红/绿证据**：把 `ui.html` 临时恢复到基线并重建后，运行 `npx playwright test -g "工具条名称区|运行中点的工具|batch-done 只在|六个图标同一套|无选区时点任一|智能工具复用|启动默认收起"` → **7 failed**，红灯落点分别是找不到 `#quick-name`、首尾提示不完整、图标仍有非 1.5 px 描边、被守卫拦下仍写淡高亮、运行中临时说明盖住「处理中 0/1」、`null` token 的 `batch-done` 把状态改成「完成 9 张」、守卫点击后展开默认分组被改写。恢复修复后的 `ui.html` 重建，同一批用例外全部转绿。
- **本机实际执行结果**：

| 范围 | 通过数 | 失败 | 命令 |
| --- | --- | --- | --- |
| `image-matting-plugin` Node | 124 | 0 | `npm run build`、`npm run typecheck`、`node --test tests/*.test.cjs` |
| `image-matting-plugin` 浏览器 | 88 | 0 | `npx playwright test` |
| `packages/image-matting` 核心 | 57 | 0 | 构建后 `node --test tests/*.test.mjs`（算法未改，仅回归） |

- **浏览器覆盖（本次）**：首尾工具与开合箭头的名称在 360 px 内完整可见、名称区落在工具条内且不压状态条、鼠标移出与失焦清空、键盘 Tab 后名称跟随焦点；六个工具与箭头的 `getBoundingClientRect()` 均 ≥ 36 × 36，工具条高度仍为 48 px，根／body／工具条无横向滚动；六个 SVG 根与所有子元素的 `strokeWidth` 均为 `1.5px`；运行中强行派发特效／镂空／裁切点击不提交任务、不改淡高亮、状态仍为「处理中 0/1」；无选区点击不写最近工具；智能未配对失败不写最近工具；`batch-done` 的 `null` token 与其它 token 都被忽略，只有当前 token 收尾；`#quick-status` 无原生 `title`，「详情」带 `aria-label`。
- **未验收（真实 Figma 客户端）**：本次六工具图标、名称区、36 × 36 热区、1.5 px 描边、提示条优先级与严格 token 均只有 Chromium 宿主证据，**没有**在真实 Figma 客户端验收。真实客户端只保留 2026-12-08 的既有结论：窗口拖到任意位置后，展开／收起与进出大图都不会移动窗口。真实字体下的名称区换行、屏幕边缘布局、深浅主题对比度、`prefers-reduced-motion` 与屏幕阅读器播报节奏仍未实测。
