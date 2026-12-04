"""引擎边界：健康状态与单张抠图，供 HTTP 层与测试注入替身。

状态把「模型文件不存在」与「依赖/会话不可用」分开，插件端据此给出不同提示。
默认实现 ``IsnetEngine`` 惰性创建并缓存 rembg ISNet 会话，绝不下载模型。
"""

from __future__ import annotations

import io
import importlib.util
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Protocol, Union

from . import MODEL_NAME

READY = "ready"
MISSING_MODEL = "missing-model"
UNAVAILABLE = "unavailable"

SKIP_EXISTING_ALPHA = "existing-alpha"
SKIP_EXISTING_ALPHA_MESSAGE = (
    "源图已有透明区域（alpha<10 的像素占比 ≥5%），按原工具规则跳过，未生成结果。"
)

REQUIRED_MODULES = ("numpy", "PIL", "onnxruntime", "rembg", "pymatting", "scipy")


class MattingError(Exception):
    """助手可预期错误的基础类型。"""


class InvalidImageError(MattingError):
    """请求体不是可解码的 PNG/JPEG。"""


class ModelMissingError(MattingError):
    """模型文件不存在；助手不会自动下载。"""


class EngineUnavailableError(MattingError):
    """依赖缺失或模型会话创建失败。"""


@dataclass(frozen=True)
class EngineStatus:
    state: str
    model: str = MODEL_NAME
    model_path: str = ""
    message: str = ""

    def as_json(self) -> dict[str, str]:
        return {
            "state": self.state,
            "model": self.model,
            "modelPath": self.model_path,
            "message": self.message,
        }


@dataclass(frozen=True)
class MattingOutput:
    png: bytes
    strategy: str = "isnet"


@dataclass(frozen=True)
class MattingSkipped:
    reason: str
    message: str


ProcessResult = Union[MattingOutput, MattingSkipped]


class MattingEngine(Protocol):
    def status(self) -> EngineStatus: ...

    def process(self, blob: bytes, content_type: str) -> ProcessResult: ...


def missing_dependencies() -> str | None:
    """检查推理依赖是否可导入（只查 spec，不 import 重库）。

    返回可操作的中文说明；依赖齐全时返回 ``None``。
    """
    missing = []
    for name in REQUIRED_MODULES:
        try:
            if importlib.util.find_spec(name) is None:
                missing.append(name)
        except (ImportError, ValueError, ModuleNotFoundError):
            missing.append(name)
    if not missing:
        return None
    return (
        "缺少智能抠图依赖：" + "、".join(missing)
        + "。请先获得许可，再用本机 Python 安装 rembg / pymatting / onnxruntime / scipy / numpy / Pillow。"
    )


def _decode_image(blob: bytes):
    if not blob:
        raise InvalidImageError("请求体为空")
    try:
        from PIL import Image
    except ImportError as exc:  # pragma: no cover - 依赖缺失时由健康状态先拦截
        raise EngineUnavailableError("缺少 Pillow，无法解码图片。") from exc
    try:
        image = Image.open(io.BytesIO(blob))
        image.load()
    except Exception as exc:  # noqa: BLE001 - PIL 对坏数据抛多种异常
        raise InvalidImageError("无法解码图片：请确认请求体是有效的 PNG 或 JPEG。") from exc
    return image


def default_session_factory(model_path: Path):
    from .matting_core import create_isnet_session

    return create_isnet_session(model_path)


def default_matting_fn(image, session):
    from .matting_core import matting

    return matting(image, session)


class IsnetEngine:
    """本机 ISNet 引擎：模型缺失/依赖缺失/会话失败分别报告。"""

    def __init__(
        self,
        model_path: Path | str,
        *,
        session_factory: Callable[[Path], object] | None = None,
        matting_fn: Callable[[object, object], object] | None = None,
        dependency_probe: Callable[[], str | None] | None = None,
        model: str = MODEL_NAME,
    ) -> None:
        self._model_path = Path(model_path)
        self._session_factory = session_factory
        self._matting_fn = matting_fn
        self._probe = dependency_probe or missing_dependencies
        self._model = model
        self._session: object | None = None
        self._failure = ""

    @property
    def model_path(self) -> Path:
        return self._model_path

    def status(self) -> EngineStatus:
        path = str(self._model_path)
        if not self._model_path.is_file():
            return EngineStatus(
                MISSING_MODEL,
                self._model,
                path,
                f"模型文件不存在：{path}。请手动放置 {self._model_path.name} 或指定 --model；助手不会自动下载。",
            )
        if self._failure:
            return EngineStatus(UNAVAILABLE, self._model, path, self._failure)
        try:
            problem = self._probe()
        except Exception as exc:  # noqa: BLE001 - 探针本身失败也视为依赖不可用
            problem = f"无法检查推理依赖：{exc}"
        if problem:
            return EngineStatus(UNAVAILABLE, self._model, path, problem)
        return EngineStatus(READY, self._model, path, "")

    def process(self, blob: bytes, content_type: str) -> ProcessResult:
        if not self._model_path.is_file():
            raise ModelMissingError(
                f"模型文件不存在：{self._model_path}。请手动放置 {self._model_path.name}；助手不会自动下载。"
            )
        image = _decode_image(blob)
        rgba = image.convert("RGBA")

        from .matting_core import chroma_matting, flat_background, is_transparent

        if is_transparent(rgba):
            return MattingSkipped(SKIP_EXISTING_ALPHA, SKIP_EXISTING_ALPHA_MESSAGE)

        # 纯色底素材（图标、特效图、切好的精灵图）用底色反解比深度模型干净，
        # 也不会吃掉细描边；只有背景不均匀时才走 ISNet。
        background = flat_background(rgba)
        if background is not None:
            result = chroma_matting(rgba, background)
            strategy = "chroma"
        else:
            session = self._ensure_session()
            matting_fn = self._matting_fn or default_matting_fn
            try:
                result = matting_fn(rgba, session)
            except EngineUnavailableError:
                raise
            except InvalidImageError:
                raise
            except Exception as exc:  # noqa: BLE001 - 推理/精修失败按处理失败上报
                raise EngineUnavailableError(f"智能抠图处理失败：{exc}") from exc
            strategy = "isnet"

        buffer = io.BytesIO()
        result.convert("RGBA").save(buffer, format="PNG")
        return MattingOutput(buffer.getvalue(), strategy)

    def _ensure_session(self):
        if self._session is not None:
            return self._session
        factory = self._session_factory or default_session_factory
        try:
            session = factory(self._model_path)
        except Exception as exc:  # noqa: BLE001 - ORT/rembg 的报错类型不稳定
            self._failure = (
                f"无法创建模型会话：{exc}。请确认 onnxruntime 与模型文件可用；助手不会自动下载。"
            )
            raise EngineUnavailableError(self._failure) from exc
        self._session = session
        self._failure = ""
        return session
