"""助手配置与配对令牌的测试。"""

import os
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting.config import load_config  # noqa: E402
from myfigma_matting.token import TOKEN_BYTES, load_or_create_token  # noqa: E402


class TokenTests(unittest.TestCase):
    def test_first_start_creates_a_32_byte_hex_token_in_the_data_folder(self):
        with TemporaryDirectory() as folder:
            token, created = load_or_create_token(Path(folder))
            self.assertTrue(created)
            self.assertRegex(token, r"^[0-9a-f]{64}$")
            self.assertEqual((Path(folder) / "token").read_text(encoding="ascii").strip(), token)
        self.assertEqual(TOKEN_BYTES, 32)

    def test_a_later_start_reuses_the_saved_token(self):
        with TemporaryDirectory() as folder:
            first, first_created = load_or_create_token(Path(folder))
            second, second_created = load_or_create_token(Path(folder))
        self.assertTrue(first_created)
        self.assertFalse(second_created)
        self.assertEqual(first, second)

    def test_a_corrupt_token_file_is_replaced_so_the_helper_still_works(self):
        with TemporaryDirectory() as folder:
            (Path(folder) / "token").write_text("not-a-token", encoding="ascii")
            token, created = load_or_create_token(Path(folder))
            self.assertTrue(created)
            self.assertRegex(token, r"^[0-9a-f]{64}$")


class ConfigTests(unittest.TestCase):
    def test_defaults_listen_on_loopback_38474_and_use_the_user_model_cache(self):
        env = {"LOCALAPPDATA": r"C:\Users\tester\AppData\Local"}
        config = load_config([], env=env)
        self.assertEqual(config.host, "127.0.0.1")
        self.assertEqual(config.port, 38474)
        self.assertEqual(config.data_dir, Path(r"C:\Users\tester\AppData\Local\MyFigmaMatting"))
        self.assertEqual(config.model_path, Path.home() / ".u2net" / "isnet-general-use.onnx")

    def test_environment_and_cli_can_move_the_model_data_folder_and_port(self):
        with TemporaryDirectory() as folder:
            env = {
                "LOCALAPPDATA": folder,
                "MYFIGMA_MATTING_MODEL": str(Path(folder) / "env-model.onnx"),
                "MYFIGMA_MATTING_DATA_DIR": str(Path(folder) / "env-data"),
                "MYFIGMA_MATTING_PORT": "40000",
            }
            config = load_config(
                ["--port", "40001", "--model", str(Path(folder) / "cli-model.onnx"),
                 "--data-dir", str(Path(folder) / "cli-data")],
                env=env,
            )
        self.assertEqual(config.port, 40001)
        self.assertEqual(config.model_path, Path(folder) / "cli-model.onnx")
        self.assertEqual(config.data_dir, Path(folder) / "cli-data")

        env = {"LOCALAPPDATA": folder, "MYFIGMA_MATTING_PORT": "40000",
               "MYFIGMA_MATTING_MODEL": str(Path(folder) / "env-model.onnx")}
        config = load_config([], env=env)
        self.assertEqual(config.port, 40000)
        self.assertEqual(config.model_path, Path(folder) / "env-model.onnx")

    def test_an_invalid_port_is_rejected_instead_of_falling_back_silently(self):
        for value in ("0", "70000", "abc", "-1"):
            with self.assertRaises(ValueError, msg=value):
                load_config(["--port", value], env={"LOCALAPPDATA": os.getcwd()})

    def test_the_default_data_folder_still_exists_without_localappdata(self):
        config = load_config([], env={})
        self.assertEqual(config.data_dir, Path.home() / ".myfigma-matting")


if __name__ == "__main__":
    unittest.main()
