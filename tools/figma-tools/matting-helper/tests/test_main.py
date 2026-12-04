"""命令行入口：启动输出只指向令牌文件，绝不把令牌打印到控制台。"""

import contextlib
import io
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting import __main__ as cli  # noqa: E402
from myfigma_matting import startup  # noqa: E402


class FakeServer:
    server_address = ("127.0.0.1", 38474)

    def serve_forever(self):
        return None

    def server_close(self):
        return None


class MainOutputTests(unittest.TestCase):
    def run_cli(self):
        output = io.StringIO()
        with tempfile.TemporaryDirectory() as folder:
            arguments = [
                "--data-dir", folder,
                # 不存在的模型：状态只报 missing-model，不加载推理依赖。
                "--model", str(Path(folder) / "missing.onnx"),
            ]
            with mock.patch.object(cli, "create_server", return_value=FakeServer()):
                with contextlib.redirect_stdout(output):
                    code = cli.main(arguments)
            token_path = Path(folder) / "token"
            token = token_path.read_text(encoding="ascii").strip()
        return code, output.getvalue(), token, token_path

    def test_startup_prints_the_token_file_instead_of_the_token(self):
        code, output, token, token_path = self.run_cli()

        self.assertEqual(code, 0)
        self.assertNotIn(token, output, "the pairing token must never be printed")
        self.assertNotIn("PAIRING TOKEN", output)
        self.assertIn("令牌文件", output)
        self.assertIn(str(token_path), output)
        self.assertIn("令牌只从令牌文件读取", output)


class StartupCommandTests(unittest.TestCase):
    """`--install-startup` / `--uninstall-startup` 只操作启动文件夹，不启动助手。"""

    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix="myfigma-startup-cli-"))
        self.addCleanup(shutil.rmtree, self.folder, True)

    def run_cli(self, arguments):
        output = io.StringIO()
        errors = io.StringIO()
        with mock.patch.object(cli, "create_server") as create_server:
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                code = cli.main(arguments)
        return code, output.getvalue(), errors.getvalue(), create_server

    def test_install_then_uninstall_startup_never_starts_the_helper(self):
        with mock.patch.object(startup, "install_startup", wraps=startup.install_startup) as install:
            code, output, _errors, create_server = self.run_cli(
                ["--install-startup", "--startup-dir", str(self.folder)]
            )
        self.assertEqual(code, 0, output)
        create_server.assert_not_called()
        install.assert_called_once()
        link = self.folder / startup.SHORTCUT_NAME
        self.assertTrue(link.is_file())
        self.assertIn("登录自启", output)
        self.assertIn(str(link), output)
        self.assertIn("--uninstall-startup", output)

        code, output, _errors, create_server = self.run_cli(
            ["--uninstall-startup", "--startup-dir", str(self.folder)]
        )
        self.assertEqual(code, 0, output)
        create_server.assert_not_called()
        self.assertFalse(link.exists())
        self.assertIn("已卸载", output)

    def test_uninstall_without_an_installed_shortcut_is_not_an_error(self):
        code, output, _errors, create_server = self.run_cli(
            ["--uninstall-startup", "--startup-dir", str(self.folder)]
        )
        self.assertEqual(code, 0, output)
        create_server.assert_not_called()
        self.assertIn("无需卸载", output)

    def test_install_and_uninstall_together_is_rejected(self):
        code, _output, errors, create_server = self.run_cli(
            ["--install-startup", "--uninstall-startup", "--startup-dir", str(self.folder)]
        )
        self.assertEqual(code, 2)
        create_server.assert_not_called()
        self.assertIn("不能同时", errors)

    def test_an_install_failure_is_reported_and_manual_start_still_works(self):
        with mock.patch.object(startup, "install_startup", side_effect=OSError("拒绝访问")):
            code, _output, errors, create_server = self.run_cli(
                ["--install-startup", "--startup-dir", str(self.folder)]
            )
        self.assertEqual(code, 1)
        create_server.assert_not_called()
        self.assertIn("拒绝访问", errors)
        self.assertIn("手动启动", errors)


if __name__ == "__main__":
    unittest.main()
