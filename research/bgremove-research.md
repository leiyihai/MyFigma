# 离线抠图（背景→透明 PNG）技术选型调研

调研时间：2026-12-03 ｜ 场景锚点：Photoshop 手工流程「去色 → 色阶到纯白 → 魔棒选背景 → 反选 → 扩展 1px → 复制」

**一句话结论**：这条 PS 流程等价于「全局亮度阈值 + 连通性泛洪 + 形态学膨胀」。它的失败点不在算法，而在**它假设背景是单一纯色**。离线方案的本质取舍是：要不要花 40–90 MB 和 1.5–3 s 去换一个「有语义先验」的模型——而模型恰恰在「背景式内部区域」（白色标签、高光）上会挖洞，这一点我做了实测复现。

本机实测环境：Windows / Node v24.15.0 / 单线程 CPU（无 GPU 加速）。

---

## 1. 对比表（A 经典像素 / B 交互式 / C 离线 ML / D 商业 API）

### A. 经典像素算法（阈值 + 泛洪 + 形态学）

| 方案 | 具体包 / 版本 | 体积 | 环境 | 许可证 | 速度（实测或量级） | 纯白棚拍质量 |
|---|---|---|---|---|---|---|
| 角落种子泛洪 + 容差（魔棒等价物） | 自写 ~120 行；或 `magic-wand-tool@1.1.7` | 自写 0；库 218 KB（8 文件） | Node + 浏览器均可（核心吃 `Uint8Array`，不绑 canvas） | 自写无；`magic-wand-tool` **MIT** | **实测**：4000×3000 = 160 ms；24 MP = 361 ms | 硬边、无软 alpha；梯度/投影处会漏 |
| 同上（含 PS 的「扩展 1px」） | 自写 | 0 | 同上 | — | **实测**：12 MP = 271 ms；24 MP = 597 ms；1200² 全链路（解码+泛洪+膨胀+编码）= **121 ms** | 与 PS 手工流程等价 |
| 三通道距离阈值（背景色估计） | 自写 | 0 | 同上 | — | **实测**：12 MP = 33 ms；24 MP = 66 ms | 比泛洪快 5×，但**无连通性**→ 产品内部的近白像素也会被抠掉 |
| Otsu 阈值 | 自写 ~40 行；或 `jimp@2.2.2` 的 `plugin-threshold` | 自写 0；jimp 4.65 MB（纯 JS，零原生依赖） | Node + 浏览器 | jimp **MIT** | **实测**：12 MP 直方图+阈值 = 59 ms；24 MP = 123 ms | 直方图非双峰时崩溃（白产品贴白背景正是这种） |
| 形态学膨胀 1px | 自写；或 `jimp` `plugin-morphology`；或 opencv.js `morphologyEx` | 0 / 含在 jimp / 见 B | 同上 | MIT / Apache-2.0 | **实测**：12 MP = 115 ms；24 MP = 234 ms | 纯几何操作，必做 |
| 任意像素访问 + PNG alpha 输出 | `sharp@0.35.6`（libvips 绑定） | 包本体 970 KB + 平台二进制（win32-x64 约 10–20 MB 量级，未逐一实测） | **仅 Node** | **Apache-2.0** | 解码 1200² = 8 ms，编码 = 13 ms | 只做 I/O，不做分割；`raw()` 支持 RGBA in/out |

### B. 交互式分割（OpenCV grabCut）

| 项 | 结论 | 证据 |
|---|---|---|
| opencv.js 里有 grabCut 吗 | **有**。官方 JS 白名单 `opencv_js.config.py` 的 `imgproc` 列表明确包含 `grabCut`，同时 `floodFill`、`threshold`、`adaptiveThreshold`、`morphologyEx`、`distanceTransform`、`connectedComponentsWithStats`、`findContours` 全在 | [opencv_js.config.py](https://raw.githubusercontent.com/opencv/opencv/4.x/platforms/js/opencv_js.config.py) |
| 有官方 JS 教程吗 | 有（`tutorial_js_grabcut` 列在 imgproc 目录下） | [js_table_of_contents_imgproc](https://raw.githubusercontent.com/opencv/opencv/5560db73bfa38686bc2dd6123b05ab455a2f6f8b/doc/js_tutorials/js_imgproc/js_table_of_contents_imgproc.markdown) |
| 体积 | 全量 `opencv.js`（wasm 单文件）**约 7.7–11 MB**；npm 封装 `@techstark/opencv-js@5.0.0-release.1` 解包 **14.7 MB**，**Apache-2.0** | [registry](https://registry.npmjs.org/@techstark/opencv-js/latest)、[SO: "opencv.js is 7.7 mb"](https://stackoverflow.com/questions/67190799/how-to-include-cv-imread-when-building-opencv-js/74108343)、[裁剪到 1.7 MB 的实践](https://stackoverflow.com/revisions/68217973/2) |
| 代价 | grabCut 必须用 rect 或 mask 初始化（`GC_INIT_WITH_RECT` / `GC_INIT_WITH_MASK`），内部跑 GMM + 图割、**迭代**求解；单线程 wasm 下 1 MP 图通常 **0.5–3 s 量级**（**未实测，属估计**） | 参见 opencv.js grabCut 教程与 C++ 端实现说明 |
| 适用判断 | 对「纯白棚拍 + 批量」是**负收益**：要 8 MB wasm + 人工画框，速度还慢于自写泛洪 100 倍。只在「主体明确、背景杂乱」时值得 | — |

### C. 离线 ML 模型

| 方案 | 模型 | 体积 | 首次是否联网 | 环境 | 许可证 | 速度 | 质量 |
|---|---|---|---|---|---|---|---|
| `@imgly/background-removal`（浏览器）**1.7.0** | `isnet` / `isnet_fp16` / `isnet_quint8`（README 的 config 里写死这三个值）→ 即 **ISNet / DIS**，不是 RMBG-1.4 | npm 包本体 **不含模型**：`dist/resources.json` 只有 **2 字节**（`{}`），dist 里没有任何 `.onnx` | **要联网**。默认 `publicPath = https://staticimgly.com/<pkg>-data/<ver>/dist/`，必须自己镜像到本地才能离线 | 浏览器 | **AGPL-3.0** | 未实测（依赖 onnxruntime-web + SharedArrayBuffer） | 见下 |
| `@imgly/background-removal-node` **1.4.5** | 同款 ISNet，两档 | **模型内置**：`/models/small` = **44,342,436 B（≈42.3 MiB）**，`/models/medium` = **88,188,479 B（≈84.1 MiB）**，按 4 MiB 分块存放；`dist/` 合计 **126.5 MB**，装完 `node_modules` 合计 **324.3 MB**（含 onnxruntime-node + sharp） | **不需要**。默认 `publicPath = file://…/node_modules/@imgly/background-removal-node/dist/`，装好即离线 | Node | **AGPL-3.0**（注意：AGPL 对 SaaS 有传染性） | **实测 1200×1200**：small 2426 ms / 2046 ms；medium 2098 ms / 1517 ms（含冷启动第 1 次） | 见下方实测 |
| `rembg`（Python）**2.0.73** | u2net 176 MB、u2netp **4.7 MB**、silueta 43 MB、`isnet-general-use` **179 MB**、`birefnet-general` ≈880 MB、`birefnet-general-lite` ≈180 MB、`bria-rmbg` ≈**1.02 GB（现为默认！）** | wheel 仅 44 KB，但依赖 onnxruntime + opencv-python-headless + numpy + pillow；官方 CPU Docker 镜像 **≈1.6 GB**（不含模型） | **要联网**：首次从 GitHub Release 下载到 `~/.rembg/models/`；离线部署需预烤/挂卷 | Python ≥3.11 | 代码 **MIT**；权重另算：DIS/ISNet **Apache-2.0**、BiRefNet **MIT**、U2Net Apache-2.0、**bria-rmbg = CC BY-NC 4.0（禁商用）** | 第三方：640 px 下 u2net ≈1 s、isnet ≈2 s（CPU）；Apple Silicon 1024²：u2net 冷 8–10 s / 热 3–4 s | 第三方基准：isnet 毛发 81%、玻璃 59% |
| `onnxruntime-web` **1.31.1** | 运行时 | 解包 **150.6 MB**（含 wasm / webgpu / jsep 多套变体；单次实际加载的是其中一个 wasm，约 10 MB 量级） | 装包即本地；模型另议 | 浏览器 | **MIT** | — | 可行，但**你得自己搞模型 + 预处理 + 后处理**（letterbox、归一化、mask 上采样） |
| `onnxruntime-node` **1.31.1** | 运行时 | 解包 **307.6 MB**（含三平台原生库） | 装包即本地 | Node | **MIT** | — | 同上 |

### D. 商业 API（仅作参照，全部**不可离线**）

| 服务 | 定价 | 可离线？ |
|---|---|---|
| remove.bg | 按张 $1（3 credits/$3）；订阅 Lite $9/mo（40 张）、Pro $39/mo（200 张）、Volume+ $89/mo（500 张）→ 折合 **≈$0.18–0.23/张** | **不可**。纯云 API。`remove.bg/pricing` 现已 302 跳转 `canva.com`（Canva 旗下） |
| PhotoRoom | Basic **$0.02/张**（$20/mo 起）、Plus **$0.10/张**（$100/mo 起） | **不可**。纯云 API |

---

## 2. 实测：把同一张图喂给三条路线

测试图：1200×1200 合成「棚拍产品」——径向渐变近白背景（#ffffff→#eceff2）+ 椭圆软投影 + 深绿产品 + **产品上有一块近白标签**。三张结果都已叠品红底以便看 alpha。

| 路线 | 耗时 | alpha 统计 | 结果 |
|---|---|---|---|
| 泛洪 + 扩展 1px（本机自写） | **121 ms** | 前景 17.2%，展开 3270 px | 背景干净，**白标签完整保留**（正确）；但**左侧残留一道未抠掉的近白边**，投影变成**不透明硬灰块** |
| imgly `small`（量化） | **2046 ms** | mean α=79.9；α=0 **39.1%**、软 α **51.7%**、α=255 9.2% | **灾难**：整片背景留下斑驳半透明雾，产品内部有噪点，白标签被抠出一个洞 |
| imgly `medium`（默认） | **1517 ms** | mean α=28.7；α=0 **86.9%**、软 α **2.3%**、α=255 10.7% | 背景很干净、投影保留为软灰（很好）；但**产品上的白色标签被整块删掉了** |

![经典泛洪](classic-floodfill.png)
![imgly medium](imgly-medium.png)
![imgly small](imgly-small-quantized.png)

> 这三张图是整个调研最有价值的一条证据：**ML 并不自动优于阈值**。在「白产品贴白背景」上，模型的语义先验会把「看起来像背景的内部白色区域」判成背景——而经典算法因为没有先验，反而不会犯这个错。反过来，经典算法在有渐变/投影时会在连通性上断裂。

---

## 3. 问题回答

### Q1：纯白棚拍场景下，经典算法 vs ML 的具体失败模式

| 场景 | 经典（阈值/泛洪）失败模式 | ML 失败模式 |
|---|---|---|
| **白产品贴白背景** | 亮度直方图不双峰，阈值无处可放。容差小 → 产品边缘被啃；容差大 → 背景残留 | 外轮廓大多能靠**语义先验**救回来，但**产品内部的白色区域（标签、丝印、高光、白底包装）会被挖洞**（本次实测直接复现） |
| **半透明 / 玻璃 / 反光** | 反光比背景更亮 → 被判成前景，留下不透明亮斑；玻璃杯内部直接丢失 | 训练集假设主体不透明，玻璃是公认弱项（isnet 玻璃准确率 ≈59%，第三方基准）；BiRefNet ≈78% 较好 |
| **毛发边缘** | 二值输出，硬锯齿，**没有软 alpha**，换个底色立刻露白边 | 天然输出软 alpha（本次 medium 有 2.3% 半透明像素）。但细发丝仍会被切断，需 alpha matting / ViTMatte 补救 |
| **投影** | 投影是一条从背景到主体的连续暗坡：硬阈值会**沿某条等值线一刀切**，留下**硬边灰块**（本次实测：投影整体不透明）；或者容差放大把投影一起吃掉，产品看起来"飘" | 通常**整块保留**为半透明灰（本次 medium 就是），想要"无投影"反而要额外处理；模型也可能把深投影当主体的一部分 |
| **边缘 1px 处理** | 「扩展 1px」会把背景颜色一起扩进前景 → **白边**（这是 PS 流程的老毛病） | 无此步；但模型自身有 1–2 px 偏移，仍可能露白晕，需要 defringe / 反预乘 |

**关键工程结论**：ML 的「挖洞」是可以用 10 行经典代码修好的——对 alpha 通道**从图像边界做泛洪**，只保留「与边界连通」的透明区域，内部孤立的透明洞自动填回前景。这一招把 ML 的最大短板直接消掉，成本 <5 ms。

### Q2：浅灰渐变 / 有投影时，泛洪为什么失败、怎么补

失败机制（两种，方向相反）：
1. **断裂**：种子固定在角上、参考色固定，背景亮度一旦沿梯度偏离超过容差，泛洪就在那里停住 → 留下一块未抠区域（本次实测左侧残边就是这个）。
2. **泄漏**：为了跨过梯度把容差调大，结果容差大到能"穿过"产品上低对比度的过渡区，直接漏进产品内部。

补救手段（按性价比排序）：
1. **背景建模而不是全局阈值**：从四边内缩一圈取像素，拟合每通道的低阶多项式/平面 → 逐像素减去 → 对**残差**做阈值。渐变被拟合成趋势，残差天然接近 0，容差可以很小。
2. **改用 floating range 泛洪**：OpenCV `floodFill` 有 fixed range / floating range 两种模式，后者比较**邻居**而非种子，天生能跟随渐变（官方文档页被 Cloudflare 拦，未能抓取校验，但 flag 用法是标准 API）。
3. **先闭运算再泛洪**：对背景 mask 做 `closing`（disk 2–3 px）填掉梯度造成的细缝，再泛洪一次并合并。代价是会把细的深色结构（如产品细腿）也吃掉。
4. **软 alpha 代替二值**：用「到背景色的距离」做 ramp，`α = clamp((d - t0)/(t1 - t0))`，1 px 过渡带自动带抗锯齿，比「膨胀 1px」质量高得多，且不需要去白边。
5. **投影要显式保留**：把「低饱和 + 比拟合背景暗 + 位于主体下方接触区」的像素单独判为 shadow，给 30–60% 的 alpha，而不是二值删掉。

### Q3：「背景纯色检测」的成熟做法

有，且是行业常规做法，四步：

1. **采样**：取图像最外圈 1–2% 宽的边框带（或四条边各取一条 strip）。
2. **鲁棒估计**：每通道取**中位数**而非均值（抗灰尘、JPEG 振铃、边角异物）。每通道独立估 → 允许偏色背景。
3. **自适应容差**：在边框带**内部**计算每个像素到背景色的距离，取 `tol = median(d) + k·MAD(d)`（k≈2.5–3）。这样"背景有多脏"由数据自己决定，不用手调。距离建议用 `max(|ΔR|,|ΔG|,|ΔB|)` 或转 Lab 后的 ΔE，比欧氏 RGB 更贴近视觉。
4. **置信度闸门**：统计边框带内「落在容差内」的像素比例。**<90% 就说明背景不是纯色**，此时不要相信经典算法，直接升级到 ML 或交互式。这个指标几乎零成本，是很好的路由器。

旁证：专利 US7418140B2 描述的正是"对 borderline pixels 各通道求平均得到初始 RGB 阈值"这一路数（[PDF](https://patentimages.storage.googleapis.com/4d/27/83/50f3d3c0e4efd4/US7418140B2.pdf)）；US8014596B2 是"背景色外推"（[PDF](https://patentimages.storage.googleapis.com/8e/e9/b5/4c1b4c7c052c0a/US8014596.pdf)）。

关于 Otsu：**直接对亮度做 Otsu 在白背景产品图上不可靠**（白产品 + 白背景 = 单峰，阈值随机漂移）。若要用 Otsu，应作用在**上一步的距离图**上——距离图通常才是真正双峰的。

---

## 4. 选型建议（纯白/浅灰背景为主的产品图）

1. **主路径用自写经典算法**：四边采样估背景色（中位数）+ 自适应容差（median+k·MAD）+ floating-range 泛洪 + 软 alpha ramp 替掉「膨胀 1px」。12 MP 约 150–300 ms，零依赖、零许可证风险。
2. **加 10 行「保洞」后处理**：对 alpha 从边界泛洪，只保留与边界连通的透明区——顺手把 ML 的白标签挖洞问题也解决了，两条路线共用。
3. **边框置信度做路由器**：边框 ≥90% 落在容差内 → 走经典；否则（渐变/投影/杂物）→ 升级到 `@imgly/background-removal-node`（内置 42/84 MB 模型、装完即离线、1200² 约 1.5–2 s），**且只用 medium，不要用 small**（small 的量化雾实测不可用）。
4. **许可证注意**：imgly 两包都是 **AGPL-3.0**，做闭源分发/SaaS 需换 `rembg`（MIT 代码 + ISNet Apache-2.0 权重，`isnet-general-use` 179 MB）。**别用 rembg 现默认的 `bria-rmbg`，那是 CC BY-NC，禁商用。**
5. 商业 API 只适合当对照基线，`remove.bg ≈$0.18–0.23/张`、`PhotoRoom $0.02/张`，都无法离线。

---

## 5. 证据链接汇总

- imgly 许可证 AGPL-3.0：[LICENSE.md](https://raw.githubusercontent.com/imgly/background-removal-js/main/LICENSE.md)
- imgly 浏览器版模型枚举 `isnet/isnet_fp16/isnet_quint8` 与默认 CDN `staticimgly.com`：[README@1.5.8](https://app.unpkg.com/@imgly/background-removal@1.5.8/files/README.md)
- imgly 浏览器版**不含模型**（resources.json 2 字节）：[dist 文件列表](https://app.unpkg.com/@imgly/background-removal@1.7.0/files/dist)
- imgly Node 版模型体积原始数据：[resources.json@1.4.5](https://unpkg.com/@imgly/background-removal-node@1.4.5/dist/resources.json)
- imgly Node 版「模型由 IMG.LY 托管 / 可自托管」与 small≈40MB、medium≈80MB 说明：[node README](https://raw.githubusercontent.com/imgly/background-removal-js/main/packages/node/README.md)
- opencv.js 白名单（含 grabCut/floodFill/morphologyEx）：[opencv_js.config.py](https://raw.githubusercontent.com/opencv/opencv/4.x/platforms/js/opencv_js.config.py)
- rembg（MIT、模型目录、各模型体积争议与 `-dc`/`-a` 语义）：[PyPI JSON](https://pypi.org/pypi/rembg/json)
- rembg 模型体积/CPU 耗时/许可证细节（第三方整理，较详实）：[16a-rembg-ecosystem.md](https://raw.githubusercontent.com/MohamedAbdallah-14/prompt-to-asset/refs/heads/main/docs/research/16-background-removal-vectorization/16a-rembg-ecosystem.md)
- BiRefNet 许可证 MIT：[GitHub API](https://api.github.com/repos/ZhengPeng7/BiRefNet)
- DIS/ISNet 许可证 Apache-2.0：[GitHub API](https://api.github.com/repos/xuebinqin/DIS)
- sharp 0.35.6 / Apache-2.0 / 970 KB：[registry](https://registry.npmjs.org/sharp/latest)；raw 像素 I/O：[docs](https://sharp.pixelplumbing.com/api-constructor/)
- jimp 2.2.2 / MIT / 4.65 MB / 含 morphology+threshold 插件：[registry](https://registry.npmjs.org/jimp/latest)
- magic-wand-tool 1.1.7 / MIT / 218 KB：[registry](https://registry.npmjs.org/magic-wand-tool/latest)；magic-wand-js 1.0.0 / MIT：[registry](https://registry.npmjs.org/magic-wand-js)
- onnxruntime-web 1.31.1 / MIT / 解包 150.6 MB：[registry](https://registry.npmjs.org/onnxruntime-web/latest)
- onnxruntime-node 1.31.1 / MIT / 解包 307.6 MB：[registry](https://registry.npmjs.org/onnxruntime-node/latest)
- @techstark/opencv-js 5.0.0-release.1 / Apache-2.0 / 14.7 MB：[registry](https://registry.npmjs.org/@techstark/opencv-js/latest)
- PhotoRoom 官方定价（$0.02 / $0.10 每张）：[api-pricing-transition](https://www.photoroom.com/ja/api/api-pricing-transition)
- remove.bg 定价（第三方汇总：$1/张 PAYG、Lite $9/月 40 张）：[comparedge](https://comparedge.com/tools/remove-bg/pricing)
- 背景色边框估计的专利旁证：[US7418140B2](https://patentimages.storage.googleapis.com/4d/27/83/50f3d3c0e4efd4/US7418140B2.pdf)

## 6. 明确标注为「未证实 / 估计」的部分

1. **grabCut 在 opencv.js 上的耗时**（0.5–3 s/MP）是我的估计，没有实测。
2. **opencv.js 全量体积 7.7–11 MB** 来自社区帖与 npm 包解包大小，未在本机核实单个 wasm 的实际字节数。
3. **opencv.js 的 floating-range flag 细节**：docs.opencv.org 返回 403（Cloudflare），未能直接抓取校验，依赖的是标准 API 认知。
4. **rembg 的 CPU 单张耗时**（u2net ≈1 s / isnet ≈2 s @640px）来自第三方文档，不是我的实测；安装体积（onnxruntime + opencv 等）是按组件估算，未实际安装称重。
5. **remove.bg 的 $0.178–0.225/张** 来自竞品站点的对比表（有利益冲突），官方定价页已跳转 Canva，未能取得原始价目。
6. **imgly 模型的权重许可证**：仓库只有 AGPL-3.0 的代码许可，没有单独声明 ISNet 权重的许可；商用前应直接向 IMG.LY 确认。
7. **ML 质量对比只用了 1 张合成图**（矢量风、无噪声、无真实镜头光学）。它足以证明「白标签挖洞」这个失败模式存在，但不足以给模型打分排序。
