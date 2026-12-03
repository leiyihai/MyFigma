"""智能抠图算法：移植自 ArtistToolkit 的 ``tools/ai_matting/core.py``、
``tools/matting_refine.py`` 与 ``tools/ort_ep.py``。

来源与许可
----------
算法与编排逻辑取自本机 ArtistToolkit（内部工具）：其仓库未声明开源许可，
按默认版权规则「保留所有权利」，因此这里只在 MyFigma 本机工具箱内部复用，
不对内分发以外的场景授权；移植保持原有默认值与执行顺序（含 3,000,000 像素
精修上限、``finish`` 收尾默认开启）。第三方依赖各自的许可：

- rembg：MIT。ISNet 前/后处理直接复用 rembg 的 ``DisSession``，
  不重写 ``normalize`` / ``predict``，保证掩膜数值基线不变。
- PyMatting：MIT。闭式 alpha 与前景估计直接调用其实现，不手写求解器。
- SciPy：BSD-3-Clause；NumPy：BSD-3-Clause；Pillow：MIT-CMU。
- ISNet 模型权重来自 rembg 发布件，权重本身的上游许可未在本地资料中核实；
  本仓库不下载、不提交模型文件。

与 ArtistToolkit 的差异（有意为之）：
- 去掉 birefnet 的自动下载逻辑，只使用配置的本机模型文件；
- 精修/设备开关改用 ``MYFIGMA_MATTING_*`` 环境变量，默认行为与原来一致；
- 去掉批量计数的历史 bug，只保留单张 ``matting``。
"""

from __future__ import annotations

import os

# 超过该像素数关闭 alpha 精修；与 ArtistToolkit 代码常量一致（注释里的 6M 不是行为）。
MAX_MATTING_PIXELS = 3_000_000
ALPHA_MATTING_FOREGROUND = 230
ALPHA_MATTING_BACKGROUND = 20
ALPHA_MATTING_ERODE = 5

MODEL_KEY = "isnet-general-use"

_FALSE = {"0", "off", "false", "no", "none"}
_TRUE = {"1", "on", "true", "yes"}

CPU_ONLY = frozenset({"birefnet-general"})
_ALIASES = {
    "dml": "DmlExecutionProvider",
    "directml": "DmlExecutionProvider",
    "cuda": "CUDAExecutionProvider",
    "rocm": "ROCMExecutionProvider",
    "cpu": "CPUExecutionProvider",
}
_GPU_ORDER = ("DmlExecutionProvider", "CUDAExecutionProvider", "ROCMExecutionProvider")
_LABELS = {
    "DmlExecutionProvider": "DirectML(GPU)",
    "CUDAExecutionProvider": "CUDA(GPU)",
    "ROCMExecutionProvider": "ROCm(GPU)",
    "CPUExecutionProvider": "CPU",
}

_sessions: dict[tuple[str, str, tuple[str, ...]], object] = {}
_broken: set[str] = set()


def matting_enabled(pixels: int, threshold: int) -> bool:
    """按环境变量与像素数决定是否做 alpha 精修（默认沿用像素阈值）。"""
    mode = os.environ.get("MYFIGMA_MATTING_ALPHA_REFINE", "").strip().lower()
    if mode in _FALSE:
        return False
    if mode in _TRUE:
        return True
    return pixels <= threshold


def rtol() -> float:
    try:
        value = float(os.environ.get("MYFIGMA_MATTING_RTOL", "1e-5"))
    except (TypeError, ValueError):
        return 1e-5
    return value if value > 0 else 1e-5


def is_transparent(img) -> bool:
    """已有透明背景（alpha<10 的像素占比 ≥5%）时按原工具规则跳过。"""
    import numpy as np

    alpha = np.array(img)[:, :, 3]
    return (alpha < 10).sum() / alpha.size >= 0.05


def matting(img, session, log=None):
    """去除背景并收尾，返回新的 RGBA 图（与 ArtistToolkit ``matting`` 同序）。"""
    use_matting = matting_enabled(img.size[0] * img.size[1], MAX_MATTING_PIXELS)
    if use_matting:
        out = refine_cutout(
            img,
            session,
            foreground_threshold=ALPHA_MATTING_FOREGROUND,
            background_threshold=ALPHA_MATTING_BACKGROUND,
            erode_size=ALPHA_MATTING_ERODE,
            log=log,
        )
    else:
        from rembg import remove

        out = remove(img, session=session, alpha_matting=False)
    return finish(out)


def refine_cutout(img, session, foreground_threshold=230, background_threshold=20,
                  erode_size=5, tolerance=None, log=None):
    """模型掩膜 → alpha 精修 → RGBA 图；精修异常时退回普通抠图，不阻断处理。"""
    from rembg.bg import fix_image_orientation, naive_cutout

    if tolerance is None:
        tolerance = rtol()
    img = fix_image_orientation(img)
    mask = session.predict(img)[0]
    try:
        return _refine(img, mask, foreground_threshold, background_threshold, erode_size, tolerance)
    except Exception as exc:  # noqa: BLE001 - pymatting 对退化 trimap 会抛 ValueError
        if log:
            log(f"  alpha 精修失败({exc})，改用普通抠图")
        return naive_cutout(img, mask)


def _refine(img, mask, foreground_threshold, background_threshold, erode_size, tolerance):
    from pymatting import estimate_alpha_cf, estimate_foreground_ml, stack_images
    from scipy.ndimage import binary_erosion
    import numpy as np
    from PIL import Image

    if img.mode in ("RGBA", "CMYK"):
        img = img.convert("RGB")

    img_array = np.asarray(img)
    mask_array = np.asarray(mask)

    is_foreground = mask_array > foreground_threshold
    is_background = mask_array < background_threshold

    structure = np.ones((erode_size, erode_size), dtype=np.uint8) if erode_size > 0 else None
    if structure is not None:
        is_foreground = binary_erosion(is_foreground, structure=structure)
        is_background = binary_erosion(is_background, structure=structure, border_value=1)

    trimap = np.full(mask_array.shape, dtype=np.uint8, fill_value=128)
    trimap[is_foreground] = 255
    trimap[is_background] = 0

    img_normalized = img_array / 255.0
    trimap_normalized = trimap / 255.0

    alpha = estimate_alpha_cf(img_normalized, trimap_normalized, cg_kwargs={"rtol": tolerance})
    foreground = estimate_foreground_ml(img_normalized, alpha)
    cutout = stack_images(foreground, alpha)
    cutout = np.clip(cutout * 255, 0, 255).astype(np.uint8)
    return Image.fromarray(cutout)


def apply_edge_contrast(alpha):
    """把整张 alpha 按 ``(a/255-0.35)/0.30`` 曲线收窄（ArtistToolkit 原公式）。"""
    import numpy as np

    values = np.asarray(alpha).astype(np.float32)
    curved = np.clip((values / 255.0 - 0.35) / 0.30, 0, 1) * 255
    return curved.astype(np.uint8)


def background_color(rgb, band=8, max_spread=16.0):
    """从图像四周估一个纯色背景；背景不够纯时返回 ``(None, spread)``。"""
    import numpy as np

    border = np.concatenate(
        [
            rgb[:band].reshape(-1, 3),
            rgb[-band:].reshape(-1, 3),
            rgb[:, :band].reshape(-1, 3),
            rgb[:, -band:].reshape(-1, 3),
        ]
    ).astype(np.float32)
    median = np.median(border, axis=0)
    spread = float(np.percentile(np.abs(border - median).max(axis=1), 95))
    if spread > max_spread:
        return None, spread
    return median, spread


def trim_background_fringe(alpha, rgb, background, edge_width=25.0, low=5 / 255, high=242 / 255):
    """把过渡带里近似背景色的半透明像素压掉。"""
    import numpy as np

    distance = np.abs(rgb.astype(np.float32) - np.asarray(background, dtype=np.float32)).max(axis=-1)
    factor = np.clip(distance / edge_width, 0.0, 1.0)
    band = (alpha > low * 255) & (alpha < high * 255)
    return np.where(band, alpha * factor, alpha).astype(np.uint8)


def finish(rgba, harden_px=3, bleed_px=3, trim=True, edge_contrast=True):
    """收尾三步：背景去边、内部填实、颜色外扩（原工具默认全部开启）。

    注意 ``alpha`` 的视图/拷贝语义与 ArtistToolkit 一致：只有纯色背景去边会重新
    绑定 ``alpha``，之后 ``solid`` 用的是硬化前的值；否则 ``solid`` 看到硬化后的值。
    """
    import numpy as np
    from PIL import Image
    from scipy.ndimage import binary_erosion, distance_transform_edt

    arr = np.asarray(rgba).astype(np.uint8).copy()
    alpha = arr[..., 3]

    if trim:
        background, _spread = background_color(arr[..., :3])
        if background is not None:
            alpha = trim_background_fringe(alpha, arr[..., :3], background)
            if edge_contrast:
                alpha = apply_edge_contrast(alpha)
            arr[..., 3] = alpha

    if harden_px > 0 and (alpha > 8).any():
        core = binary_erosion(alpha > 8, structure=np.ones((3, 3), bool), iterations=harden_px)
        arr[..., 3] = np.where(core, 255, alpha)

    solid = alpha > 200
    if bleed_px > 0 and solid.any() and not solid.all():
        distance, (iy, ix) = distance_transform_edt(~solid, return_indices=True)
        nearest = arr[..., :3][iy, ix]
        take = (~solid & (distance <= bleed_px))[..., None]
        arr[..., :3] = np.where(take, nearest, arr[..., :3])

    return Image.fromarray(arr)


def available_providers() -> set[str]:
    try:
        import onnxruntime as ort

        return set(ort.get_available_providers())
    except Exception:  # noqa: BLE001 - 缺 DLL 时 get_available_providers 也可能抛
        return set()


def providers_for(model: str) -> list[str]:
    """该模型应使用的执行提供器链（首选在前，CPU 兜底）。"""
    if model in CPU_ONLY:
        return ["CPUExecutionProvider"]

    forced = os.environ.get("MYFIGMA_MATTING_ORT_PROVIDERS", "").strip()
    chain: list[str] = []
    if forced:
        for raw in forced.split(","):
            name = _ALIASES.get(raw.strip().lower(), raw.strip())
            if name and name not in chain:
                chain.append(name)
    else:
        available = available_providers()
        chain = [provider for provider in _GPU_ORDER if provider in available]

    chain = [provider for provider in chain if provider not in _broken and provider != "CPUExecutionProvider"]
    if not chain:
        return ["CPUExecutionProvider"]
    return [chain[0], "CPUExecutionProvider"]


def create_isnet_session(model_path, model: str = MODEL_KEY, log=None):
    """惰性创建并缓存 rembg ISNet 会话；GPU 建不起来时回退 CPU。"""
    chain = providers_for(model)
    key = (model, str(model_path), tuple(chain))
    cached = _sessions.get(key)
    if cached is not None:
        return cached

    import onnxruntime as ort
    from rembg.sessions.dis_general_use import DisSession

    class ConfiguredIsnetSession(DisSession):
        configured_model_path = str(model_path)

        @classmethod
        def download_models(cls, *args, **kwargs):
            # 只使用配置好的本机模型文件：缺失时就报错，绝不下载。
            return str(model_path)

    options = ort.SessionOptions()
    if "OMP_NUM_THREADS" in os.environ:
        threads = int(os.environ["OMP_NUM_THREADS"])
        options.inter_op_num_threads = threads
        options.intra_op_num_threads = threads

    try:
        session = ConfiguredIsnetSession(model, options, providers=chain)
    except Exception as exc:  # noqa: BLE001 - ORT 的报错常带乱码，统一兜住
        if chain[0] == "CPUExecutionProvider":
            raise
        _broken.add(chain[0])
        if log:
            log(f"  {_LABELS.get(chain[0], chain[0])} 建会话失败，已回退 CPU（{exc}）")
        return create_isnet_session(model_path, model=model, log=log)

    used = list(session.inner_session.get_providers())
    if chain[0] != "CPUExecutionProvider" and chain[0] not in used:
        # ORT 在提供器加载失败时会静默退回 CPU
        _broken.add(chain[0])
        if log:
            log(f"  {_LABELS.get(chain[0], chain[0])} 不可用，已回退 CPU")
    _sessions[key] = session
    return session


def device(session) -> str:
    """会话实际使用的设备名，供启动日志使用。"""
    try:
        used = list(session.inner_session.get_providers())
    except Exception:  # noqa: BLE001
        return "CPU"
    for provider in used:
        if provider != "CPUExecutionProvider":
            return _LABELS.get(provider, provider)
    return "CPU"
