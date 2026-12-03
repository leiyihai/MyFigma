"""助手配置：监听地址、端口、数据目录与模型位置。

默认值与 Figma 插件端契约一致：127.0.0.1:38474，令牌保存在
``%LOCALAPPDATA%\\MyFigmaMatting``，模型默认 ``~/.u2net/isnet-general-use.onnx``。
位置可用命令行或环境变量覆盖，助手不会下载模型。
"""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path

HOST = "127.0.0.1"
PORT = 38474
MODEL_FILENAME = "isnet-general-use.onnx"
DATA_FOLDER = "MyFigmaMatting"

_ENV_MODEL = "MYFIGMA_MATTING_MODEL"
_ENV_DATA = "MYFIGMA_MATTING_DATA_DIR"
_ENV_PORT = "MYFIGMA_MATTING_PORT"
_ENV_HOST = "MYFIGMA_MATTING_HOST"

_LOOPBACK_HOSTS = ("127.0.0.1", "localhost")


def default_model_path() -> Path:
    """用户缓存里的 ISNet 模型；与 rembg / ArtistToolkit 的默认位置一致。"""
    return Path.home() / ".u2net" / MODEL_FILENAME


def default_data_dir(env: dict[str, str] | None = None) -> Path:
    """``%LOCALAPPDATA%\\MyFigmaMatting``；没有 LOCALAPPDATA 时退回用户目录。"""
    values = os.environ if env is None else env
    base = values.get("LOCALAPPDATA") or ""
    if base:
        return Path(base) / DATA_FOLDER
    return Path.home() / ".myfigma-matting"


@dataclass(frozen=True)
class Config:
    host: str
    port: int
    data_dir: Path
    model_path: Path


def _parse_port(raw: object) -> int:
    try:
        port = int(str(raw).strip())
    except (TypeError, ValueError) as exc:
        raise ValueError(f"端口必须是 1-65535 的整数，收到：{raw!r}") from exc
    if not 1 <= port <= 65535:
        raise ValueError(f"端口必须是 1-65535 的整数，收到：{port}")
    return port


def _parse_args(argv: list[str]) -> dict[str, str]:
    known = {"--port", "--host", "--data-dir", "--model"}
    values: dict[str, str] = {}
    index = 0
    while index < len(argv):
        argument = argv[index]
        if argument not in known:
            raise ValueError(f"未知参数：{argument}（可用 --port/--host/--data-dir/--model）")
        if index + 1 >= len(argv):
            raise ValueError(f"参数 {argument} 缺少取值")
        values[argument] = argv[index + 1]
        index += 2
    return values


def load_config(argv: list[str] | None = None, env: dict[str, str] | None = None) -> Config:
    """由命令行与环境变量得到配置；命令行优先。"""
    arguments = _parse_args(list(sys.argv[1:] if argv is None else argv))
    values = dict(os.environ if env is None else env)

    host = arguments.get("--host", values.get(_ENV_HOST, HOST)) or HOST
    if host not in _LOOPBACK_HOSTS:
        raise ValueError("助手只允许监听 127.0.0.1（或 localhost），不接受其它地址")

    raw_port = arguments.get("--port", values.get(_ENV_PORT, str(PORT)))
    port = _parse_port(raw_port)

    data_value = arguments.get("--data-dir", values.get(_ENV_DATA, ""))
    data_dir = Path(data_value).expanduser() if data_value else default_data_dir(values)

    model_value = arguments.get("--model", values.get(_ENV_MODEL, ""))
    model_path = Path(model_value).expanduser() if model_value else default_model_path()

    return Config(host=host, port=port, data_dir=data_dir, model_path=model_path)
