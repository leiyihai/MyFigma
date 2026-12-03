"""本机智能抠图助手的公开 HTTP 契约测试（默认不加载 rembg 推理）。

用可注入的假引擎在临时端口启动真实 HTTP 服务，覆盖鉴权、Host/Origin、方法、
体积、类型、跳过语义、模型缺失与错误映射。真实推理见 test_real_inference.py。
"""

import json
import sys
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting.engine import (  # noqa: E402
    EngineStatus,
    MattingOutput,
    MattingSkipped,
    InvalidImageError,
)
from myfigma_matting.server import MAX_BODY_BYTES, create_server  # noqa: E402

TOKEN = "a" * 64
SOURCE_PNG = b"\x89PNG\r\n\x1a\n" + b"source-bytes"
RESULT_PNG = b"\x89PNG\r\n\x1a\n" + b"result-bytes"
MODEL_PATH = r"C:\Users\tester\.u2net\isnet-general-use.onnx"


def ready_status():
    return EngineStatus(state="ready", model="isnet", model_path=MODEL_PATH, message="模型就绪")


class FakeEngine:
    """替代真实推理的最小引擎，记录收到的字节与类型。"""

    def __init__(self, status=None, result=None, error=None):
        self.status_value = status or ready_status()
        self.result = result if result is not None else MattingOutput(RESULT_PNG)
        self.error = error
        self.calls = []

    def status(self):
        return self.status_value

    def process(self, blob, content_type):
        self.calls.append((bytes(blob), content_type))
        if self.error is not None:
            raise self.error
        return self.result


class ServerCase(unittest.TestCase):
    def start(self, engine=None, max_body=None):
        self.engine = engine or FakeEngine()
        if max_body is None:
            server = create_server(self.engine, TOKEN, port=0)
        else:
            server = create_server(self.engine, TOKEN, port=0, max_body=max_body)
        self.server = server
        self.port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def stop():
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

        self.addCleanup(stop)

    def request(self, method, path, body=None, headers=None, host=None, length=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(conn.close)
        conn.putrequest(method, path, skip_host=host is not None, skip_accept_encoding=True)
        if host is not None:
            conn.putheader("Host", host)
        for name, value in (headers or {}).items():
            conn.putheader(name, value)
        if body is not None and "Content-Length" not in (headers or {}):
            conn.putheader("Content-Length", str(len(body) if length is None else length))
        conn.endheaders()
        if body is not None:
            conn.send(body)
        response = conn.getresponse()
        payload = response.read()
        return response.status, {key.lower(): value for key, value in response.getheaders()}, payload

    def auth(self, extra=None):
        headers = {"Authorization": f"Bearer {TOKEN}"}
        if extra:
            headers.update(extra)
        return headers

    def json_body(self, payload):
        return json.loads(payload.decode("utf-8"))


class HealthTests(ServerCase):
    def test_health_requires_the_pairing_token(self):
        self.start()
        status, _headers, body = self.request("GET", "/v1/health")
        self.assertEqual(status, 401)
        self.assertEqual(self.json_body(body)["error"]["code"], "unauthorized")
        self.assertNotIn(TOKEN, body.decode("utf-8"))

        status, _headers, _body = self.request(
            "GET", "/v1/health", headers={"Authorization": "Bearer " + "b" * 64}
        )
        self.assertEqual(status, 401)

    def test_health_reports_protocol_version_and_ready_engine(self):
        self.start()
        status, headers, body = self.request("GET", "/v1/health", headers=self.auth())
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers["content-type"])
        value = self.json_body(body)
        self.assertEqual(value["protocol"], 1)
        self.assertEqual(value["version"], "1.0.0")
        self.assertEqual(
            value["engine"],
            {"state": "ready", "model": "isnet", "modelPath": MODEL_PATH, "message": "模型就绪"},
        )

    def test_health_distinguishes_a_missing_model_from_a_broken_engine(self):
        missing = EngineStatus(
            state="missing-model",
            model="isnet",
            model_path=MODEL_PATH,
            message="模型文件不存在，助手不会自动下载",
        )
        self.start(FakeEngine(status=missing))
        status, _headers, body = self.request("GET", "/v1/health", headers=self.auth())
        self.assertEqual(status, 200)
        self.assertEqual(self.json_body(body)["engine"]["state"], "missing-model")
        self.assertIn("不会自动下载", self.json_body(body)["engine"]["message"])

        unavailable = EngineStatus(
            state="unavailable", model="isnet", model_path=MODEL_PATH, message="缺少 numpy"
        )
        self.start(FakeEngine(status=unavailable))
        status, _headers, body = self.request("GET", "/v1/health", headers=self.auth())
        self.assertEqual(status, 200)
        self.assertEqual(self.json_body(body)["engine"]["state"], "unavailable")


class MattingTests(ServerCase):
    def post(self, body=SOURCE_PNG, content_type="image/png", extra=None):
        headers = self.auth({"Content-Type": content_type} if content_type else {})
        if extra:
            headers.update(extra)
        return self.request("POST", "/v1/matting", body=body, headers=headers)

    def test_success_returns_a_png_with_the_engine_output(self):
        self.start()
        status, headers, body = self.post()
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "image/png")
        self.assertEqual(body, RESULT_PNG)
        self.assertEqual(headers["cache-control"], "no-store")
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        self.assertEqual(self.engine.calls, [(SOURCE_PNG, "image/png")])

    def test_jpeg_is_accepted_with_its_own_content_type(self):
        self.start()
        status, _headers, _body = self.post(content_type="image/jpeg")
        self.assertEqual(status, 200)
        self.assertEqual(self.engine.calls, [(SOURCE_PNG, "image/jpeg")])

    def test_a_transparent_source_is_reported_as_skipped_without_an_image(self):
        skipped = MattingSkipped(
            reason="existing-alpha",
            message="源图已有透明区域（alpha<10 的像素占比 ≥5%），按原工具规则跳过。",
        )
        self.start(FakeEngine(result=skipped))
        status, headers, body = self.post()
        self.assertEqual(status, 200)
        self.assertIn("application/json", headers["content-type"])
        value = self.json_body(body)
        self.assertEqual(value["status"], "skipped")
        self.assertEqual(value["reason"], "existing-alpha")
        self.assertIn("透明", value["message"])
        self.assertNotIn("image/png", headers["content-type"])

    def test_unsupported_content_types_are_rejected(self):
        self.start()
        for content_type in ("text/plain", "image/gif", None, "application/json"):
            status, headers, body = self.post(content_type=content_type)
            self.assertEqual(status, 415, content_type)
            self.assertEqual(headers["content-type"], "application/json")
            self.assertEqual(self.json_body(body)["error"]["code"], "unsupported-type")
        self.assertEqual(self.engine.calls, [])

    def test_an_empty_body_is_a_bad_request(self):
        self.start()
        status, _headers, body = self.post(body=b"")
        self.assertEqual(status, 400)
        self.assertEqual(self.json_body(body)["error"]["code"], "bad-request")
        self.assertEqual(self.engine.calls, [])

    def test_a_declared_oversized_body_is_rejected_before_reading(self):
        self.start(max_body=1024)
        status, _headers, body = self.post(
            body=SOURCE_PNG, extra={"Content-Length": "2048"}
        )
        self.assertEqual(status, 413)
        self.assertEqual(self.json_body(body)["error"]["code"], "too-large")
        self.assertEqual(self.engine.calls, [])

    def test_a_body_at_the_limit_is_still_processed(self):
        self.start(max_body=len(SOURCE_PNG))
        status, _headers, _body = self.post()
        self.assertEqual(status, 200)
        self.assertEqual(len(self.engine.calls), 1)

        self.start(max_body=len(SOURCE_PNG) - 1)
        status, _headers, body = self.post()
        self.assertEqual(status, 413)
        self.assertEqual(self.json_body(body)["error"]["code"], "too-large")

    def test_the_default_limit_is_32_mib(self):
        self.assertEqual(MAX_BODY_BYTES, 32 * 1024 * 1024)

    def test_a_missing_model_blocks_matting_with_a_409(self):
        missing = EngineStatus(
            state="missing-model",
            model="isnet",
            model_path=MODEL_PATH,
            message="模型文件不存在，助手不会自动下载",
        )
        self.start(FakeEngine(status=missing))
        status, _headers, body = self.post()
        self.assertEqual(status, 409)
        self.assertEqual(self.json_body(body)["error"]["code"], "model-missing")
        self.assertEqual(self.engine.calls, [])

    def test_an_unavailable_engine_fails_with_processing_failed(self):
        self.start(FakeEngine(status=EngineStatus(state="unavailable", message="缺少 numpy")))
        status, _headers, body = self.post()
        self.assertEqual(status, 500)
        self.assertEqual(self.json_body(body)["error"]["code"], "processing-failed")

    def test_processing_errors_map_to_json_500_without_leaking_the_token(self):
        self.start(FakeEngine(error=RuntimeError("boom C:\\secret\\path")))
        status, headers, body = self.post()
        self.assertEqual(status, 500)
        self.assertEqual(headers["content-type"], "application/json")
        error = self.json_body(body)["error"]
        self.assertEqual(error["code"], "processing-failed")
        self.assertNotIn(TOKEN, body.decode("utf-8"))
        self.assertNotIn("boom", body.decode("utf-8"))

    def test_an_undecodable_image_is_a_bad_request(self):
        self.start(FakeEngine(error=InvalidImageError("无法解码图片")))
        status, _headers, body = self.post()
        self.assertEqual(status, 400)
        self.assertEqual(self.json_body(body)["error"]["code"], "bad-request")

    def test_matting_still_requires_the_token(self):
        self.start()
        status, _headers, body = self.request(
            "POST", "/v1/matting", body=SOURCE_PNG, headers={"Content-Type": "image/png"}
        )
        self.assertEqual(status, 401)
        self.assertEqual(self.json_body(body)["error"]["code"], "unauthorized")


class SourceTests(ServerCase):
    def test_the_server_only_binds_loopback(self):
        self.start()
        self.assertEqual(self.server.server_address[0], "127.0.0.1")

    def test_a_foreign_host_header_is_rejected(self):
        self.start()
        status, _headers, body = self.request("GET", "/v1/health", headers=self.auth(),
                                              host="evil.example:38474")
        self.assertEqual(status, 403)
        self.assertEqual(self.json_body(body)["error"]["code"], "forbidden")

    def test_the_local_host_names_are_accepted(self):
        self.start()
        for host in (f"127.0.0.1:{self.port}", f"localhost:{self.port}"):
            status, _headers, _body = self.request("GET", "/v1/health", headers=self.auth(), host=host)
            self.assertEqual(status, 200, host)

    def test_origins_are_restricted_to_figma_and_opaque_callers(self):
        self.start()
        for origin in (None, "null", "https://www.figma.com"):
            headers = self.auth({"Origin": origin} if origin else None)
            status, _headers, _body = self.request("GET", "/v1/health", headers=headers)
            self.assertEqual(status, 200, origin)

        status, _headers, body = self.request(
            "GET", "/v1/health", headers=self.auth({"Origin": "https://evil.example"})
        )
        self.assertEqual(status, 403)
        self.assertEqual(self.json_body(body)["error"]["code"], "forbidden")

    def test_cors_echoes_the_exact_allowed_origin_and_never_a_wildcard(self):
        self.start()
        status, headers, _body = self.request(
            "GET", "/v1/health", headers=self.auth({"Origin": "https://www.figma.com"})
        )
        self.assertEqual(status, 200)
        self.assertEqual(headers["access-control-allow-origin"], "https://www.figma.com")
        self.assertEqual(headers["vary"], "Origin")
        self.assertEqual(headers["access-control-allow-private-network"], "true")
        self.assertNotEqual(headers["access-control-allow-origin"], "*")

        status, headers, _body = self.request("GET", "/v1/health", headers=self.auth())
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", headers)

    def test_options_preflight_skips_the_token_and_advertises_headers(self):
        self.start()
        status, headers, body = self.request(
            "OPTIONS", "/v1/matting", headers={"Origin": "https://www.figma.com"}
        )
        self.assertEqual(status, 204)
        self.assertEqual(body, b"")
        self.assertEqual(headers["access-control-allow-origin"], "https://www.figma.com")
        self.assertIn("POST", headers["access-control-allow-methods"])
        self.assertIn("Authorization", headers["access-control-allow-headers"])
        self.assertEqual(headers["access-control-allow-private-network"], "true")

    def test_wrong_methods_and_unknown_routes_are_reported_as_json_errors(self):
        self.start()
        for method, path in (("GET", "/v1/matting"), ("PUT", "/v1/matting"),
                             ("DELETE", "/v1/health"), ("POST", "/v1/health")):
            status, _headers, body = self.request(method, path, headers=self.auth())
            self.assertEqual(status, 405, f"{method} {path}")
            self.assertEqual(self.json_body(body)["error"]["code"], "method-not-allowed")

        status, _headers, body = self.request("GET", "/v1/unknown", headers=self.auth())
        self.assertEqual(status, 404)
        self.assertEqual(self.json_body(body)["error"]["code"], "not-found")


if __name__ == "__main__":
    unittest.main()
