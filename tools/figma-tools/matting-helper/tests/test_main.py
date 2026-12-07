"""命令行入口：启动输出只指向令牌文件，绝不把令牌打印到控制台。"""

import contextlib
import io
import shutil
import sys
import tempfile
import threading
import time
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

    def shutdown(self):
        return None

    def server_close(self):
        return None


class BlockingServer(FakeServer):
    """模拟真实服务：serve_forever 阻塞，直到托盘退出回调调用 shutdown。"""

    def __init__(self):
        self.stopped = threading.Event()
        self.shutdown_calls = 0

    def serve_forever(self):
        self.stopped.wait(5)

    def shutdown(self):
        self.shutdown_calls += 1
        self.stopped.set()


class MainOutputTests(unittest.TestCase):
    def run_cli(self):
        output = io.StringIO()
        with tempfile.TemporaryDirectory() as folder:
            arguments = [
                "--data-dir", folder,
                # 不存在的模型：状态只报 missing-model，不加载推理依赖。
                "--model", str(Path(folder) / "missing.onnx"),
                # 自动化不创建真实托盘：默认在 Windows 开启，统一显式关闭。
                "--no-tray",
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


class TrayWiringTests(unittest.TestCase):
    """托盘默认启用、可显式关闭；退出回调关闭端口并让 main 正常返回。"""

    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix="myfigma-tray-cli-"))
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.created = []

    def argument(self):
        return [
            "--data-dir", str(self.folder),
            "--model", str(self.folder / "missing.onnx"),
        ]

    def fake_tray(self, available=True):
        created = self.created

        class FakeTray:
            def __init__(self, on_exit, *, on_copy_token):
                self.on_exit = on_exit
                self.on_copy_token = on_copy_token
                self.started = False
                self.stopped = False
                self.available = available
                created.append(self)

            def start(self):
                self.started = True
                return self.available

            def stop(self):
                self.stopped = True

        return FakeTray

    def test_tray_exit_shuts_the_server_down_and_main_returns(self):
        server = BlockingServer()
        output = io.StringIO()

        def trigger_exit():
            deadline = time.monotonic() + 5
            while not self.created and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(len(self.created), 1, "main 必须创建托盘")
            self.created[0].on_exit()

        thread = threading.Thread(target=trigger_exit, daemon=True)
        thread.start()
        with mock.patch.object(cli, "create_server", return_value=server), \
                mock.patch.object(cli, "Tray", self.fake_tray()), \
                contextlib.redirect_stdout(output):
            code = cli.main(self.argument() + ["--tray"])
        thread.join(5)

        self.assertEqual(code, 0)
        self.assertEqual(server.shutdown_calls, 1, "托盘退出必须关闭端口")
        self.assertTrue(server.stopped.is_set())
        self.assertTrue(self.created[0].started)
        self.assertTrue(self.created[0].stopped)
        self.assertIn("退出", output.getvalue())

    def test_copy_pairing_token_sends_the_active_token_to_clipboard_without_a_newline(self):
        data_dir = self.folder / "自定义 令牌目录"
        server = mock.Mock(spec=FakeServer(), wraps=FakeServer())
        server.server_address = FakeServer.server_address

        def choose_copy_token():
            self.created[0].on_copy_token()

        server.serve_forever.side_effect = choose_copy_token
        with mock.patch.object(cli, "create_server", return_value=server) as create_server, \
                mock.patch.object(cli, "Tray", self.fake_tray()), \
                mock.patch.object(cli.subprocess, "CREATE_NO_WINDOW", 0x08000000, create=True), \
                mock.patch.object(cli.subprocess, "run") as copy:
            code = cli.main(self.argument() + ["--data-dir", str(data_dir), "--tray"])

        self.assertEqual(code, 0)
        copy.assert_called_once()
        executable, = copy.call_args.args[0]
        self.assertEqual(Path(executable).name, "clip.exe")
        self.assertEqual(copy.call_args.kwargs["creationflags"], 0x08000000)
        active_token = create_server.call_args.args[1]
        self.assertTrue(copy.call_args.kwargs["input"] == active_token.encode("ascii"))
        self.assertNotIn(active_token, executable)
        server.shutdown.assert_not_called()

    def test_no_tray_flag_never_creates_a_tray(self):
        with mock.patch.object(cli, "create_server", return_value=FakeServer()), \
                mock.patch.object(cli, "Tray", self.fake_tray()):
            code = cli.main(self.argument() + ["--no-tray"])
        self.assertEqual(code, 0)
        self.assertEqual(self.created, [], "--no-tray 不应创建托盘")

    def test_a_tray_that_cannot_start_degrades_and_keeps_serving(self):
        errors = io.StringIO()
        with mock.patch.object(cli, "create_server", return_value=FakeServer()), \
                mock.patch.object(cli, "Tray", self.fake_tray(available=False)), \
                contextlib.redirect_stderr(errors):
            code = cli.main(self.argument() + ["--tray"])
        self.assertEqual(code, 0, "托盘不可用不能影响服务")
        self.assertTrue(self.created[0].started)
        self.assertIn("降级", errors.getvalue())

    def test_both_tray_flags_are_rejected(self):
        with mock.patch.object(cli, "create_server") as create_server:
            code = cli.main(self.argument() + ["--tray", "--no-tray"])
        self.assertEqual(code, 2)
        create_server.assert_not_called()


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
