import http.client
import json
import socket
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import patch

import httpx

from collector.src import service
from collector.src.ingest import request_scoring


class ServiceTest(unittest.TestCase):
    def test_concurrent_start_returns_existing_running_task(self):
        with patch.object(service, "execute"):
            first, first_status = service.start_task(None)
            second, second_status = service.start_task(None)
        self.assertEqual(first_status, 202)
        self.assertEqual(second_status, 409)
        self.assertEqual(first["id"], second["id"])
        with service.STATE_LOCK:
            service.TASKS[first["id"]]["status"] = "completed"

    def test_failed_run_surfaces_cause_in_error(self):
        """异常不能被吞成「请查看日志」：前端要能看到具体原因。"""
        with patch.object(service, "execute"):
            task, _ = service.start_task(None)
        with patch("collector.src.service.run_collection", side_effect=RuntimeError("boom")):
            service.execute(task["id"], None)
        with service.STATE_LOCK:
            saved = dict(service.TASKS[task["id"]])
        self.assertEqual(saved["status"], "failed")
        self.assertIn("RuntimeError: boom", saved["error"])
        self.assertIn("设置 → 采集配置", saved["error"])

    def test_request_scoring_409_busy_is_returned_not_raised(self):
        request = httpx.Request("POST", "http://127.0.0.1:3001/internal/score")
        busy = httpx.Response(409, json={"started": 0, "mode": "busy"}, request=request)
        with patch("collector.src.ingest.httpx.post", return_value=busy):
            self.assertEqual(request_scoring(), {"started": 0, "mode": "busy"})
        other_409 = httpx.Response(409, json={"mode": "other"}, request=request)
        with patch("collector.src.ingest.httpx.post", return_value=other_409):
            with self.assertRaises(httpx.HTTPStatusError):
                request_scoring()

    def test_request_scoring_other_non_2xx_still_raises(self):
        request = httpx.Request("POST", "http://127.0.0.1:3001/internal/score")
        failed = httpx.Response(500, json={"error": "boom"}, request=request)
        with patch("collector.src.ingest.httpx.post", return_value=failed):
            with self.assertRaises(httpx.HTTPStatusError):
                request_scoring()

    def test_busy_scoring_keeps_collection_completed(self):
        with patch.object(service, "execute"):
            task, _ = service.start_task(None)
        report = {
            "status": "completed",
            "inserted": 1,
            "skipped": 0,
            "updated": 0,
            "filtered": 0,
            "filterReasons": {},
            "detailUsed": 0,
            "detailCap": 10,
            "rateLimited": False,
            "sources": [],
        }
        request = httpx.Request("POST", "http://127.0.0.1:3001/internal/score")
        busy = httpx.Response(409, json={"started": 0, "mode": "busy"}, request=request)
        with patch("collector.src.service.run_collection", return_value=report), patch(
            "collector.src.ingest.httpx.post", return_value=busy
        ):
            service.execute(task["id"], None)
        with service.STATE_LOCK:
            saved = dict(service.TASKS[task["id"]])
        self.assertEqual(saved["status"], "completed")
        self.assertEqual(saved["collectionStatus"], "completed")
        self.assertEqual(saved["scoring"], {"status": "busy"})
        self.assertIsNone(saved["error"])
        self.assertEqual(saved["inserted"], 1)

    def test_failed_scoring_marks_completed_with_errors(self):
        with patch.object(service, "execute"):
            task, _ = service.start_task(None)
        report = {"status": "completed", "inserted": 0, "skipped": 0, "updated": 0, "sources": []}
        request = httpx.Request("POST", "http://127.0.0.1:3001/internal/score")
        failed = httpx.Response(500, json={"error": "boom"}, request=request)
        with patch("collector.src.service.run_collection", return_value=report), patch(
            "collector.src.ingest.httpx.post", return_value=failed
        ):
            service.execute(task["id"], None)
        with service.STATE_LOCK:
            saved = dict(service.TASKS[task["id"]])
        self.assertEqual(saved["scoring"]["status"], "failed")
        self.assertEqual(saved["status"], "completed_with_errors")


class RunConfigTest(unittest.TestCase):
    def test_run_collection_uses_injected_config(self):
        # 桌面版经 POST /runs 注入配置；enabled:false 立即 all_disabled，不读文件、不发请求
        from collector.src.__main__ import run_collection

        report = run_collection({"liepin": {"enabled": False}})
        self.assertEqual(report["status"], "all_disabled")

    def test_injected_config_is_validated(self):
        from collector.src.config import ConfigError, validate_config

        with self.assertRaises(ConfigError):
            validate_config({"liepin": {"cities": "010"}})


class RunEndpointProtocolTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.log_patch = patch.object(service.Handler, "log_message", lambda *args, **kwargs: None)
        cls.log_patch.start()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), service.Handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.log_patch.stop()

    def _post(self, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("POST", "/runs", body=body, headers=headers or {})
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def _raw_post(self, request: bytes):
        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as sock:
            sock.sendall(request)
            chunks = []
            while True:
                try:
                    chunk = sock.recv(4096)
                except socket.timeout:
                    break
                if not chunk:
                    break
                chunks.append(chunk)
        head, _, body = b"".join(chunks).partition(b"\r\n\r\n")
        status = int(head.split(b" ", 2)[1])
        return status, json.loads(body)

    def test_invalid_json_returns_sync_400(self):
        with patch.object(service, "start_task", return_value=({"id": "x", "status": "running"}, 202)) as start:
            status, data = self._post(b"{bad")
        self.assertEqual(status, 400)
        self.assertEqual(data["code"], "COLLECTOR_CONFIG_INVALID")
        start.assert_not_called()

    def test_invalid_body_structure_returns_400(self):
        for body in [b"[]", b"{}", b'{"config": null}', b'{"config": "x"}', b"null"]:
            with self.subTest(body=body), patch.object(
                service, "start_task", return_value=({"id": "x", "status": "running"}, 202)
            ) as start:
                status, data = self._post(body)
                self.assertEqual(status, 400)
                self.assertEqual(data["code"], "COLLECTOR_CONFIG_INVALID")
                start.assert_not_called()

    def test_invalid_injected_config_returns_400(self):
        body = json.dumps({"config": {"liepin": {"cities": []}}}).encode()
        with patch.object(service, "start_task", return_value=({"id": "x", "status": "running"}, 202)) as start:
            status, data = self._post(body)
        self.assertEqual(status, 400)
        self.assertEqual(data["code"], "COLLECTOR_CONFIG_INVALID")
        start.assert_not_called()

    def test_invalid_content_length_returns_400(self):
        for value in [b"abc", b"-1"]:
            with self.subTest(value=value), patch.object(
                service, "start_task", return_value=({"id": "x", "status": "running"}, 202)
            ) as start:
                status, data = self._raw_post(
                    b"POST /runs HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: " + value + b"\r\n\r\n"
                )
                self.assertEqual(status, 400)
                self.assertEqual(data["code"], "COLLECTOR_CONFIG_INVALID")
                start.assert_not_called()

    def test_chunked_body_without_content_length_is_rejected(self):
        with patch.object(service, "start_task", return_value=({"id": "x", "status": "running"}, 202)) as start:
            status, data = self._raw_post(
                b"POST /runs HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n"
            )
        self.assertEqual(status, 400)
        self.assertEqual(data["code"], "COLLECTOR_CONFIG_INVALID")
        start.assert_not_called()

    def test_empty_body_falls_back_to_default_config(self):
        with patch.object(service, "start_task", return_value=({"id": "x", "status": "running"}, 202)) as start:
            status, _ = self._post(None)
            self.assertEqual(status, 202)
            start.assert_called_once_with(None)
            start.reset_mock()
            status, _ = self._post(b"")
            self.assertEqual(status, 202)
            start.assert_called_once_with(None)

    def test_valid_injected_config_is_passed_to_task(self):
        body = json.dumps({"config": {"liepin": {"enabled": False}}}).encode()
        with patch.object(service, "start_task", return_value=({"id": "x", "status": "running"}, 202)) as start:
            status, _ = self._post(body, headers={"Content-Type": "application/json"})
        self.assertEqual(status, 202)
        start.assert_called_once()
        config = start.call_args.args[0]
        self.assertFalse(config["liepin"]["enabled"])
        self.assertEqual(config["liepin"]["cities"], ["020"])
        self.assertEqual(config["rate_limit"]["detail_cap_per_run"], 100)


if __name__ == "__main__":
    unittest.main()
