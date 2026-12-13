import os
from pathlib import Path

import yaml


DEFAULT_DIR = Path(__file__).resolve().parent.parent
CONFIG_DIR = Path(os.environ.get("COLLECTOR_CONFIG_DIR", str(DEFAULT_DIR)))


class ConfigError(ValueError):
    pass


def _section(config: dict, key: str) -> dict:
    value = config.get(key) or {}
    if not isinstance(value, dict):
        raise ConfigError(f"{key} 必须是对象")
    return value


def _enabled(value: dict) -> bool:
    enabled = value.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ConfigError("enabled 必须是 true 或 false")
    return enabled


def load_config() -> dict:
    local_path = CONFIG_DIR / "config.local.yaml"
    default_path = CONFIG_DIR / "config.yaml"
    path = local_path if local_path.is_file() else default_path
    try:
        with open(path, encoding="utf-8") as file:
            config = yaml.safe_load(file) or {}
    except (OSError, yaml.YAMLError) as error:
        raise ConfigError("采集配置无法读取或不是有效 YAML") from error
    if not isinstance(config, dict):
        raise ConfigError("采集配置必须是对象")

    rate_limit = _section(config, "rate_limit")
    for key, default in (("search_interval_sec", 2), ("detail_interval_sec", 4), ("detail_cap_per_run", 100)):
        value = rate_limit.get(key, default)
        if not isinstance(value, (int, float)) or value <= 0:
            raise ConfigError(f"rate_limit.{key} 必须是正数")
        rate_limit[key] = value

    liepin = _section(config, "liepin")
    liepin["enabled"] = _enabled(liepin)
    cities = liepin.get("cities", ["020"])
    if not isinstance(cities, list) or not all(isinstance(city, str) for city in cities):
        raise ConfigError("liepin.cities 必须是城市码数组")
    liepin["cities"] = cities
    for key, default in (("page_size", 40), ("max_pages_per_keyword", 3)):
        value = liepin.get(key, default)
        if not isinstance(value, int) or value <= 0:
            raise ConfigError(f"liepin.{key} 必须是正整数")
        liepin[key] = value

    official = _section(config, "official")
    official["enabled"] = _enabled(official)
    companies = official.get("companies", [])
    if not isinstance(companies, list):
        raise ConfigError("official.companies 必须是数组")
    for company in companies:
        if not isinstance(company, dict) or not isinstance(company.get("name"), str) or not company["name"].strip():
            raise ConfigError("每家公司必须包含 name")
        if not isinstance(company.get("career_url", ""), str):
            raise ConfigError(f"{company['name']} 的 career_url 必须是字符串")
        company["enabled"] = _enabled(company)
        company.setdefault("career_url", "")
    official["companies"] = companies

    return {"rate_limit": rate_limit, "liepin": liepin, "official": official}
