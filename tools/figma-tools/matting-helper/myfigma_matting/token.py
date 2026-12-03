"""配对令牌：32 字节随机 hex，保存在助手数据目录，首次启动生成。

令牌只用于本机回环请求的 ``Authorization: Bearer``，不要贴到聊天、Issue、
日志或文档里；插件端通过主线程 ``figma.clientStorage`` 保存。
"""

from __future__ import annotations

import hmac
import os
import re
import secrets
from pathlib import Path

TOKEN_BYTES = 32
TOKEN_FILENAME = "token"
_TOKEN_PATTERN = re.compile(r"^[0-9a-f]{64}$")


def valid_token(value: object) -> bool:
    return isinstance(value, str) and bool(_TOKEN_PATTERN.fullmatch(value))


def _write_private(path: Path, token: str) -> None:
    path.write_text(token + "\n", encoding="ascii")
    if os.name != "nt":  # Windows 没有 POSIX 权限位；其它平台收窄到仅本人可读
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass


def load_or_create_token(directory: Path) -> tuple[str, bool]:
    """返回 ``(token, created)``；文件损坏时重新生成，避免助手无法配对。"""
    folder = Path(directory)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / TOKEN_FILENAME
    try:
        existing = path.read_text(encoding="ascii").strip()
    except (FileNotFoundError, UnicodeDecodeError, OSError):
        existing = ""
    if valid_token(existing):
        return existing, False
    token = secrets.token_bytes(TOKEN_BYTES).hex()
    _write_private(path, token)
    return token, True


def token_matches(given: str, expected: str) -> bool:
    """常量时间比较，避免按字节泄漏长度或内容差异。"""
    return hmac.compare_digest(given.encode("utf-8"), expected.encode("utf-8"))
