import unittest
from unittest.mock import patch

from collector.src import service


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


if __name__ == "__main__":
    unittest.main()
