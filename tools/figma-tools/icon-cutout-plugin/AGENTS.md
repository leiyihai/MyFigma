# icon-cutout-plugin

AI 生成图标的背景去除：一套零依赖算法核心（`src/core/`）+ Figma 插件（自动 / 手动两种模式）+ Node CLI。

上级约定（模块边界、验证与交付口径）见 [`../AGENTS.md`](../AGENTS.md)；问题跟踪走 MyFigma 仓库的 GitHub Issues，与其他插件一致。本文件只记录这个插件特有的东西。

## 命令

```sh
npm ci          # sharp 只做文件 I/O，esbuild 只做打包
npm test        # 179 个 Node 用例（1 条软链接用例在无权限的机器上跳过）
npm run golden  # 黄金语料闸门：7 张图，任一项不达标就非零退出
npm run build   # 打包到 dist/，随后在 Figma 导入根目录 manifest.json
```

## 现状

实现与遗留见 [`docs/review-backlog.md`](docs/review-backlog.md)，规格见 [`docs/spec.md`](docs/spec.md)。

**真实 Figma 客户端尚未验收。** 手工验收清单在 [`plugin/VERIFY.md`](plugin/VERIFY.md)；自动化测试、假宿主与浏览器替身都不能替代它。
