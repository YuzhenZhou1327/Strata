import unittest
from unittest.mock import patch

from collector.src import service


class ServiceTest(unittest.TestCase):
    def test_concurrent_start_returns_existing_running_task(self):
        with patch.object(service, "execute"):
            first, first_status = service.start_task()
            second, second_status = service.start_task()
        self.assertEqual(first_status, 202)
        self.assertEqual(second_status, 409)
        self.assertEqual(first["id"], second["id"])
        with service.STATE_LOCK:
            service.TASKS[first["id"]]["status"] = "completed"


if __name__ == "__main__":
    unittest.main()
