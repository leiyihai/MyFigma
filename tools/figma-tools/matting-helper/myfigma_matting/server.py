"""本机智能抠图助手的 HTTP 边界（stdlib ``http.server``，仅回环）。

固定契约：
- ``GET /v1/health`` → ``{"protocol":1,"version":"1.0.0","engine":{...}}``；
- ``POST /v1/matting``（``image/png`` / ``image/jpeg``，≤ 32 MiB）→ 200 ``image/png``；
  已是透明背景 → 200 JSON ``{"status":"skipped","reason":"existing-alpha","message":...}``；
- ``POST /v1/claim`` → 200 ``{"token":"..."}``，仅限本机 Figma 桌面客户端：
  回环地址、允许的 Host、Origin 缺省/null/``https://www.figma.com``、User-Agent 含 ``Figma/``；
  其余一律 403，且不改变业务接口的 Bearer 认证；
- 错误 → ``{"error":{"code":...,"message":...}}``，码含 unauthorized / bad-request /
  too-large / unsupported-type / model-missing / processing-failed / forbidden。

只接受 Host 为 localhost/127.0.0.1、来源为缺省/null/https://www.figma.com 的请求；
不开放任意文件读写，日志不记录令牌或图片内容。
"""

from __future__ import annotations

import json
import re
import socket
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from . import PROTOCOL, VERSION
from .engine import (
    MISSING_MODEL,
    UNAVAILABLE,
    EngineUnavailableError,
    InvalidImageError,
    MattingOutput,
    MattingSkipped,
    ModelMissingError,
    MattingEngine,
)

MAX_BODY_BYTES = 32 * 1024 * 1024
ALLOWED_CONTENT_TYPES = ("image/png", "image/jpeg")
ALLOWED_NULL_ORIGIN = "null"
ALLOWED_FIGMA_ORIGIN = "https://www.figma.com"
ALLOWED_METHODS = "GET, POST, OPTIONS"
ALLOWED_HEADERS = "Authorization, Content-Type"
CLAIM_PATH = "/v1/claim"
LOOPBACK_CLIENTS = ("127.0.0.1", "::1")
# Figma 桌面客户端（Electron）的 User-Agent 带产品标识，例如 "Figma/126.10.7"。
FIGMA_USER_AGENT_MARKER = "figma/"

_TOKEN_PATTERN = re.compile(r"^Bearer ([0-9a-f]{64})$")


_MESSAGES = {
    "unauthorized": "请使用本机配对令牌：从 %LOCALAPPDATA%\\MyFigmaMatting\\token 复制后重新配对。",
    "bad-request": "请求无效：需要 Content-Type: image/png 或 image/jpeg 的图片字节。",
    "too-large": "请求过大：单张图片上限 32 MiB，请先缩小或裁剪源图。",
    "unsupported-type": "仅接受 image/png 或 image/jpeg。",
    "model-missing": "模型文件不存在：请手动放置 isnet-general-use.onnx 或启动时指定 --model；助手不会自动下载。",
    "processing-failed": "智能抠图处理失败：请查看助手窗口的输出后重试。",
    "forbidden": "连接来源被拒绝：助手只接受来自本机 localhost/127.0.0.1 的 Figma 插件请求。",
    "claim-forbidden": (
        "自动认领被拒绝：只有本机 Figma 桌面客户端可以认领令牌"
        "（回环地址、允许的 Host、Origin 缺省/null/https://www.figma.com，且 User-Agent 含 Figma/）。"
    ),
    "method-not-allowed": "该接口不支持这个 HTTP 方法。",
    "not-found": "未知接口：可用 GET /v1/health、POST /v1/matting 与 POST /v1/claim。",
}


def source_allowed(client_host: str, host_header: str | None, origin: str | None, port: int) -> bool:
    """来源校验：回环客户端、本机 Host、缺省/null/Figma 来源。"""
    if client_host not in LOOPBACK_CLIENTS:
        return False
    if host_header not in {f"127.0.0.1:{port}", f"localhost:{port}"}:
        return False
    return origin is None or origin in (ALLOWED_NULL_ORIGIN, ALLOWED_FIGMA_ORIGIN)


def claim_allowed(client_host: str, host_header: str | None, origin: str | None,
                  user_agent: str | None, port: int) -> bool:
    """认领与业务来源规则一致（缺省/null/Figma），另要求 Figma 桌面客户端标识。

    插件 iframe 是不透明来源，会发 ``Origin: null``；这里不能比 ``source_allowed`` 更严，
    否则真实客户端会恒 403、自动认领永远失败。普通浏览器 UA 仍被拦下。
    """
    if not source_allowed(client_host, host_header, origin, port):
        return False
    return bool(user_agent) and FIGMA_USER_AGENT_MARKER in user_agent.lower()


class MattingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # Windows 的 SO_REUSEADDR 会允许两个助手同时监听同一个端口。
    allow_reuse_address = sys.platform != "win32"

    def server_bind(self) -> None:
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def __init__(self, address, handler, *, engine: MattingEngine, token: str,
                 max_body: int, version: str) -> None:
        self.engine = engine
        self.token = token
        self.max_body = max_body
        self.version = version
        # 单请求串行：避免并发推理争用模型会话与内存。
        self.engine_lock = threading.Lock()
        super().__init__(address, handler)


class _Handler(BaseHTTPRequestHandler):
    server_version = "MyFigmaMatting/" + VERSION
    protocol_version = "HTTP/1.1"

    @property
    def app(self) -> MattingHTTPServer:
        return self.server  # type: ignore[return-value]

    def log_message(self, format, *args):  # noqa: A002 - 沿用基类签名
        # 只记录请求行与状态码；不记录 Authorization 或图片内容。
        sys.stderr.write("%s - %s\n" % (self.address_string(), format % args))

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_OPTIONS(self):
        self._dispatch("OPTIONS")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def do_PATCH(self):
        self._dispatch("PATCH")

    def do_HEAD(self):
        self._dispatch("HEAD")

    # ---- 请求管道 ----

    def _dispatch(self, method: str) -> None:
        self._extra_headers: dict[str, str] = {}
        self._body_read = False
        try:
            self._handle(method)
        except Exception:  # noqa: BLE001 - 兜底，绝不让 traceback 进响应体
            traceback.print_exc(file=sys.stderr)
            try:
                self._send_error(500, "processing-failed", _MESSAGES["processing-failed"])
            except Exception:  # pragma: no cover - 连接可能已断
                pass

    def _handle(self, method: str) -> None:
        path = urlsplit(self.path).path
        origin = self.headers.get("Origin")
        if not self._allowed_source(origin):
            self._send_error(403, "forbidden", _MESSAGES["forbidden"])
            return
        if origin is not None:
            self._extra_headers["Access-Control-Allow-Origin"] = origin
        self._extra_headers["Access-Control-Allow-Methods"] = ALLOWED_METHODS
        self._extra_headers["Access-Control-Allow-Headers"] = ALLOWED_HEADERS
        self._extra_headers["Access-Control-Allow-Private-Network"] = "true"

        if method == "OPTIONS":
            self._send_empty(204)
            return
        if path == CLAIM_PATH:
            # 认领本身免令牌，但只给本机 Figma 桌面客户端；业务接口仍走 Bearer。
            if method != "POST":
                self._send_error(405, "method-not-allowed", _MESSAGES["method-not-allowed"])
                return
            if not self._claim_allowed(origin):
                self._send_error(403, "forbidden", _MESSAGES["claim-forbidden"])
                return
            self._send_json(200, {"token": self.app.token})
            return
        if not self._authenticated():
            self._send_error(401, "unauthorized", _MESSAGES["unauthorized"])
            return

        if path == "/v1/health":
            if method != "GET":
                self._send_error(405, "method-not-allowed", _MESSAGES["method-not-allowed"])
                return
            self._health()
            return
        if path == "/v1/matting":
            if method != "POST":
                self._send_error(405, "method-not-allowed", _MESSAGES["method-not-allowed"])
                return
            self._matting()
            return
        self._send_error(404, "not-found", _MESSAGES["not-found"])

    def _allowed_source(self, origin: str | None) -> bool:
        return source_allowed(
            self.client_address[0], self.headers.get("Host"), origin, self.app.server_address[1]
        )

    def _claim_allowed(self, origin: str | None) -> bool:
        return claim_allowed(
            self.client_address[0],
            self.headers.get("Host"),
            origin,
            self.headers.get("User-Agent"),
            self.app.server_address[1],
        )

    def _authenticated(self) -> bool:
        match = _TOKEN_PATTERN.fullmatch(self.headers.get("Authorization") or "")
        if match is None:
            return False
        import hmac

        return hmac.compare_digest(match.group(1), self.app.token)

    # ---- 路由 ----

    def _health(self) -> None:
        try:
            status = self.app.engine.status()
        except Exception:  # noqa: BLE001
            traceback.print_exc(file=sys.stderr)
            self._send_error(500, "processing-failed", _MESSAGES["processing-failed"])
            return
        payload = {
            "protocol": PROTOCOL,
            "version": self.app.version,
            "engine": status.as_json(),
        }
        self._send_json(200, payload)

    def _matting(self) -> None:
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type not in ALLOWED_CONTENT_TYPES:
            self._send_error(415, "unsupported-type", _MESSAGES["unsupported-type"])
            return

        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            self._send_error(400, "bad-request", "请求缺少 Content-Length。")
            return
        try:
            length = int(raw_length)
        except ValueError:
            self._send_error(400, "bad-request", "Content-Length 无效。")
            return
        if length < 0:
            self._send_error(400, "bad-request", "Content-Length 无效。")
            return
        if length > self.app.max_body:
            # 不读取超大请求体，直接结束连接，避免占用内存。
            self.close_connection = True
            self._send_error(413, "too-large", _MESSAGES["too-large"])
            return
        if length == 0:
            self._send_error(400, "bad-request", "请求体为空。")
            return

        body = self.rfile.read(length)
        self._body_read = True
        if len(body) != length:
            self.close_connection = True
            self._send_error(400, "bad-request", "请求体不完整。")
            return

        engine_status = self.app.engine.status()
        if engine_status.state == MISSING_MODEL:
            self._send_error(409, "model-missing", engine_status.message or _MESSAGES["model-missing"])
            return
        if engine_status.state == UNAVAILABLE:
            self._send_error(500, "processing-failed", engine_status.message or _MESSAGES["processing-failed"])
            return

        try:
            with self.app.engine_lock:
                result = self.app.engine.process(body, content_type)
        except InvalidImageError as exc:
            self._send_error(400, "bad-request", str(exc) or _MESSAGES["bad-request"])
            return
        except ModelMissingError as exc:
            self._send_error(409, "model-missing", str(exc) or _MESSAGES["model-missing"])
            return
        except EngineUnavailableError as exc:
            self._send_error(500, "processing-failed", str(exc) or _MESSAGES["processing-failed"])
            return
        except Exception:  # noqa: BLE001
            traceback.print_exc(file=sys.stderr)
            self._send_error(500, "processing-failed", _MESSAGES["processing-failed"])
            return

        if isinstance(result, MattingSkipped):
            self._send_json(200, {"status": "skipped", "reason": result.reason, "message": result.message})
            return
        if isinstance(result, MattingOutput):
            self._send_bytes(200, "image/png", result.png, {"X-Matting-Strategy": result.strategy})
            return
        self._send_error(500, "processing-failed", _MESSAGES["processing-failed"])

    # ---- 响应 ----

    def _common_headers(self) -> None:
        # 在读取请求体前拒绝时结束连接，避免未读字节被当成下一个请求解析。
        if not getattr(self, "_body_read", False) and self.command in ("POST", "PUT", "PATCH"):
            try:
                if int(self.headers.get("Content-Length") or "0") > 0:
                    self.close_connection = True
            except ValueError:
                self.close_connection = True
        if self.close_connection:
            self.send_header("Connection", "close")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Vary", "Origin")
        for name, value in getattr(self, "_extra_headers", {}).items():
            self.send_header(name, value)

    def _send_json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._respond(status, "application/json", body)

    def _send_error(self, status: int, code: str, message: str) -> None:
        self._send_json(status, {"error": {"code": code, "message": message}})

    def _send_bytes(self, status: int, content_type: str, body: bytes,
                    extra_headers: dict[str, str] | None = None) -> None:
        self._respond(status, content_type, body, extra_headers)

    def _send_empty(self, status: int) -> None:
        self._respond(status, None, b"")

    def _respond(self, status: int, content_type: str | None, body: bytes,
                 extra_headers: dict[str, str] | None = None) -> None:
        try:
            self.send_response(status)
            if content_type is not None:
                self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            for name, value in (extra_headers or {}).items():
                self.send_header(name, value)
            self._common_headers()
            self.end_headers()
            if body and self.command != "HEAD":
                self.wfile.write(body)
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):  # pragma: no cover
            self.close_connection = True


def create_server(engine: MattingEngine, token: str, host: str = "127.0.0.1", port: int = 38474,
                  max_body: int = MAX_BODY_BYTES, version: str = VERSION) -> MattingHTTPServer:
    """构造服务器；调用方负责 ``serve_forever`` 与关闭。"""
    if not re.fullmatch(r"[0-9a-f]{64}", token or ""):
        raise ValueError("配对令牌必须是 32 字节随机 hex（64 位小写十六进制）")
    if host not in ("127.0.0.1", "localhost"):
        raise ValueError("助手只允许监听 127.0.0.1，不接受其它地址")
    if max_body <= 0:
        raise ValueError("请求体上限必须大于 0")
    bind_host = "127.0.0.1" if host == "localhost" else host
    return MattingHTTPServer(
        (bind_host, port),
        _Handler,
        engine=engine,
        token=token,
        max_body=max_body,
        version=version,
    )
