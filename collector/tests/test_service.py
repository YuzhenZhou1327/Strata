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

    def test_completed_with_errors_still_triggers_scoring(self):
        """needs_login/partial 映射成 completed_with_errors 后仍要继续评分（只有 all_disabled 才跳过）。"""
        with patch.object(service, "execute"):
            task, _ = service.start_task(None)
        report = {"status": "completed_with_errors", "inserted": 0, "skipped": 0, "updated": 0, "sources": []}
        with patch("collector.src.service.run_collection", return_value=report), patch.object(
            service, "request_scoring", return_value={"started": 2, "mode": "started"}
        ) as scoring:
            service.execute(task["id"], None)
        with service.STATE_LOCK:
            saved = dict(service.TASKS[task["id"]])
        scoring.assert_called_once_with()
        self.assertEqual(saved["status"], "completed_with_errors")
        self.assertEqual(saved["collectionStatus"], "completed_with_errors")
        self.assertEqual(saved["scoring"], {"status": "started"})
        self.assertIsNone(saved["error"])

    def test_disabled_ai_scoring_marks_skipped_not_started(self):
        """AI 未启用时 /internal/score 返回 200 + started=0/FEATURE_DISABLED，应记 skipped。"""
        with patch.object(service, "execute"):
            task, _ = service.start_task(None)
        report = {"status": "completed", "inserted": 2, "skipped": 0, "updated": 0, "sources": []}
        with patch("collector.src.service.run_collection", return_value=report), patch.object(
            service,
            "request_scoring",
            return_value={"started": 0, "mode": "async", "scored": 0, "failed": 0, "error": "FEATURE_DISABLED"},
        ):
            service.execute(task["id"], None)
        with service.STATE_LOCK:
            saved = dict(service.TASKS[task["id"]])
        self.assertEqual(saved["status"], "completed")
        self.assertEqual(saved["scoring"], {"status": "skipped"})

    def test_all_disabled_skips_scoring_and_keeps_status(self):
        with patch.object(service, "execute"):
            task, _ = service.start_task(None)
        report = {"status": "all_disabled", "inserted": 0, "skipped": 0, "updated": 0, "sources": []}
        with patch("collector.src.service.run_collection", return_value=report), patch.object(
            service, "request_scoring"
        ) as scoring:
            service.execute(task["id"], None)
        scoring.assert_not_called()
        with service.STATE_LOCK:
            saved = dict(service.TASKS[task["id"]])
        self.assertEqual(saved["status"], "all_disabled")
        self.assertEqual(saved["collectionStatus"], "all_disabled")
        self.assertEqual(saved["scoring"], {"status": "skipped"})
        self.assertIsNone(saved["error"])

    def test_start_task_returns_409_while_boss_setup_in_progress(self):
        """等待 BOSS 登录期间禁止启动采集，避免与登录窗口抢同一个浏览器/profile。"""
        self.assertTrue(service.SETUP_LOCK.acquire(timeout=2))
        try:
            with patch.object(service, "execute"):
                body, status = service.start_task(None)
        finally:
            service.SETUP_LOCK.release()
        self.assertEqual(status, 409)
        self.assertEqual(body, {"error": service.BOSS_SETUP_IN_PROGRESS_ERROR, "code": "BOSS_SETUP_IN_PROGRESS"})
        # 登录窗口结束后恢复启动采集。
        with patch.object(service, "execute"):
            task, status = service.start_task(None)
        self.assertEqual(status, 202)
        self.assertEqual(task["status"], "running")
        with service.STATE_LOCK:
            service.TASKS[task["id"]]["status"] = "completed"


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


BOSS_OK_RESULT = {
    "ok": True,
    "message": "登录成功",
    "browser": "edge",
    "profileDir": "C:/Users/test/AppData/Roaming/strata-desktop/boss-profile",
    "copiedLoginState": True,
}


class BossSetupEndpointTest(unittest.TestCase):
    """POST /boss/setup：定长 JSON、参数校验、任务运行中 409、阻塞不占 STATE_LOCK、异常 500。"""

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

    def setUp(self):
        # 隔离共享的 LATEST_ID/TASKS，避免与 /runs 协议测试互相干扰。
        with service.STATE_LOCK:
            self._saved_tasks = dict(service.TASKS)
            self._saved_latest = service.LATEST_ID
            service.TASKS.clear()
            service.LATEST_ID = None

    def tearDown(self):
        with service.STATE_LOCK:
            service.TASKS.clear()
            service.TASKS.update(self._saved_tasks)
            service.LATEST_ID = self._saved_latest

    def _post(self, path="/boss/setup", body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("POST", path, body=body, headers=headers or {})
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def _raw_post(self, request: bytes):
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as sock:
            sock.sendall(request)
            chunks = []
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                chunks.append(chunk)
        head, _, body = b"".join(chunks).partition(b"\r\n\r\n")
        status = int(head.split(b" ", 2)[1])
        return status, json.loads(body)

    def test_setup_success_returns_200_and_passes_defaults(self):
        # 默认 timeoutSec=270：整条链路（collector→API→desktop app://）须在 ~270s 落定。
        with patch.object(service, "setup_boss_login", return_value=BOSS_OK_RESULT) as setup:
            for body in (b"", None):
                with self.subTest(body=body):
                    status, data = self._post(body=body)
                    self.assertEqual(status, 200)
                    self.assertEqual(data, BOSS_OK_RESULT)
                    setup.assert_called_once_with(browser="auto", timeout=270, copy_login_state=True)
                    setup.reset_mock()

    def test_setup_missing_content_length_empty_body_uses_defaults(self):
        with patch.object(service, "setup_boss_login", return_value=BOSS_OK_RESULT) as setup:
            status, data = self._raw_post(b"POST /boss/setup HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        self.assertEqual(status, 200)
        self.assertEqual(data, BOSS_OK_RESULT)
        setup.assert_called_once_with(browser="auto", timeout=270, copy_login_state=True)

    def test_setup_accepts_explicit_options_and_ok_false_is_still_200(self):
        result = {
            "ok": False,
            "message": "等待登录超时，请重试",
            "browser": "chrome",
            "profileDir": "C:/profile/boss",
            "copiedLoginState": False,
        }
        body = json.dumps({"browser": "chrome", "timeoutSec": 45, "copyLoginState": False, "unknown": 1}).encode()
        with patch.object(service, "setup_boss_login", return_value=result) as setup:
            status, data = self._post(body=body, headers={"Content-Type": "application/json"})
        self.assertEqual(status, 200)
        self.assertEqual(data, result)
        setup.assert_called_once_with(browser="chrome", timeout=45, copy_login_state=False)

    def test_setup_accepts_timeout_boundaries(self):
        for timeout in (30, 600):
            with self.subTest(timeout=timeout), patch.object(
                service, "setup_boss_login", return_value=BOSS_OK_RESULT
            ) as setup:
                status, data = self._post(body=json.dumps({"timeoutSec": timeout}).encode())
                self.assertEqual(status, 200)
                self.assertEqual(data, BOSS_OK_RESULT)
                setup.assert_called_once_with(browser="auto", timeout=timeout, copy_login_state=True)

    def test_setup_invalid_bodies_return_400_without_calling_setup(self):
        invalid_bodies = [
            (b"{bad", "有效 JSON"),
            (b"[]", "JSON 对象"),
            (b"null", "JSON 对象"),
            (b'"auto"', "JSON 对象"),
            (json.dumps({"browser": "firefox"}).encode(), "browser"),
            (json.dumps({"browser": "safari"}).encode(), "browser"),
            (json.dumps({"browser": None}).encode(), "browser"),
            (json.dumps({"timeoutSec": 29}).encode(), "timeoutSec"),
            (json.dumps({"timeoutSec": 601}).encode(), "timeoutSec"),
            (json.dumps({"timeoutSec": 30.5}).encode(), "timeoutSec"),
            (json.dumps({"timeoutSec": "300"}).encode(), "timeoutSec"),
            (json.dumps({"timeoutSec": True}).encode(), "timeoutSec"),
            (json.dumps({"copyLoginState": "true"}).encode(), "copyLoginState"),
            (json.dumps({"copyLoginState": 1}).encode(), "copyLoginState"),
            (json.dumps({"copyLoginState": None}).encode(), "copyLoginState"),
        ]
        with patch.object(service, "setup_boss_login") as setup:
            for body, expected in invalid_bodies:
                with self.subTest(body=body):
                    status, data = self._post(body=body)
                    self.assertEqual(status, 400)
                    self.assertIs(data["ok"], False)
                    self.assertIn(expected, data["error"])
            setup.assert_not_called()

    def test_setup_chunked_and_invalid_content_length_return_400(self):
        requests = [
            b"POST /boss/setup HTTP/1.1\r\nHost: 127.0.0.1\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
            b"POST /boss/setup HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: abc\r\n\r\n",
            b"POST /boss/setup HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: -1\r\n\r\n",
        ]
        with patch.object(service, "setup_boss_login") as setup:
            for request in requests:
                with self.subTest(request=request[:60]):
                    status, data = self._raw_post(request)
                    self.assertEqual(status, 400)
                    self.assertIs(data["ok"], False)
                    self.assertTrue(data["error"])
            setup.assert_not_called()

    def test_setup_while_collection_running_returns_409(self):
        with service.STATE_LOCK:
            service.TASKS["running-task"] = {"id": "running-task", "status": "running"}
            service.LATEST_ID = "running-task"
        with patch.object(service, "setup_boss_login") as setup:
            status, data = self._post()
        self.assertEqual(status, 409)
        self.assertEqual(data, {"ok": False, "error": "采集任务运行中，请等待本轮采集结束后再打开 BOSS 登录窗口"})
        setup.assert_not_called()

    def test_setup_allowed_when_latest_task_finished_with_errors(self):
        # needs_login/partial 映射的 completed_with_errors 已结束，不应再拦登录窗口。
        with service.STATE_LOCK:
            service.TASKS["finished"] = {"id": "finished", "status": "completed_with_errors"}
            service.LATEST_ID = "finished"
        with patch.object(service, "setup_boss_login", return_value=BOSS_OK_RESULT) as setup:
            status, data = self._post()
        self.assertEqual(status, 200)
        self.assertEqual(data, BOSS_OK_RESULT)
        setup.assert_called_once()

    def test_setup_unexpected_exception_returns_500_and_releases_lock(self):
        with patch.object(service, "setup_boss_login", side_effect=RuntimeError("boom")) as setup:
            status, data = self._post()
            self.assertEqual(status, 500)
            self.assertIs(data["ok"], False)
            self.assertTrue(data["error"].startswith("打开 BOSS 登录窗口失败："))
            self.assertIn("RuntimeError: boom", data["error"])
            setup.assert_called_once()
            # 异常后必须释放 SETUP_LOCK，否则后续登录窗口永远 409。
            setup.side_effect = None
            setup.return_value = BOSS_OK_RESULT
            status, data = self._post()
        self.assertEqual(status, 200)
        self.assertEqual(data, BOSS_OK_RESULT)

    def test_setup_exception_detail_is_truncated(self):
        with patch.object(service, "setup_boss_login", side_effect=RuntimeError("x" * 1000)):
            status, data = self._post()
        self.assertEqual(status, 500)
        prefix = "打开 BOSS 登录窗口失败："
        self.assertTrue(data["error"].startswith(prefix))
        self.assertIn("RuntimeError:", data["error"])
        self.assertLessEqual(len(data["error"]), len(prefix) + 300)

    def test_setup_blocks_runs_and_second_window_without_holding_state_lock(self):
        started = threading.Event()
        release = threading.Event()

        def slow_setup(**kwargs):
            started.set()
            self.assertTrue(release.wait(timeout=10))
            return BOSS_OK_RESULT

        first: dict[str, tuple[int, dict]] = {}

        def first_call():
            first["value"] = self._post()

        with patch.object(service, "setup_boss_login", side_effect=slow_setup):
            thread = threading.Thread(target=first_call)
            thread.start()
            self.assertTrue(started.wait(timeout=5))
            try:
                # 登录等待期间 STATE_LOCK 不得被占用：否则 /runs 启停与 /runs/latest 查询全被卡住。
                self.assertTrue(service.STATE_LOCK.acquire(timeout=1))
                service.STATE_LOCK.release()
                # 等待登录期间启动采集应直接 409，避免采集与登录窗口抢同一个浏览器/profile。
                status, data = self._post("/runs", body=None)
                self.assertEqual(status, 409)
                self.assertEqual(data["error"], service.BOSS_SETUP_IN_PROGRESS_ERROR)
                self.assertEqual(data["code"], "BOSS_SETUP_IN_PROGRESS")
                # 已有登录窗口在打开时，第二个 /boss/setup 快速 409，而不是排队或并行开第二个浏览器。
                status, data = self._post()
                self.assertEqual(status, 409)
                self.assertEqual(data, {"ok": False, "error": service.BOSS_SETUP_BUSY_ERROR})
            finally:
                release.set()
                thread.join(timeout=10)
        self.assertIn("value", first)
        self.assertEqual(first["value"][0], 200)
        self.assertEqual(first["value"][1], BOSS_OK_RESULT)
        # 登录窗口结束后 SETUP_LOCK 已释放（handler 先释放锁再写响应）：采集可启动、登录窗口可再次打开。
        with patch.object(service, "execute"), patch.object(
            service, "setup_boss_login", return_value=BOSS_OK_RESULT
        ) as setup:
            task, task_status = service.start_task(None)
            self.assertEqual(task_status, 202)
            self.assertEqual(task["status"], "running")
            with service.STATE_LOCK:
                service.TASKS[task["id"]]["status"] = "completed"
            status, data = self._post()
        self.assertEqual(status, 200)
        self.assertEqual(data, BOSS_OK_RESULT)
        setup.assert_called_once()


if __name__ == "__main__":
    unittest.main()
