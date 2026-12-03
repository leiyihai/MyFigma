# 图片抠图插件：验证记录

本文件只记录**本机实际执行过**的命令与结果，供 #47–#51 的评审修复追溯。没有执行过的项目列在文末「未验证项」，不写成通过。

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

## 未验证项

- **真实 Windows Figma 桌面端未验收**：没有导入插件、没有点击真实按钮、没有读回真实节点或导出像素。所有主线程证据来自 `vm` 中的 Figma API 替身，浏览器证据来自 Playwright 构建产物。
- **插件 UI 未连通真实智能抠图助手**：浏览器测试用 `page.route` 拦截 `http://localhost:38474/**`；真实 HTTP + 推理只在助手自身测试中验证，没有在 Figma 面板内端到端跑通。
- **旧版本结果不参与避让**：本次改为只认 `myfigma.matting=result` 私有标记；修复前生成、没有标记的抠图结果不会被识别，重试时可能与其重叠。真实客户端中标记写入／读取未实测。
- **批量规模、真实选区顺序、`currentpagechange` 时机、大图传输内存峰值**均未在真实客户端实测。
- **未运行 ArtistToolkit Rust 的 291 条录制用例**，不能声称与 Rust 内核全量位级一致。
- 未验证浏览器 ICC/sRGB 色彩转换对抠图原图字节的影响。
