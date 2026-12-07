# 本机智能抠图助手

「图片抠图」插件的智能抠图后端：默认手动启动，也可按需安装登录自启；只在本机回环 `127.0.0.1:38474` 提供抠图。插件把所选图片的**完整抠图原图字节**发过来，助手返回同像素尺寸的透明 PNG；图片不经过任何远端服务。

抠图策略按素材自动选择：

- 四边是均匀**白底或黑底**的图标、特效图、精灵图 → 按底色反解（与特效抠图同源），速度快、不会吃掉细描边，也不需要推理会话；
- 其余图片 → ISNet 模型 + 可选 PyMatting 精修（与 ArtistToolkit 默认流程一致）。

响应头 `X-Matting-Strategy` 会标明本次用了 `chroma` 还是 `isnet`，便于排查。

规格见[图片抠图规格 #47](https://github.com/leiyihai/MyFigma/issues/47)，本次实现范围为[本机 ISNet 智能抠图 #50](https://github.com/leiyihai/MyFigma/issues/50)。算法移植自 ArtistToolkit，来源与许可说明见 [myfigma_matting/matting_core.py](myfigma_matting/matting_core.py) 顶部注释及文末。

## 启动与退出

需要本机 Python（已安装 `rembg`、`pymatting`、`onnxruntime`、`scipy`、`numpy`、`Pillow`）。安装或更新依赖前先取得许可；本助手不自行安装任何东西。

- **日常启动**：双击 [start-matting-helper.vbs](start-matting-helper.vbs)，没有命令行窗口，只在 Windows 托盘常驻。需要将已装好抠图依赖的 Python 所在目录加入 PATH（其中应有 `pythonw.exe`）。
- **托盘右键**：「复制配对令牌」把当前令牌放进剪贴板，不弹窗口；「退出」关闭端口并结束进程。如果任务栏没看到图标，点右下角 `^` 查看隐藏图标。
- **排查故障**：先从托盘退出，再在本目录运行 `python -m myfigma_matting`。它会打印 `LISTEN 38474`、模型状态和令牌文件位置，但不会打印令牌；关闭该窗口或按 Ctrl+C 即退出。

托盘只用标准库 `ctypes` 调用 `Shell_NotifyIconW`；没有可交互桌面时会自动降级为无托盘，服务照常运行。`--no-tray` 可显式关闭托盘。登录自启是单独的可选命令，见下一节。

常用参数：

| 参数 | 作用 | 默认 |
| --- | --- | --- |
| `--port` | 监听端口 | `38474` |
| `--host` | 只允许 `127.0.0.1` / `localhost` | `127.0.0.1` |
| `--data-dir` | 数据目录（令牌所在） | `%LOCALAPPDATA%\MyFigmaMatting` |
| `--model` | ISNet ONNX 模型文件 | `~/.u2net/isnet-general-use.onnx` |
| `--tray` | 启动系统托盘常驻（登录自启显式带此参数） | Windows 默认开启 |
| `--no-tray` | 不创建托盘 | — |
| `--install-startup` | 为当前 Windows 用户安装登录自启 | — |
| `--uninstall-startup` | 卸载登录自启 | — |
| `--startup-dir` | 启动文件夹（主要供测试注入） | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` |
| `--help` | 显示说明 | — |

对应环境变量：`MYFIGMA_MATTING_PORT`、`MYFIGMA_MATTING_HOST`、`MYFIGMA_MATTING_DATA_DIR`、`MYFIGMA_MATTING_MODEL`；命令行优先。

## 登录自启（可选）

只覆盖 Windows 当前用户：在「启动」文件夹创建或删除**一个**快捷方式，指向**无控制台窗口的 `pythonw.exe`** + `-m myfigma_matting --tray`。

```bat
:: 启用：登录 Windows 后自动启动并静默进入托盘；重复执行幂等（覆盖同一个快捷方式）
python -m myfigma_matting --install-startup

:: 卸载：删除快捷方式，恢复为手动启动
python -m myfigma_matting --uninstall-startup
```

- 快捷方式位置：`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\MyFigma 智能抠图助手.lnk`。
- 只写这一个 `.lnk`：不写注册表 Run 键、不建 Windows 服务、不安装任何依赖；卸载就是删除快捷方式。
- 目标解释器优先同目录的 `pythonw.exe`（不弹控制台窗口）；找不到时才退回当前解释器。参数显式带 `--tray`，登录后静默常驻托盘。
- 重复安装不会产生重复项，始终指向同一个解释器与模块入口。
- 安装失败（例如找不到 PowerShell、权限不足）只影响自启，**不影响手动启动**；按提示直接运行 `python -m myfigma_matting` 即可。
- `--startup-dir` 可指向其它启动文件夹；自动化测试只在临时目录验证快捷方式，不触碰真实启动文件夹。
- 换 Python 解释器或移动助手目录后，请重新执行一次 `--install-startup`。

## 令牌配对

- 令牌是 32 字节随机 hex（64 位小写十六进制），保存在 `%LOCALAPPDATA%\MyFigmaMatting\token`。
- 首次启动生成并写入该文件；需要手动配对时，在托盘右键选择「复制配对令牌」，再粘贴到插件。也可手动打开令牌文件复制。**令牌只从令牌文件读取，不打印到控制台或日志**，也不要贴到聊天、Issue 或文档里。
- 插件打开时若没有已保存的配对，会通过 `POST /v1/claim` 自动认领并写入 `figma.clientStorage`；已有配对优先，不会重复认领。
- 认领失败（助手未启动、来源被拒、超时等）时面板回退到手动配对：打开令牌文件复制令牌粘贴即可，不弹错误对话框。
- 插件经主线程 `figma.clientStorage` 记住令牌，可随时「忘记」。
- 令牌文件损坏时助手会重新生成（旧配对随之失效，重新认领或复制即可）。

## 模型配置

默认 `~/.u2net/isnet-general-use.onnx`（与 rembg / ArtistToolkit 的缓存位置一致）。换位置：

```bat
python -m myfigma_matting --model D:\models\isnet-general-use.onnx
set MYFIGMA_MATTING_MODEL=D:\models\isnet-general-use.onnx
```

- **助手绝不下载模型**：文件缺失时健康检查返回 `missing-model` 并说明路径，插件提示手动放置。
- 只有 ISNet；首版不提供换模入口。
- 模型会话惰性创建并缓存：第一次抠图才加载（约 1–3 秒），之后复用；Windows 上优先 DirectML，失败自动回退 CPU。

## 接口契约（插件端按此实现）

| 项目 | 约定 |
| --- | --- |
| 监听 | 仅 `127.0.0.1:38474`（可配端口），不对外网开放 |
| 鉴权 | 业务接口要求 `Authorization: Bearer <64 位小写 hex>`；预检 `OPTIONS` 与 `POST /v1/claim` 免鉴权 |
| 来源 | `Host` 必须为 `localhost:<port>` / `127.0.0.1:<port>`；`Origin` 允许缺省、`null`、`https://www.figma.com` |
| 认领 | `POST /v1/claim` 要求与业务接口相同的来源规则（`Origin` 缺省、`null` 或 `https://www.figma.com`），另要求 `User-Agent` 含 `Figma/` |
| CORS | 回显精确 `Origin`，不返回 `*`，附 `Access-Control-Allow-Private-Network: true` |
| 体积 | 请求体 ≤ 32 MiB |

`GET /v1/health` → 200：

```json
{"protocol":1,"version":"1.0.0",
 "engine":{"state":"ready","model":"isnet","modelPath":"C:\\Users\\me\\.u2net\\isnet-general-use.onnx","message":""}}
```

`state` 取值：

- `ready`：模型文件存在且依赖可用；
- `missing-model`：模型文件不存在（`message` 说明路径，助手不会下载）；
- `unavailable`：依赖缺失或模型会话创建失败（`message` 说明原因）。

`POST /v1/matting`，`Content-Type: image/png` 或 `image/jpeg`，body 为整张抠图原图字节：

- 成功：`200 image/png`，同像素尺寸的透明 PNG；
- 已是透明背景（alpha<10 的像素占比 ≥5%）：`200 application/json`
  `{"status":"skipped","reason":"existing-alpha","message":"…"}`，不产出图片；
- 失败：`{"error":{"code":"…","message":"…"}}`，错误码：`unauthorized`(401)、`bad-request`(400)、`too-large`(413)、`unsupported-type`(415)、`model-missing`(409)、`processing-failed`(500)；另有 `forbidden`(403) 表示 Host/Origin 被拒、`method-not-allowed`(405)、`not-found`(404)。

`POST /v1/claim`（免 `Authorization`，仅本机 Figma 桌面客户端）：

- 仅当请求来自回环地址、`Host` 为 `localhost:<port>` / `127.0.0.1:<port>`、`Origin` 缺省、`null` 或 `https://www.figma.com`、且 `User-Agent` 含 `Figma/`（大小写不敏感）时，返回 `200 {"token":"<当前令牌>"}`；
- `null` 是 Figma 插件 iframe 这类不透明来源的浏览器行为；它与业务接口来源规则一致，否则真实客户端会恒 403；
- 其它情况（普通浏览器 UA、其它来源、非回环地址、错误 Host）一律 `403 forbidden`，响应体不含令牌；
- 认领只用于首次免手动配对；业务接口仍然只认 Bearer，认证与体积限制不变。
- 防护强度有限：本机其它进程本就能读令牌文件，认领主要挡住普通网页的跨站调用，不能替代 Bearer 令牌。

## 算法与默认值

沿用 ArtistToolkit 的智能抠图默认流程，不做「优化」：

1. rembg ISNet 预处理与推理（只复用配置的模型文件，不下载）；
2. 像素数 ≤ `3,000,000` 时用 PyMatting 闭式 alpha + 前景估计精修；更大的图跳过精修（与原工具常量一致，2048² = 4.19M 不精修）；
3. `finish` 收尾默认全部开启：背景去边、内部填实 3px、颜色外扩 3px、边缘对比曲线；
4. alpha<10 的像素占比 ≥5% 时按原工具规则跳过、不产出结果。

可选开关（一般不用）：`MYFIGMA_MATTING_ALPHA_REFINE=on/off` 强制开/关精修，`MYFIGMA_MATTING_RTOL` 精修收敛阈值（默认 `1e-5`），`MYFIGMA_MATTING_ORT_PROVIDERS` 指定执行提供器（如 `cpu`）。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 插件显示「助手未连接」 | 确认托盘图标存在；必要时按上文用控制台启动，查看是否打印 `LISTEN 38474`；端口被占用时换 `--port` 并在插件里配对同一地址 |
| 插件显示「自动认领未成功」 | 助手未启动、不是 Figma 桌面端或请求被拒；启动助手后按提示手动粘贴令牌即可，不影响其他功能 |
| 插件显示「配对失败 401」 | 令牌不一致：托盘右键「复制配对令牌」，重新粘贴；或删掉 token 文件重启助手重新生成 |
| 插件显示「模型缺失 409」 | 把 `isnet-general-use.onnx` 放到默认路径，或启动时 `--model` 指向实际文件；助手不会下载 |
| 插件显示「依赖不可用」 | 缺少 rembg/pymatting/onnxruntime/scipy/numpy/Pillow；**先取得许可**再安装，或用已装好的 Python 启动助手 |
| 请求超时 | 首次推理要加载模型；大图关掉精修会更慢/更久，重试或先缩小抠图原图。确认没有另一个助手占用端口 |
| 托盘图标没有出现 | 无交互桌面（服务会话、远程断开）时 `Shell_NotifyIconW` 会失败，助手自动降级为无托盘并打印提示，HTTP 服务不受影响；需要托盘时在正常登录桌面启动，或检查是否传了 `--no-tray` |
| 托盘退出后端口没释放 | 退出会先 `server.shutdown()` 再结束进程；若端口仍被占用，检查是否有另一个助手实例（`netstat -ano \| findstr 38474`） |
| 403 连接来源被拒绝 | 只用 `http://localhost:38474` 配对；不要在浏览器里直接打开接口 |
| 启动报 `无法监听` | 端口被占用：`netstat -ano | findstr 38474` 找到进程，或换端口 |

日志只输出请求行与状态码，不记录令牌或图片内容；助手不提供任意文件读写接口。同一监听端口只允许运行一个助手实例。

## 验证

默认测试（不需要模型，不加载 rembg 推理；假引擎 + 真实 HTTP 临时端口）：

```bat
cd tools\figma-tools\matting-helper
python -m unittest discover -s tests -v
:: Python 未加入 PATH 时改用启动器：
py -3 -m unittest discover -s tests -v
```

- `tests/test_server.py`：鉴权、Host/Origin、CORS/预检、方法、体积、类型、跳过语义、模型缺失/不可用、错误映射；认领接口的回环/UA/Origin/Host 允许与拒绝（含 Figma 插件 iframe 的 `Origin: null`），以及业务接口仍要求 Bearer；
- `tests/test_tray.py`：用注入的 Shell 接口假件验证复制令牌与退出菜单及其回调、未知命令忽略、重复启动、停止不触发退出，以及无交互桌面时降级为无托盘；不真正显示托盘；
- `tests/test_main.py`：启动输出只提示令牌文件，托盘复制当前令牌且不附带换行；`--tray`／`--no-tray`、托盘不可用降级、托盘退出关闭端口并让 `main` 正常返回、自启命令不启动服务；
- `tests/test_startup.py`：在临时目录用 Windows Shell 创建真实快捷方式，验证目标解释器（优先 `pythonw.exe`）、`-m myfigma_matting --tray` 参数、覆盖安装幂等与卸载删除；不触碰真实启动文件夹；
- `tests/test_engine.py`：引擎状态区分、惰性缓存、跳过先于推理、RGBA PNG 与原尺寸；
- `tests/test_rules.py`：3M 精修阈值、透明跳过边界、收尾公式的固定期望值；
- `tests/test_token.py`：令牌生成/复用/损坏恢复、配置默认值与覆盖。

真实推理冒烟（手动运行，不属于默认测试）：

```bat
python scripts\smoke_real_inference.py
python scripts\smoke_real_inference.py --http    :: 请求已启动的助手，验证真实 HTTP + 模型
```

如果依赖与本机模型都存在，`tests/test_real_inference.py` 也会在默认测试里跑一次真实推理（可用 `MYFIGMA_MATTING_SKIP_REAL=1` 显式跳过）。这是唯一加载 rembg/onnxruntime 的测试。

## 许可与风险

- 移植代码来源：本机 ArtistToolkit（`tools/ai_matting/core.py`、`tools/matting_refine.py`、`tools/ort_ep.py`、`backend.py`）。该仓库未声明开源许可，按默认版权规则「保留所有权利」；**仅在本机工具箱内部按授权复用，不对外分发**。对外分发前需取得原作者明确授权。
- 第三方依赖：rembg（MIT）、PyMatting（MIT）、SciPy（BSD-3-Clause）、NumPy（BSD-3-Clause）、Pillow（MIT-CMU）、onnxruntime（MIT）。ISNet 模型权重来自 rembg 发布件，其上游许可**未在本地资料中核实**；本仓库不下载、不提交模型。
- 已知边界：真实 Figma 桌面端尚未验收（只有 HTTP/引擎测试与浏览器构建产物回归）；GPU 选择、超大图内存峰值、Python 3.14 上的 pymatting/numba 组合只在本机实测过一次冒烟，不代表全量兼容。
