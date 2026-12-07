"""命令行入口：``python -m myfigma_matting``。

默认手动启动；``--install-startup`` / ``--uninstall-startup`` 只为当前 Windows 用户
创建或删除「启动」文件夹里的快捷方式，不写注册表、不建服务，失败也不影响手动启动。
Windows 默认启动托盘常驻（``--no-tray`` 或非 Windows 关闭）；登录自启指向无控制台的
``pythonw.exe`` 并带 ``--tray``，托盘菜单「退出」会关闭端口并结束进程。
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from . import VERSION, startup
from .config import Config, load_config
from .engine import IsnetEngine
from .server import create_server
from .token import TOKEN_FILENAME, load_or_create_token
from .tray import Tray

USAGE = """MyFigma 本机智能抠图助手 {version}

用法：python -m myfigma_matting [选项]

选项：
  --port PORT        监听端口，默认 38474（只绑定 127.0.0.1）
  --host HOST        只允许 127.0.0.1 或 localhost
  --data-dir DIR     数据目录，默认 %LOCALAPPDATA%\\MyFigmaMatting
  --model PATH       ISNet 模型文件，默认 ~/.u2net/isnet-general-use.onnx
  --tray             启动系统托盘常驻（Windows 默认开启）
  --no-tray          不创建托盘（测试或纯命令行使用）
  --install-startup  为当前 Windows 用户创建登录自启快捷方式（启动文件夹）
  --uninstall-startup 删除登录自启快捷方式
  --startup-dir DIR  启动文件夹，默认 %APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup
  -h, --help         显示本说明

登录自启只写一个指向「pythonw.exe + -m myfigma_matting --tray」的快捷方式：不写注册表
Run 键、不建系统服务；删除快捷方式即卸载。托盘菜单可复制配对令牌或退出；
退出会关闭端口并结束进程。托盘不可用时自动降级为无托盘继续提供服务。

双击 start-matting-helper.vbs 静默启动；排障请在本目录运行 python -m myfigma_matting。

模型不会自动下载；缺失时会明确提示。配对令牌保存在数据目录的 token 文件里，
首次启动生成并写入该文件，之后可随时打开该文件复制；控制台只显示文件路径，
不打印令牌本身。""".format(version=VERSION)

_STARTUP_FLAGS = ("--install-startup", "--uninstall-startup")
_TRAY_FLAGS = ("--tray", "--no-tray")


def _without_flags(arguments: list[str], flags: tuple[str, ...]) -> list[str]:
    return [argument for argument in arguments if argument not in flags]


def _prepare_streams() -> None:
    """``pythonw.exe`` 没有控制台时 stdout/stderr 可能为 None，换成空设备避免 print 崩溃。"""
    if sys.stdout is not None and sys.stderr is not None:
        return
    sink = open(os.devnull, "w", encoding="utf-8")
    if sys.stdout is None:
        sys.stdout = sink
    if sys.stderr is None:
        sys.stderr = sink


def _tray_enabled(arguments: list[str]) -> bool:
    """托盘默认只在 Windows 开启；显式开关优先，二者同时出现视为参数错误。"""
    if "--tray" in arguments and "--no-tray" in arguments:
        raise ValueError("--tray 与 --no-tray 不能同时使用。")
    if "--tray" in arguments:
        return True
    if "--no-tray" in arguments:
        return False
    return os.name == "nt"


def _startup_directory(arguments: list[str]) -> Path | None:
    remaining = [argument for argument in arguments if argument not in _STARTUP_FLAGS]
    directory: Path | None = None
    index = 0
    while index < len(remaining):
        argument = remaining[index]
        if argument != "--startup-dir":
            raise ValueError(f"未知参数：{argument}（启用或卸载自启时只支持 --startup-dir）")
        if index + 1 >= len(remaining):
            raise ValueError("参数 --startup-dir 缺少取值")
        directory = Path(remaining[index + 1])
        index += 2
    return directory


def _startup_command(arguments: list[str]) -> int:
    arguments = _without_flags(arguments, _TRAY_FLAGS)
    install = "--install-startup" in arguments
    uninstall = "--uninstall-startup" in arguments
    if install and uninstall:
        print("启动失败：--install-startup 与 --uninstall-startup 不能同时使用。", file=sys.stderr)
        return 2
    try:
        directory = _startup_directory(arguments)
    except ValueError as exc:
        print(f"启动失败：{exc}", file=sys.stderr)
        return 2
    try:
        if install:
            link = startup.install_startup(directory)
        else:
            removed = startup.uninstall_startup(directory)
    except OSError as exc:
        action = "安装" if install else "卸载"
        print(f"自启{action}失败：{exc}", file=sys.stderr)
        print("手动启动不受影响：在本目录运行 python -m myfigma_matting。", file=sys.stderr)
        return 1

    if install:
        print(f"已安装登录自启：{link}", flush=True)
        print(
            f"登录 Windows 后将自动运行：{startup.windowed_interpreter()} {startup.MODULE_ARGUMENTS}",
            flush=True,
        )
        print("只创建了启动文件夹里的一个快捷方式：没有写注册表 Run 键，也没有安装系统服务。", flush=True)
        print("卸载：python -m myfigma_matting --uninstall-startup", flush=True)
    elif removed:
        print("已卸载登录自启：已删除启动文件夹中的快捷方式。", flush=True)
    else:
        print("未找到已安装的登录自启快捷方式，无需卸载。", flush=True)
    return 0


def _copy_pairing_token(token: str) -> None:
    clipboard = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "clip.exe"
    try:
        subprocess.run(
            [str(clipboard)], input=token.encode("ascii"), check=True, timeout=3,
            creationflags=subprocess.CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        print("无法复制配对令牌，可从令牌文件手动复制。", file=sys.stderr, flush=True)


def main(argv: list[str] | None = None) -> int:
    arguments = list(sys.argv[1:] if argv is None else argv)
    _prepare_streams()
    if "-h" in arguments or "--help" in arguments:
        print(USAGE)
        return 0
    if any(flag in arguments for flag in _STARTUP_FLAGS):
        return _startup_command(arguments)
    try:
        tray_enabled = _tray_enabled(arguments)
    except ValueError as exc:
        print(f"启动失败：{exc}", file=sys.stderr)
        return 2
    try:
        config: Config = load_config(_without_flags(arguments, _TRAY_FLAGS))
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
        print("首次启动已生成配对令牌：Figma 插件会自动认领；也可打开上面的令牌文件手动配对。", flush=True)
    else:
        print("令牌已存在：Figma 插件会自动认领；也可打开上面的令牌文件手动配对。", flush=True)
    print("令牌只从令牌文件读取，不会打印到控制台或日志；也不要贴到聊天、Issue 或文档。", flush=True)

    tray: Tray | None = None
    if tray_enabled:
        tray = Tray(server.shutdown, on_copy_token=lambda: _copy_pairing_token(token))
        if tray.start():
            print("托盘：已常驻系统托盘；可右键选择「复制配对令牌」或「退出」。", flush=True)
        else:
            tray.stop()
            tray = None
            print(
                "提示：托盘不可用（非 Windows 或无交互桌面），已降级为无托盘继续运行；服务不受影响。",
                file=sys.stderr,
                flush=True,
            )
    print("按 Ctrl+C 退出。" if tray is None else "按 Ctrl+C 或托盘菜单「退出」结束助手。", flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("已退出。", flush=True)
    finally:
        if tray is not None:
            tray.stop()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
