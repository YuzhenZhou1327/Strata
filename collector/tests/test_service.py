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
