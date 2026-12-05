"""登录自启：在临时目录验证快捷方式的创建、覆盖与删除，不触碰真实启动文件夹。

快捷方式由 Windows Shell（``WScript.Shell``）创建与读取，期望值来自独立的
PowerShell 读取路径，而不是复用被测代码的解析逻辑；因此这里验证的是真实的
``.lnk`` 文件，而不是自己写出的字节格式。
"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting import startup  # noqa: E402

POWERSHELL = shutil.which("powershell.exe") or shutil.which("pwsh.exe")
WINDOWS_ONLY = os.name != "nt" or POWERSHELL is None

_READ_SCRIPT = (
    "$ErrorActionPreference = 'Stop'; "
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
    "$shell = New-Object -ComObject WScript.Shell; "
    "$link = $shell.CreateShortcut($env:MYFIGMA_TEST_LNK); "
    "Write-Output ($link.TargetPath); "
    "Write-Output ($link.Arguments); "
    "Write-Output ($link.WorkingDirectory)"
)


def read_shortcut(path: Path) -> dict[str, str]:
    """用 Windows Shell 读取真实快捷方式；与创建路径相互独立。"""
    environment = dict(os.environ)
    environment["MYFIGMA_TEST_LNK"] = str(path)
    result = subprocess.run(
        [POWERSHELL, "-NoProfile", "-NonInteractive", "-Command", _READ_SCRIPT],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        env=environment, timeout=60,
    )
    if result.returncode != 0:
        raise AssertionError(f"读取快捷方式失败：{result.stderr.strip()}")
    lines = result.stdout.replace("\r\n", "\n").split("\n")
    return {
        "target": lines[0] if len(lines) > 0 else "",
        "arguments": lines[1] if len(lines) > 1 else "",
        "workingDirectory": lines[2] if len(lines) > 2 else "",
    }


def normalized(path: str) -> str:
    return os.path.normcase(os.path.realpath(path))


def expected_target() -> Path:
    """登录自启用无控制台的 pythonw.exe；没有时退回当前解释器。"""
    windowed = Path(sys.executable).with_name("pythonw.exe")
    return windowed if windowed.is_file() else Path(sys.executable)


def expected_arguments() -> str:
    return "-m myfigma_matting --tray"


@unittest.skipIf(WINDOWS_ONLY, "登录自启只支持 Windows，且需要 PowerShell")
class StartupShortcutTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix="myfigma-startup-"))
        self.addCleanup(shutil.rmtree, self.folder, True)

    def test_install_creates_a_startup_shortcut_for_the_current_interpreter(self):
        link = startup.install_startup(self.folder)

        self.assertEqual(link, self.folder / startup.SHORTCUT_NAME)
        self.assertTrue(link.is_file())
        shortcut = read_shortcut(link)
        self.assertEqual(normalized(shortcut["target"]), normalized(expected_target()))
        self.assertEqual(shortcut["arguments"], expected_arguments())

    def test_install_uses_the_windowed_interpreter_and_tray_argument(self):
        # 登录自启要在托盘静默常驻：不能弹出控制台窗口，并显式带 --tray。
        link = startup.install_startup(self.folder)
        shortcut = read_shortcut(link)
        target = Path(shortcut["target"])
        if (Path(sys.executable).with_name("pythonw.exe")).is_file():
            self.assertEqual(target.name.casefold(), "pythonw.exe")
        self.assertIn("--tray", shortcut["arguments"].split())
        self.assertEqual(shortcut["arguments"], expected_arguments())

    def test_install_only_writes_the_shortcut(self):
        link = startup.install_startup(self.folder)

        self.assertEqual({entry.name for entry in self.folder.iterdir()}, {link.name})

    def test_installing_twice_is_idempotent_and_keeps_the_same_shortcut(self):
        first = startup.install_startup(self.folder)
        content = first.read_bytes()
        second = startup.install_startup(self.folder)

        self.assertEqual(second, first)
        self.assertEqual(sorted(entry.name for entry in self.folder.iterdir()), [first.name])
        self.assertTrue(second.is_file())
        # 覆盖安装仍指向同一个解释器和模块入口，而不是丢掉或重复创建。
        shortcut = read_shortcut(second)
        self.assertEqual(normalized(shortcut["target"]), normalized(expected_target()))
        self.assertEqual(shortcut["arguments"], expected_arguments())
        self.assertEqual(len(content), len(second.read_bytes()))

    def test_uninstall_removes_the_shortcut_and_is_idempotent(self):
        link = startup.install_startup(self.folder)

        self.assertTrue(startup.uninstall_startup(self.folder))
        self.assertFalse(link.exists())
        self.assertEqual(list(self.folder.iterdir()), [])
        self.assertFalse(startup.uninstall_startup(self.folder))

    def test_uninstall_without_installing_reports_nothing_removed(self):
        self.assertFalse(startup.uninstall_startup(self.folder))
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_default_startup_folder_comes_from_appdata(self):
        folder = startup.default_startup_dir({"APPDATA": r"C:\Users\tester\AppData\Roaming"})
        self.assertEqual(
            Path(folder),
            Path(r"C:\Users\tester\AppData\Roaming")
            / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup",
        )

    def test_installing_into_a_missing_folder_creates_only_that_folder(self):
        nested = self.folder / "Startup"
        link = startup.install_startup(nested)
        self.assertTrue(link.is_file())
        self.assertEqual([entry.name for entry in nested.iterdir()], [link.name])


if __name__ == "__main__":
    unittest.main()
