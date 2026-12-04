"""命令行入口：启动输出只指向令牌文件，绝不把令牌打印到控制台。"""

import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting import __main__ as cli  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()
