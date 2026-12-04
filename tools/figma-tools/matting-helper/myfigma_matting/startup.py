"""Windows 当前用户的登录自启：在「启动」文件夹创建或删除助手快捷方式。

只写一个 ``.lnk`` 快捷方式，指向**无控制台窗口的 pythonw.exe** + ``-m myfigma_matting --tray``；
不写注册表 Run 键、不建系统服务、不自动安装依赖，也不改动真实启动文件夹之外的任何位置。
登录后助手静默进入托盘常驻；``--tray`` 显式说明运行方式。卸载就是删除该快捷方式。

默认文件夹是 ``%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup``；可用
``--startup-dir``（或函数参数）指向临时目录，测试因此不会触碰真实启动文件夹。
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

SHORTCUT_NAME = "MyFigma 智能抠图助手.lnk"
MODULE_ARGUMENTS = "-m myfigma_matting --tray"
STARTUP_FOLDER = ("Microsoft", "Windows", "Start Menu", "Programs", "Startup")
_POWERSHELL_CANDIDATES = ("powershell.exe", "pwsh.exe")
_DESCRIPTION = "MyFigma 本机智能抠图助手（pythonw -m myfigma_matting --tray）"
_ENV_PREFIX = "MYFIGMA_STARTUP_"

# 用 Windows Shell 创建 .lnk；路径全部经环境变量传入，避免引号与转义问题。
_CREATE_SCRIPT = (
    "$ErrorActionPreference = 'Stop'; "
    "try { "
    "$shell = New-Object -ComObject WScript.Shell; "
    "$link = $shell.CreateShortcut($env:MYFIGMA_STARTUP_LINK); "
    "$link.TargetPath = $env:MYFIGMA_STARTUP_TARGET; "
    "$link.Arguments = $env:MYFIGMA_STARTUP_ARGUMENTS; "
    "$link.WorkingDirectory = $env:MYFIGMA_STARTUP_WORKDIR; "
    "$link.Description = $env:MYFIGMA_STARTUP_DESCRIPTION; "
    "$link.Save() "
    "} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }"
)


def supported() -> bool:
    """登录自启只覆盖 Windows 当前用户。"""
    return os.name == "nt"


def default_startup_dir(env: dict[str, str] | None = None) -> Path:
    """``%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup``。"""
    values = os.environ if env is None else env
    base = values.get("APPDATA") or ""
    root = Path(base) if base else Path.home() / "AppData" / "Roaming"
    return root.joinpath(*STARTUP_FOLDER)


def shortcut_path(directory: Path | str) -> Path:
    return Path(directory) / SHORTCUT_NAME


def package_root() -> Path:
    """``matting-helper`` 目录：快捷方式的工作目录，保证未安装时 ``-m`` 也能导入。"""
    return Path(__file__).resolve().parents[1]


def _powershell() -> str:
    for name in _POWERSHELL_CANDIDATES:
        found = shutil.which(name)
        if found:
            return found
    raise OSError(
        "找不到 PowerShell，无法创建启动快捷方式；请改为手动启动 python -m myfigma_matting。"
    )


def _require_windows() -> None:
    if not supported():
        raise OSError("登录自启仅支持 Windows 当前用户；其它平台请手动启动助手。")


def _run(script: str, environment: dict[str, str]) -> None:
    try:
        result = subprocess.run(
            [_powershell(), "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=environment,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise OSError(f"无法运行 PowerShell：{exc}") from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip() or f"退出码 {result.returncode}"
        raise OSError(f"PowerShell 创建快捷方式失败：{detail}")


def windowed_interpreter(python_executable: str | Path | None = None) -> Path:
    """登录自启用的解释器：优先同目录的 ``pythonw.exe``（不带控制台窗口）。

    找不到 ``pythonw.exe`` 时退回给定／当前解释器，保证快捷方式仍能启动；
    手动排障继续用带控制台的 ``start-matting-helper.bat``。
    """
    target = Path(python_executable if python_executable is not None else sys.executable)
    if os.name != "nt":
        return target
    windowed = target.with_name("pythonw.exe")
    return windowed if windowed.is_file() else target


def install_startup(directory: Path | str | None = None,
                    python_executable: str | Path | None = None) -> Path:
    """创建（或覆盖）登录自启快捷方式，返回快捷方式路径；重复执行结果相同。"""
    _require_windows()
    target = windowed_interpreter(python_executable)
    if not target.is_file():
        raise OSError(f"当前解释器不存在：{target}")
    folder = default_startup_dir() if directory is None else Path(directory)
    folder.mkdir(parents=True, exist_ok=True)
    link = shortcut_path(folder)
    environment = dict(os.environ)
    environment.update({
        _ENV_PREFIX + "LINK": str(link),
        _ENV_PREFIX + "TARGET": str(target.resolve()),
        _ENV_PREFIX + "ARGUMENTS": MODULE_ARGUMENTS,
        _ENV_PREFIX + "WORKDIR": str(package_root()),
        _ENV_PREFIX + "DESCRIPTION": _DESCRIPTION,
    })
    _run(_CREATE_SCRIPT, environment)
    if not link.is_file():
        raise OSError(f"快捷方式没有生成：{link}")
    return link


def uninstall_startup(directory: Path | str | None = None) -> bool:
    """删除登录自启快捷方式；本来就不存在时返回 ``False``（幂等）。"""
    _require_windows()
    folder = default_startup_dir() if directory is None else Path(directory)
    try:
        shortcut_path(folder).unlink()
    except FileNotFoundError:
        return False
    return True
