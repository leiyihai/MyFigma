"""移植算法的纯规则测试：精修阈值、透明跳过、收尾三步。

期望值来自 ArtistToolkit 源码公式的手算结果，不调用被测实现生成期望。
"""

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting import matting_core as core  # noqa: E402

try:
    import numpy as np
    from PIL import Image

    HAS_ARRAY_DEPS = True
except ImportError:  # pragma: no cover - 没有 numpy/Pillow 时只跑阈值用例
    HAS_ARRAY_DEPS = False


class MattingSwitchTests(unittest.TestCase):
    def test_refinement_stops_above_three_million_pixels(self):
        self.assertTrue(core.matting_enabled(3_000_000, core.MAX_MATTING_PIXELS))
        self.assertFalse(core.matting_enabled(3_000_001, core.MAX_MATTING_PIXELS))
        # 2048² = 4,194,304 像素按原工具规则不精修（注释里的 6M 不是代码行为）。
        self.assertFalse(core.matting_enabled(2048 * 2048, core.MAX_MATTING_PIXELS))

    def test_environment_can_force_refinement_on_or_off(self):
        for value in ("0", "off", "FALSE", "no", "none"):
            with mock.patch.dict(os.environ, {"MYFIGMA_MATTING_ALPHA_REFINE": value}):
                self.assertFalse(core.matting_enabled(64, core.MAX_MATTING_PIXELS), value)
        for value in ("1", "on", "true", "YES"):
            with mock.patch.dict(os.environ, {"MYFIGMA_MATTING_ALPHA_REFINE": value}):
                self.assertTrue(core.matting_enabled(10_000_000, core.MAX_MATTING_PIXELS), value)

    def test_the_refinement_tolerance_defaults_and_rejects_bad_values(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MYFIGMA_MATTING_RTOL", None)
            self.assertEqual(core.rtol(), 1e-5)
        for value, expected in (("1e-4", 1e-4), ("abc", 1e-5), ("0", 1e-5), ("-2", 1e-5)):
            with mock.patch.dict(os.environ, {"MYFIGMA_MATTING_RTOL": value}):
                self.assertEqual(core.rtol(), expected, value)


@unittest.skipUnless(HAS_ARRAY_DEPS, "需要 numpy 与 Pillow")
class TransparentSkipTests(unittest.TestCase):
    def image(self, transparent_pixels, alpha=0):
        array = np.full((5, 20, 4), 255, dtype=np.uint8)
        array[..., 0] = 120
        flat = array.reshape(-1, 4)
        for index in range(transparent_pixels):
            flat[index, 3] = alpha
        return Image.fromarray(array.reshape(5, 20, 4))

    def test_an_opaque_image_is_processed(self):
        self.assertFalse(core.is_transparent(self.image(0)))

    def test_four_percent_transparent_pixels_are_still_processed(self):
        self.assertFalse(core.is_transparent(self.image(4)))

    def test_five_percent_transparent_pixels_are_skipped(self):
        self.assertTrue(core.is_transparent(self.image(5)))

    def test_alpha_ten_does_not_count_but_alpha_nine_does(self):
        self.assertFalse(core.is_transparent(self.image(5, alpha=10)))
        self.assertTrue(core.is_transparent(self.image(5, alpha=9)))


@unittest.skipUnless(HAS_ARRAY_DEPS, "需要 numpy 与 Pillow")
class FinishTests(unittest.TestCase):
    def test_hardening_sets_the_interior_opaque_and_keeps_the_border(self):
        array = np.full((5, 5, 4), 200, dtype=np.uint8)
        result = np.asarray(core.finish(Image.fromarray(array), harden_px=1, bleed_px=0, trim=False))
        self.assertEqual(int(result[2, 2, 3]), 255)
        self.assertEqual(int(result[0, 0, 3]), 200)
        self.assertEqual(int(result[4, 4, 3]), 200)

    def test_edge_contrast_matches_the_documented_curve(self):
        values = core.apply_edge_contrast(np.array([0, 40, 89, 90, 165, 166, 255], dtype=np.uint8))
        self.assertEqual([int(value) for value in values], [0, 0, 0, 2, 252, 255, 255])

    def test_the_transition_band_keeps_far_colours_and_drops_background_near_ones(self):
        alpha = np.array([[0, 10, 100, 200, 250]], dtype=np.uint8)
        near = np.zeros((1, 5, 3), dtype=np.uint8)
        near[:] = (12, 12, 12)
        background = np.array([12, 12, 12], dtype=np.float32)
        trimmed = core.trim_background_fringe(alpha, near, background)
        self.assertEqual([int(value) for value in trimmed[0]], [0, 0, 0, 0, 250])

        far = np.full((1, 5, 3), 255, dtype=np.uint8)
        kept = core.trim_background_fringe(alpha, far, background)
        self.assertEqual([int(value) for value in kept[0]], [0, 10, 100, 200, 250])

    def test_a_uniform_border_has_a_background_colour_and_noise_does_not(self):
        image = np.full((16, 16, 3), 240, dtype=np.uint8)
        background, spread = core.background_color(image)
        self.assertIsNotNone(background)
        self.assertEqual([int(value) for value in background], [240, 240, 240])
        self.assertEqual(spread, 0.0)

        noise = np.random.default_rng(0).integers(0, 256, size=(16, 16, 3), dtype=np.uint8)
        background, spread = core.background_color(noise)
        self.assertIsNone(background)
        self.assertGreater(spread, 16.0)


if __name__ == "__main__":
    unittest.main()
