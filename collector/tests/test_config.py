import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import yaml

from collector.src import config as config_module


BASE = {
    "rate_limit": {"search_interval_sec": 2, "detail_interval_sec": 4, "detail_cap_per_run": 100},
    "liepin": {"cities": ["020"], "page_size": 40, "max_pages_per_keyword": 3},
}


class ConfigTest(unittest.TestCase):
    def write(self, directory: str, name: str, value: dict) -> None:
        Path(directory, name).write_text(yaml.safe_dump(value, allow_unicode=True), encoding="utf-8")

    def test_old_config_defaults_to_enabled_and_ignores_official(self):
        with tempfile.TemporaryDirectory() as directory:
            self.write(directory, "config.yaml", {**BASE, "official": {"enabled": True, "companies": []}})
            with patch.object(config_module, "CONFIG_DIR", Path(directory)):
                loaded = config_module.load_config()
        self.assertTrue(loaded["liepin"]["enabled"])
        self.assertNotIn("official", loaded)

    def test_whole_local_file_overrides_default(self):
        local = {**BASE, "liepin": {**BASE["liepin"], "enabled": False, "cities": ["010"]}}
        with tempfile.TemporaryDirectory() as directory:
            self.write(directory, "config.yaml", BASE)
            self.write(directory, "config.local.yaml", local)
            with patch.object(config_module, "CONFIG_DIR", Path(directory)):
                loaded = config_module.load_config()
        self.assertFalse(loaded["liepin"]["enabled"])
        self.assertEqual(loaded["liepin"]["cities"], ["010"])

    def test_invalid_enabled_is_config_error(self):
        invalid = {**BASE, "liepin": {**BASE["liepin"], "enabled": "false"}}
        with tempfile.TemporaryDirectory() as directory:
            self.write(directory, "config.yaml", invalid)
            with patch.object(config_module, "CONFIG_DIR", Path(directory)):
                with self.assertRaises(config_module.ConfigError):
                    config_module.load_config()


if __name__ == "__main__":
    unittest.main()
