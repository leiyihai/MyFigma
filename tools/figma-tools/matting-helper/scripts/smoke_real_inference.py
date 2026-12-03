"""真实推理冒烟（手动运行，不属于默认测试）。

默认直接调用本机引擎跑一张一次性生成的纯色小图；加 ``--http`` 则改为向已经
启动的助手发一次真实 HTTP 请求（从数据目录读取配对令牌）。

用法（在 tools/figma-tools/matting-helper 目录）：
    python scripts/smoke_real_inference.py
    python scripts/smoke_real_inference.py --http
    python scripts/smoke_real_inference.py --model D:\\models\\isnet-general-use.onnx

只生成本地小图，不读取用户文件；输出只含尺寸/状态，不含令牌或图片内容。
"""

from __future__ import annotations

import argparse
import io
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting.config import default_data_dir, default_model_path  # noqa: E402
from myfigma_matting.engine import IsnetEngine, MattingOutput, MattingSkipped  # noqa: E402
from myfigma_matting.token import TOKEN_FILENAME  # noqa: E402


def sample_png(size=(96, 96)) -> bytes:
    from PIL import Image, ImageDraw

    image = Image.new("RGB", size, (255, 255, 255))
    draw = ImageDraw.Draw(image)
    draw.ellipse((size[0] // 5, size[1] // 5, size[0] * 4 // 5, size[1] * 4 // 5), fill=(30, 120, 220))
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


def describe(png: bytes) -> str:
    from PIL import Image

    with Image.open(io.BytesIO(png)) as decoded:
        alpha = decoded.getchannel("A") if decoded.mode == "RGBA" else None
        extrema = alpha.getextrema() if alpha is not None else "n/a"
        return f"输出 {decoded.mode} {decoded.size[0]}×{decoded.size[1]}，alpha 范围 {extrema}"


def run_direct(model: Path) -> int:
    engine = IsnetEngine(model)
    status = engine.status()
    print(f"引擎状态：{status.state} · {status.model} · {status.model_path}")
    print(f"说明：{status.message or '就绪'}")
    if status.state != "ready":
        return 1
    result = engine.process(sample_png(), "image/png")
    if isinstance(result, MattingSkipped):
        print(f"跳过：{result.reason} · {result.message}")
        return 1
    assert isinstance(result, MattingOutput)
    print(describe(result.png))
    return 0


def run_http(model: Path) -> int:
    data_dir = default_data_dir()
    token_file = data_dir / TOKEN_FILENAME
    if not token_file.is_file():
        print(f"找不到令牌文件：{token_file}；请先启动助手。")
        return 1
    token = token_file.read_text(encoding="ascii").strip()
    request = urllib.request.Request(
        "http://localhost:38474/v1/matting",
        data=sample_png(),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "image/png",
            "Origin": "https://www.figma.com",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            body = response.read()
            content_type = response.headers.get("Content-Type", "")
    except Exception as exc:  # noqa: BLE001 - 冒烟脚本只报告，不吞掉原因
        print(f"请求失败：{exc}。请确认助手已启动且模型就绪。")
        return 1
    if content_type.startswith("image/png"):
        print(describe(body))
        return 0
    print(f"助手返回：{body.decode('utf-8', 'replace')[:300]}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MyFigma 智能抠图助手真实推理冒烟")
    parser.add_argument("--http", action="store_true", help="改为请求已启动的助手")
    parser.add_argument("--model", default=str(default_model_path()), help="ISNet 模型文件路径")
    args = parser.parse_args(argv)
    model = Path(args.model)
    return run_http(model) if args.http else run_direct(model)


if __name__ == "__main__":
    raise SystemExit(main())
