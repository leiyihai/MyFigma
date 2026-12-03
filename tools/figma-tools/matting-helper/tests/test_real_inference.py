"""可选的真实 ISNet 推理冒烟：只有依赖与模型都存在时才运行。

这是唯一会加载 rembg / onnxruntime / pymatting 的测试；其余测试用假引擎，
默认不需要模型或推理环境。设置 MYFIGMA_MATTING_SKIP_REAL=1 可显式跳过。
"""

import importlib.util
import io
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting.config import default_model_path  # noqa: E402
from myfigma_matting.engine import IsnetEngine, MattingOutput, MattingSkipped  # noqa: E402

try:
    from PIL import Image, ImageDraw

    HAS_PIL = True
except ImportError:  # pragma: no cover
    HAS_PIL = False

DEPENDENCIES = ("numpy", "PIL", "onnxruntime", "rembg", "pymatting", "scipy")
MODEL_PATH = default_model_path()


def dependencies_available():
    try:
        return all(importlib.util.find_spec(name) is not None for name in DEPENDENCIES)
    except ModuleNotFoundError:  # pragma: no cover
        return False


REAL_ENABLED = (
    HAS_PIL
    and os.environ.get("MYFIGMA_MATTING_SKIP_REAL", "").strip() != "1"
    and dependencies_available()
    and MODEL_PATH.is_file()
)


@unittest.skipUnless(
    REAL_ENABLED,
    "需要 Pillow、rembg/onnxruntime/pymatting/scipy 与本机 ISNet 模型；缺失时跳过真实推理",
)
class RealInferenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = IsnetEngine(MODEL_PATH)

    def test_the_local_model_is_reported_as_ready(self):
        status = self.engine.status()
        self.assertEqual(status.state, "ready", status.message)
        self.assertEqual(status.model, "isnet")
        self.assertEqual(status.model_path, str(MODEL_PATH))

    def test_an_opaque_sample_returns_an_rgba_png_at_the_source_size(self):
        image = Image.new("RGB", (64, 64), (255, 255, 255))
        draw = ImageDraw.Draw(image)
        draw.ellipse((12, 12, 52, 52), fill=(220, 40, 40))
        buffer = io.BytesIO()
        image.save(buffer, "PNG")

        result = self.engine.process(buffer.getvalue(), "image/png")
        self.assertIsInstance(result, MattingOutput)
        self.assertEqual(result.png[:8], b"\x89PNG\r\n\x1a\n")
        with Image.open(io.BytesIO(result.png)) as decoded:
            self.assertEqual(decoded.mode, "RGBA")
            self.assertEqual(decoded.size, (64, 64))
            alpha = decoded.getchannel("A")
            self.assertGreater(alpha.getextrema()[1], 200)
            self.assertLess(alpha.getextrema()[0], 10)

    def test_a_transparent_sample_is_skipped_before_inference(self):
        image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        buffer = io.BytesIO()
        image.save(buffer, "PNG")
        result = self.engine.process(buffer.getvalue(), "image/png")
        self.assertIsInstance(result, MattingSkipped)
        self.assertEqual(result.reason, "existing-alpha")


if __name__ == "__main__":
    unittest.main()
