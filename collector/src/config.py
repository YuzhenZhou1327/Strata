import os
from pathlib import Path

import yaml


DEFAULT_DIR = Path(__file__).resolve().parent.parent
CONFIG_DIR = Path(os.environ.get("COLLECTOR_CONFIG_DIR", str(DEFAULT_DIR)))


class ConfigError(ValueError):
    pass


def validate_config(config: object) -> dict:
    """校验一份采集配置（文件来源或 API 注入共用同一套规则）。"""
    if not isinstance(config, dict):
        raise ConfigError("采集配置必须是对象")

    rate_limit = config.get("rate_limit") or {}
    liepin = config.get("liepin") or {}
    if not isinstance(rate_limit, dict) or not isinstance(liepin, dict):
        raise ConfigError("rate_limit 和 liepin 必须是对象")
    for key, default in (("search_interval_sec", 2), ("detail_interval_sec", 4), ("detail_cap_per_run", 100)):
        value = rate_limit.get(key, default)
        if not isinstance(value, (int, float)) or value <= 0:
            raise ConfigError(f"rate_limit.{key} 必须是正数")
        rate_limit[key] = value

    enabled = liepin.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ConfigError("enabled 必须是 true 或 false")
    liepin["enabled"] = enabled
    cities = liepin.get("cities", ["020"])
    if not isinstance(cities, list) or not all(isinstance(city, str) for city in cities):
        raise ConfigError("liepin.cities 必须是城市码数组")
    if not cities:
        # 空城市列表会让整轮采集静默地一次都不搜索（报告全是 0），必须当配置错误报出来
        raise ConfigError("liepin.cities 至少需要 1 个城市码")
    liepin["cities"] = cities
    for key, default in (("page_size", 40), ("max_pages_per_keyword", 3)):
        value = liepin.get(key, default)
        if not isinstance(value, int) or value <= 0:
            raise ConfigError(f"liepin.{key} 必须是正整数")
        liepin[key] = value

    return {"rate_limit": rate_limit, "liepin": liepin}


def load_config() -> dict:
    local_path = CONFIG_DIR / "config.local.yaml"
    default_path = CONFIG_DIR / "config.yaml"
    path = local_path if local_path.is_file() else default_path
    try:
        with open(path, encoding="utf-8") as file:
            config = yaml.safe_load(file) or {}
    except (OSError, yaml.YAMLError) as error:
        raise ConfigError("采集配置无法读取或不是有效 YAML") from error
    return validate_config(config)
