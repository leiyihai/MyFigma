"""引擎状态与单张处理测试：不加载 rembg 会话，只注入假会话和假推理。"""

import io
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting.engine import (  # noqa: E402
    EngineUnavailableError,
    InvalidImageError,
    IsnetEngine,
    MattingSkipped,
    ModelMissingError,
)

try:
    from PIL import Image

    HAS_PIL = True
except ImportError:  # pragma: no cover - 仅在没有 Pillow 的环境跳过图像用例
    HAS_PIL = False


class FakeSession:
    def predict(self, image):
        raise AssertionError("假会话不应真的推理")


def png_bytes(image):
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


def solid_image(size=(8, 6), color=(200, 30, 30, 255)):
    return Image.new("RGBA", size, color)


class StatusTests(unittest.TestCase):
    def test_a_missing_model_file_is_reported_without_creating_a_session(self):
        created = []
        with TemporaryDirectory() as folder:
            model = Path(folder) / "isnet-general-use.onnx"
            engine = IsnetEngine(
                model,
                session_factory=lambda path: created.append(path) or FakeSession(),
                dependency_probe=lambda: None,
            )
            status = engine.status()
        self.assertEqual(status.state, "missing-model")
        self.assertEqual(status.model, "isnet")
        self.assertEqual(status.model_path, str(model))
        self.assertIn("不会自动下载", status.message)
        self.assertEqual(created, [])

    def test_a_present_model_with_dependencies_is_ready(self):
        with TemporaryDirectory() as folder:
            model = Path(folder) / "isnet-general-use.onnx"
            model.write_bytes(b"model")
            engine = IsnetEngine(model, dependency_probe=lambda: None)
            status = engine.status()
        self.assertEqual(status.state, "ready")
        self.assertEqual(status.message, "")

    def test_missing_dependencies_are_reported_separately_from_a_missing_model(self):
        with TemporaryDirectory() as folder:
            model = Path(folder) / "isnet-general-use.onnx"
            model.write_bytes(b"model")
            engine = IsnetEngine(model, dependency_probe=lambda: "缺少 rembg（pip install rembg）")
            status = engine.status()
        self.assertEqual(status.state, "unavailable")
        self.assertIn("rembg", status.message)
        self.assertNotIn("不会自动下载", status.message)

    def test_a_failed_session_is_cached_as_unavailable(self):
        with TemporaryDirectory() as folder:
            model = Path(folder) / "isnet-general-use.onnx"
            model.write_bytes(b"model")

            def broken_session(path):
                raise OSError("模型文件损坏")

            engine = IsnetEngine(model, session_factory=broken_session, dependency_probe=lambda: None)
            self.assertEqual(engine.status().state, "ready")
            with self.assertRaises(EngineUnavailableError):
                engine.process(png_bytes(solid_image()), "image/png")
            status = engine.status()
        self.assertEqual(status.state, "unavailable")
        self.assertIn("模型文件损坏", status.message)

    def test_a_model_that_disappears_after_startup_blocks_processing(self):
        with TemporaryDirectory() as folder:
            model = Path(folder) / "isnet-general-use.onnx"
            model.write_bytes(b"model")
            engine = IsnetEngine(model, dependency_probe=lambda: None)
            model.unlink()
            self.assertEqual(engine.status().state, "missing-model")
            with self.assertRaises(ModelMissingError):
                engine.process(png_bytes(solid_image()), "image/png")


@unittest.skipUnless(HAS_PIL, "需要 Pillow 生成测试图片")
class ProcessTests(unittest.TestCase):
    def engine(self, matting_fn=None, session_factory=None, calls=None):
        self.folder = TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        model = Path(self.folder.name) / "isnet-general-use.onnx"
        model.write_bytes(b"model")
        self.session_calls = calls if calls is not None else []
        factory = session_factory or (lambda path: self.session_calls.append(path) or FakeSession())
        return IsnetEngine(
            model,
            session_factory=factory,
            matting_fn=matting_fn,
            dependency_probe=lambda: None,
        )

    def test_a_transparent_source_is_skipped_before_any_session_or_inference(self):
        engine = self.engine()
        image = solid_image()
        pixels = image.load()
        for x in range(image.width):
            for y in range(image.height):
                pixels[x, y] = (10, 10, 10, 0)
        result = engine.process(png_bytes(image), "image/png")
        self.assertIsInstance(result, MattingSkipped)
        self.assertEqual(result.reason, "existing-alpha")
        self.assertIn("透明", result.message)
        self.assertEqual(self.session_calls, [])

    def test_a_successful_run_returns_an_rgba_png_with_the_source_size(self):
        def fake_matting(image, session):
            return image.convert("RGBA")

        engine = self.engine(matting_fn=fake_matting)
        source = solid_image(size=(8, 6))
        result = engine.process(png_bytes(source), "image/png")
        self.assertEqual(result.png[:8], b"\x89PNG\r\n\x1a\n")
        with Image.open(io.BytesIO(result.png)) as decoded:
            self.assertEqual(decoded.mode, "RGBA")
            self.assertEqual(decoded.size, (8, 6))
        self.assertEqual(len(self.session_calls), 1)

    def test_the_model_session_is_created_lazily_only_once(self):
        def fake_matting(image, session):
            return image.convert("RGBA")

        engine = self.engine(matting_fn=fake_matting)
        source = png_bytes(solid_image())
        engine.process(source, "image/png")
        engine.process(source, "image/png")
        self.assertEqual(len(self.session_calls), 1)

    def test_jpeg_sources_are_decoded_as_well(self):
        def fake_matting(image, session):
            return image.convert("RGBA")

        engine = self.engine(matting_fn=fake_matting)
        source = io.BytesIO()
        solid_image().convert("RGB").save(source, "JPEG")
        result = engine.process(source.getvalue(), "image/jpeg")
        with Image.open(io.BytesIO(result.png)) as decoded:
            self.assertEqual(decoded.size, (8, 6))

    def test_a_non_image_body_is_a_bad_request(self):
        engine = self.engine(matting_fn=lambda image, session: image)
        with self.assertRaises(InvalidImageError):
            engine.process(b"not an image", "image/png")


if __name__ == "__main__":
    unittest.main()
