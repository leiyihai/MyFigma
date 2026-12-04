"""命令行入口：``python -m myfigma_matting``。

手动启动，不安装服务或开机自启动；正常退出（Ctrl+C 或关闭窗口）即释放端口。
"""

from __future__ import annotations

import sys

from . import VERSION
from .config import Config, load_config
from .engine import IsnetEngine
from .server import create_server
from .token import TOKEN_FILENAME, load_or_create_token

USAGE = """MyFigma 本机智能抠图助手 {version}

用法：python -m myfigma_matting [选项]

选项：
  --port PORT        监听端口，默认 38474（只绑定 127.0.0.1）
  --host HOST        只允许 127.0.0.1 或 localhost
  --data-dir DIR     数据目录，默认 %LOCALAPPDATA%\\MyFigmaMatting
  --model PATH       ISNet 模型文件，默认 ~/.u2net/isnet-general-use.onnx
  -h, --help         显示本说明

模型不会自动下载；缺失时会明确提示。配对令牌保存在数据目录的 token 文件里，
首次启动生成并写入该文件，之后可随时打开该文件复制；控制台只显示文件路径，
不打印令牌本身。""".format(version=VERSION)


def main(argv: list[str] | None = None) -> int:
    arguments = list(sys.argv[1:] if argv is None else argv)
    if "-h" in arguments or "--help" in arguments:
        print(USAGE)
        return 0
    try:
        config: Config = load_config(arguments)
    except ValueError as exc:
        print(f"启动失败：{exc}", file=sys.stderr)
        return 2

    try:
        config.data_dir.mkdir(parents=True, exist_ok=True)
        token, created = load_or_create_token(config.data_dir)
    except OSError as exc:
        print(f"启动失败：无法准备数据目录 {config.data_dir}（{exc}）", file=sys.stderr)
        return 2

    engine = IsnetEngine(config.model_path)
    try:
        server = create_server(engine, token, host=config.host, port=config.port)
    except OSError as exc:
        print(
            f"启动失败：无法监听 {config.host}:{config.port}（{exc}）。"
            "请关闭占用该端口的程序，或换用 --port。",
            file=sys.stderr,
        )
        return 1

    port = server.server_address[1]
    status = engine.status()
    print(f"LISTEN {port}", flush=True)
    print(f"智能抠图助手 v{VERSION} 已启动：http://localhost:{port}（仅本机回环）", flush=True)
    print(f"模型：{status.model} · {status.state} · {status.model_path}", flush=True)
    if status.state != "ready":
        print(f"提示：{status.message}", flush=True)
    print(f"令牌文件：{config.data_dir / TOKEN_FILENAME}", flush=True)
    if created:
        print("首次启动已生成配对令牌：请打开上面的令牌文件，把令牌复制到 Figma 插件面板。", flush=True)
    else:
        print("令牌已存在：请打开上面的令牌文件，把令牌复制到 Figma 插件面板。", flush=True)
    print("令牌只从令牌文件读取，不会打印到控制台或日志；也不要贴到聊天、Issue 或文档。", flush=True)
    print("按 Ctrl+C 退出。", flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("已退出。", flush=True)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
