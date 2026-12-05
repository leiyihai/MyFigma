# 选区导出 HTML 插件：验证记录

本文件只记录**本机实际执行过**的命令与结果。没有执行过的项目列在文末「未验证项」，不写成通过。

## 范围与环境

- 本票：[#60 选区导出 HTML：骨架与最小单文件导出](https://github.com/leiyihai/MyFigma/issues/60)（父规格 [#59](https://github.com/leiyihai/MyFigma/issues/59)）。
- 分支：`ticket-60-skeleton`，工作树 `.agents/worktrees/t60-skeleton`；基线提交 `73e747b`（集成分支 `selection-html-export`）。
- 环境：Windows；Node.js v24.15.0；npm 11.12.1；Playwright 自带 Chromium（本机 `%LOCALAPPDATA%\ms-playwright` 已有浏览器，未重新下载）。
- 依赖安装：`npm install`（本插件目录，未引用 `tools/figma-tools/node_modules`），输出 `added 7 packages, and audited 8 packages in 5s`、`found 0 vulnerabilities`。

## TDD 过程（实际执行的命令）

按 red → green 逐片推进，每一片先写失败测试再实现：

| 切片 | 先跑的失败测试 | 失败原因（原文摘要） | 实现后 |
| --- | --- | --- | --- |
| 生成器骨架与几何 | `node --test tests/generator.test.cjs` | `Error: generateExport is not implemented yet` | 1 项通过 |
| 纯色填充与转义 | `node --test tests/generator.test.cjs` | 同上（同一红→绿周期内补齐断言） | 2 项通过 |
| 固化提示词 / 浮层 / 元数据 / 报告 | 同上 | `AssertionError: The input did not match /固化提示词 v1/`、`文件末尾必须有 JSON 元数据` | 4 项通过 |
| 隐藏层报告 | 同上 | 断言前实现已就位，用于守住行为 | 5 项通过 |
| 主线程选区与导出 | `node --test tests/plugin.test.cjs` | `TypeError: Cannot read properties of undefined (reading 'state')`（当时 `figma.ui.onmessage` 是空实现） | 6 项通过 |
| 产物与面板 | `npx playwright test` | `expect(locator).toHaveText expected "5" received "4"`（我方夹具图层数写错，修正断言常量） | 7 项通过 |

中途还修正过两处**测试自身**的问题，值得记录：

- 生成器测试最初用正则断言 `class="stage" data-layer=... data-node-id=...` 在同一行，实际实现把属性分行写；改为先取出该节点标签再逐属性断言，测试不再绑定排版。
- 主线程测试对 `vm` 新上下文里创建的快照对象做 `deepStrictEqual` 会因**原型不同**报 "same structure but are not reference-equal"；改为先 `JSON.parse(JSON.stringify(...))` 归一化，顺带验证了快照确实可序列化（跨线程消息只放纯对象）。

## 最终验收命令与结果

在 `tools/figma-tools/selection-html-export-plugin` 下执行：

| 命令 | 结果 |
| --- | --- |
| `npm run build` | 通过；生成 `dist/code.js`、`dist/generator.cjs`、`dist/ui.html`、`dist/code-v1.js`、`dist/ui-v1.html` |
| `npm run typecheck`（`tsc --noEmit`） | 通过，无输出 |
| `node --test tests/*.test.cjs` | 13 项通过，0 失败 |
| `npx playwright test` | 7 项通过，0 失败 |
| `npm test`（上面三步的串联） | 全部通过：Node 13 / 0，浏览器 7 / 0 |

`npm test` 的实际尾部输出：

```
ℹ tests 13
ℹ pass 13
ℹ fail 0

Running 7 tests using 1 worker
  ok 1 … 产物双击可打开：无外部请求，单屏结构、图层名与节点 ID 齐全
  ok 2 … 默认等比缩放并居中，1:1 与适应窗口可以来回切换
  ok 3 … 说明浮层默认折叠，可展开、可收起
  ok 4 … 末尾元数据可在浏览器里解析，且不含 Figma 链接
  ok 5 … 面板 › 非法选区只提示请只选一个 Frame，且不产生文件
  ok 6 … 面板 › 选中一个 Frame 后可导出并下载真实导出稿，面板显示图层数与体积
  ok 7 … 面板 › 主线程拒绝导出时，面板显示原因且不提供下载

  7 passed (2.4s)
```

用例分布：`tests/generator.test.cjs` 5、`tests/plugin.test.cjs` 6、`tests/manifest.test.cjs` 2，合计 13。

## 关键断言与证据

- **单文件自包含**：Playwright 监听 `page.on('request')`，加载产出稿的全部请求都以 `file:` 开头；同时对产出 HTML 原文断言不含 `https?://`。没有 CDN、外链字体或远程图片。
- **固定尺寸与缩放**：stage 的 `offsetWidth／offsetHeight` 等于 Frame 尺寸（800 × 600）；在 640 × 480 视口下默认缩放为 `min((640-32)/800, (480-32)/600) ≈ 0.7467`，stage 中心与窗口中心偏差 < 1px；点「1:1」后 `transform` 缩放为 1、`boundingBox` 回到 800 × 600；再点「适应窗口」回到原比例。
- **浮层**：`#prompt-toggle` 初始 `aria-expanded="false"`、`#prompt-body` 带 `hidden` 且不可见；点开后 `aria-expanded="true"`、正文可见且有 7 个 `.prompt-section`，浮层底边不超出窗口、正文在浮层内部可滚动；再点一次收起。
- **元数据**：在浏览器里 `JSON.parse` 成功，`layers=4`（stage + 标题文本 + 底板 + 按钮）、`promptVersion=v1`、`frame.name=主界面`；序列化后不含 `figma.com`。
- **面板下载**：Playwright 触发真实 `download` 事件，文件名 `主界面-导出稿.html`，落盘内容与 Node 侧 `generateExport` 输出**逐字节相同**（`expect(saved).toBe(sampleExport().html)`）。
- **只读画布**：主线程测试给图层属性（`name／x／y／width／height／visible／fills`）装了记录用的 setter，并记录 `setPluginData／appendChild／remove／resize`；一次导出后这些记录全为空，`figma.currentPage.selection` 也未变化。
- **转义**：生成器测试用图层名 `主界面 <script>alert(1)</script>` 与 `按钮 <img src=x onerror="alert(2)"> & '引号'`，断言它们只以 `&lt;`／`&quot;`／`&amp;`／`&#39;` 形式出现在 `data-layer` 里，产出 HTML 中不出现 `<img src=x` 与可执行的 `<script>alert(1)</script>`。

## 合并集成分支（完成前最后一步）

- `git merge selection-html-export` → `Already up to date.`：集成分支停在 `73e747b`，与本票基线同一个提交，因此没有新内容可合、也没有冲突。
- 合并后按同一组命令重跑：`npm run typecheck` 通过；`npm test` 仍是 Node 13 / 0、浏览器 7 / 0，全绿。

## 未验证项

- **未在真实 Figma 客户端验收（本轮全部结论都来自构建产物与替身）**：没有在 Figma 桌面端导入并打开面板，未核对 360 × 620 面板实际观感、真实选区下 Frame／Group／组件实例的 `type` 判定、真实 Frame 子树遍历（auto-layout、实例展开、嵌套 Group）、下载按钮在 Figma iframe 里弹出的保存对话框。
- **旋转／翻转图层**未处理也未验证（#62）。
- **auto-layout 与嵌套坐标**：子图层坐标取 `node.x／node.y`，未在真实 auto-layout 稿件上比对像素位置。
- **规模**：未实测上万个节点的 Frame，快照一次性 `postMessage` 的体积与耗时未知。
- **面板在真实宿主里的消息来源判定**：面板沿用仓库既有写法（只接受 `event.source === parent` 或 Figma 宿主来源），浏览器测试用的是顶层页面自投递（`event.source === window === parent`），真机 iframe 里 `event.source` 的实际值未核对。
- **字体与素材**：本票不内嵌字体与图片，相关能力（#64）未开始，无法验证。
