"""纯色底素材的智能抠图分支：白/黑底改走底色反解，其余仍走 ISNet。"""

import io
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting.matting_core import chroma_matting, flat_background  # noqa: E402

try:
    from PIL import Image

    HAS_PIL = True
except ImportError:  # pragma: no cover - 没有 Pillow 时跳过图像用例
    HAS_PIL = False


def png_bytes(image):
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


@unittest.skipUnless(HAS_PIL, "需要 Pillow")
class FlatBackgroundTests(unittest.TestCase):
    def test_a_white_border_is_detected_as_a_white_background(self):
        image = Image.new("RGBA", (32, 32), (255, 255, 255, 255))
        for x in range(12, 20):
            for y in range(12, 20):
                image.putpixel((x, y), (200, 40, 10, 255))
        background = flat_background(image)
        self.assertIsNotNone(background)
        self.assertGreaterEqual(min(background), 0.98)

    def test_a_black_border_is_detected_as_a_black_background(self):
        image = Image.new("RGBA", (32, 32), (0, 0, 0, 255))
        image.putpixel((16, 16), (250, 220, 30, 255))
        background = flat_background(image)
        self.assertIsNotNone(background)
        self.assertLessEqual(max(background), 0.02)

    def test_a_uniform_coloured_border_is_left_to_the_model(self):
        image = Image.new("RGBA", (32, 32), (40, 120, 200, 255))
        image.putpixel((16, 16), (250, 220, 30, 255))
        self.assertIsNone(flat_background(image))

    def test_a_mid_grey_border_is_left_to_the_model(self):
        image = Image.new("RGBA", (32, 32), (128, 128, 128, 255))
        self.assertIsNone(flat_background(image))

    def test_a_non_uniform_border_is_left_to_the_model(self):
        image = Image.new("RGBA", (32, 32), (255, 255, 255, 255))
        pixels = image.load()
        for x in range(32):
            for y in range(4):
                pixels[x, y] = (255, max(0, 255 - x * 8), 255, 255)
        self.assertIsNone(flat_background(image))

    def test_a_partly_transparent_border_is_left_to_the_skip_rule(self):
        image = Image.new("RGBA", (32, 32), (255, 255, 255, 255))
        image.putpixel((0, 0), (255, 255, 255, 200))
        self.assertIsNone(flat_background(image))


@unittest.skipUnless(HAS_PIL, "需要 Pillow")
class ChromaMattingTests(unittest.TestCase):
    def test_white_background_pixels_become_transparent(self):
        image = Image.new("RGBA", (2, 2), (255, 255, 255, 255))
        image.putpixel((1, 1), (255, 0, 0, 255))
        out = chroma_matting(image, (1.0, 1.0, 1.0)).convert("RGBA")
        self.assertEqual(out.size, (2, 2))
        self.assertEqual(out.getpixel((0, 0)), (0, 0, 0, 0))
        self.assertEqual(out.getpixel((1, 1)), (255, 0, 0, 255))

    def test_black_background_pixels_become_transparent(self):
        image = Image.new("RGBA", (2, 2), (0, 0, 0, 255))
        image.putpixel((0, 0), (255, 255, 255, 255))
        out = chroma_matting(image, (0.0, 0.0, 0.0)).convert("RGBA")
        self.assertEqual(out.getpixel((1, 1)), (0, 0, 0, 0))
        self.assertEqual(out.getpixel((0, 0)), (255, 255, 255, 255))

    def test_a_half_covered_pixel_keeps_its_colour_and_partial_alpha(self):
        image = Image.new("RGBA", (1, 1), (255, 128, 128, 255))
        out = chroma_matting(image, (1.0, 1.0, 1.0)).convert("RGBA")
        red, green, blue, alpha = out.getpixel((0, 0))
        self.assertEqual((red, green, blue, alpha), (255, 0, 0, 127))


@unittest.skipUnless(HAS_PIL, "需要 Pillow")
class EngineStrategyTests(unittest.TestCase):
    def engine(self, *, session_calls=None, matting_fn=None, factory=None):
        from myfigma_matting.engine import IsnetEngine

        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        model = Path(folder.name) / "isnet-general-use.onnx"
        model.write_bytes(b"model")
        calls = session_calls if session_calls is not None else []

        def refusing_factory(path):
            calls.append(path)
            raise AssertionError("纯色底不应创建推理会话")

        class FakeSession:
            pass

        return IsnetEngine(
            model,
            session_factory=factory or refusing_factory,
            matting_fn=matting_fn,
            dependency_probe=lambda: None,
        )

    def test_a_white_background_source_uses_the_chroma_strategy_without_a_session(self):
        engine = self.engine()
        source = Image.new("RGBA", (16, 16), (255, 255, 255, 255))
        source.putpixel((8, 8), (255, 0, 0, 255))
        result = engine.process(png_bytes(source), "image/png")
        self.assertEqual(result.strategy, "chroma")
        with Image.open(io.BytesIO(result.png)) as decoded:
            self.assertEqual(decoded.mode, "RGBA")
            self.assertEqual(decoded.size, (16, 16))
            self.assertEqual(decoded.convert("RGBA").getpixel((8, 8)), (255, 0, 0, 255))
            self.assertEqual(decoded.convert("RGBA").getpixel((0, 0))[3], 0)

    def test_a_non_flat_source_still_uses_the_model(self):
        seen = []

        def fake_matting(image, session):
            seen.append(image.size)
            return image.convert("RGBA")

        engine = self.engine(matting_fn=fake_matting, factory=lambda path: object())
        source = Image.new("RGBA", (16, 16), (40, 120, 200, 255))
        result = engine.process(png_bytes(source), "image/png")
        self.assertEqual(result.strategy, "isnet")
        self.assertEqual(seen, [(16, 16)])
