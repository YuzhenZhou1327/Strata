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

    def test_load_config_reads_boss_section(self):
        value = {
            **BASE,
            "boss": {
                "enabled": True,
                "browser": "chrome",
                "cities": ["上海", "050090"],
                "max_pages_per_keyword": 5,
                "detail_cap_per_run": 30,
                "cdp_port": 9333,
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            self.write(directory, "config.yaml", value)
            with patch.object(config_module, "CONFIG_DIR", Path(directory)):
                loaded = config_module.load_config()
        self.assertEqual(loaded["boss"]["enabled"], True)
        self.assertEqual(loaded["boss"]["browser"], "chrome")
        self.assertEqual(loaded["boss"]["cities"], ["上海", "050090"])
        self.assertEqual(loaded["boss"]["max_pages_per_keyword"], 5)
        self.assertEqual(loaded["boss"]["detail_cap_per_run"], 30)
        self.assertEqual(loaded["boss"]["cdp_port"], 9333)


BOSS_DEFAULTS = {
    "enabled": True,
    "browser": "auto",
    "cities": ["上海"],
    "max_pages_per_keyword": 3,
    "detail_cap_per_run": 15,
    "cdp_port": 9222,
}


class BossConfigTest(unittest.TestCase):
    def test_missing_boss_section_defaults_to_disabled(self):
        """旧配置/旧测试没有 boss 段：视为 BOSS 关闭并补全默认值，不凭空多跑浏览器来源。"""
        loaded = config_module.validate_config(BASE)
        self.assertEqual(loaded["boss"], {**BOSS_DEFAULTS, "enabled": False})
        self.assertIn("rate_limit", loaded)
        self.assertIn("liepin", loaded)

    def test_boss_null_is_treated_as_missing_and_disabled(self):
        loaded = config_module.validate_config({**BASE, "boss": None})
        self.assertEqual(loaded["boss"], {**BOSS_DEFAULTS, "enabled": False})

    def test_empty_boss_object_enables_with_defaults(self):
        loaded = config_module.validate_config({**BASE, "boss": {}})
        self.assertEqual(loaded["boss"], BOSS_DEFAULTS)

    def test_boss_explicit_values_and_boundaries_are_kept(self):
        loaded = config_module.validate_config(
            {
                **BASE,
                "boss": {
                    "enabled": False,
                    "browser": "edge",
                    "cities": [" 上海 ", "050090"],
                    "max_pages_per_keyword": 20,
                    "detail_cap_per_run": 200,
                    "cdp_port": 1024,
                },
            }
        )
        self.assertEqual(
            loaded["boss"],
            {
                "enabled": False,
                "browser": "edge",
                "cities": ["上海", "050090"],
                "max_pages_per_keyword": 20,
                "detail_cap_per_run": 200,
                "cdp_port": 1024,
            },
        )
        upper = config_module.validate_config(
            {**BASE, "boss": {"max_pages_per_keyword": 1, "detail_cap_per_run": 1, "cdp_port": 65535}}
        )
        self.assertEqual(upper["boss"]["max_pages_per_keyword"], 1)
        self.assertEqual(upper["boss"]["detail_cap_per_run"], 1)
        self.assertEqual(upper["boss"]["cdp_port"], 65535)

    def test_boss_invalid_types_and_ranges_raise_config_error(self):
        invalid_cases = [
            ({"boss": []}, "boss 必须是对象"),
            ({"boss": "auto"}, "boss 必须是对象"),
            ({"boss": 123}, "boss 必须是对象"),
            ({"boss": {"enabled": "yes"}}, "boss.enabled"),
            ({"boss": {"browser": "firefox"}}, "boss.browser"),
            ({"boss": {"browser": None}}, "boss.browser"),
            ({"boss": {"cities": []}}, "boss.cities 至少需要 1 个城市"),
            ({"boss": {"cities": ["", "  "]}}, "boss.cities 至少需要 1 个城市"),
            ({"boss": {"cities": ["上海", "  "]}}, "boss.cities"),
            ({"boss": {"cities": "上海"}}, "boss.cities"),
            ({"boss": {"cities": ["上海", 123]}}, "boss.cities"),
            ({"boss": {"max_pages_per_keyword": 0}}, "boss.max_pages_per_keyword"),
            ({"boss": {"max_pages_per_keyword": -1}}, "boss.max_pages_per_keyword"),
            ({"boss": {"max_pages_per_keyword": 21}}, "boss.max_pages_per_keyword"),
            ({"boss": {"max_pages_per_keyword": True}}, "boss.max_pages_per_keyword"),
            ({"boss": {"max_pages_per_keyword": "3"}}, "boss.max_pages_per_keyword"),
            ({"boss": {"max_pages_per_keyword": 3.0}}, "boss.max_pages_per_keyword"),
            ({"boss": {"detail_cap_per_run": 0}}, "boss.detail_cap_per_run"),
            ({"boss": {"detail_cap_per_run": 201}}, "boss.detail_cap_per_run"),
            ({"boss": {"detail_cap_per_run": True}}, "boss.detail_cap_per_run"),
            ({"boss": {"detail_cap_per_run": "15"}}, "boss.detail_cap_per_run"),
            ({"boss": {"cdp_port": 1023}}, "boss.cdp_port"),
            ({"boss": {"cdp_port": 65536}}, "boss.cdp_port"),
            ({"boss": {"cdp_port": True}}, "boss.cdp_port"),
            ({"boss": {"cdp_port": "9222"}}, "boss.cdp_port"),
        ]
        for override, message in invalid_cases:
            with self.subTest(override=override):
                with self.assertRaises(config_module.ConfigError) as caught:
                    config_module.validate_config({**BASE, **override})
                self.assertIn(message, str(caught.exception))

    def test_boss_cities_accept_only_non_blank_strings(self):
        for cities in [["上海"], ["050090"], ["上海", "北京", "050090"]]:
            with self.subTest(cities=cities):
                loaded = config_module.validate_config({**BASE, "boss": {"cities": cities}})
                self.assertEqual(loaded["boss"]["cities"], cities)

    def test_unknown_boss_keys_are_ignored_by_orchestration(self):
        """BOSS 模块未来可能加键；旧配置校验不应因未知键失败（与 liepin 段行为一致）。"""
        loaded = config_module.validate_config({**BASE, "boss": {"enabled": True, "future_flag": 1}})
        self.assertTrue(loaded["boss"]["enabled"])
        self.assertEqual(loaded["boss"]["future_flag"], 1)


if __name__ == "__main__":
    unittest.main()
