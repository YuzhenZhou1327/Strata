import os
from pathlib import Path

import yaml


DEFAULT_DIR = Path(__file__).resolve().parent.parent
CONFIG_DIR = Path(os.environ.get("COLLECTOR_CONFIG_DIR", str(DEFAULT_DIR)))


class ConfigError(ValueError):
    pass


DEFAULT_BOSS_CITIES = ["上海"]


def _validate_boss(raw: object) -> dict:
    """校验 BOSS 直聘配置；缺省（旧配置没有 boss 段）视为关闭并补默认值。"""
    if raw is None:
        # 旧配置/旧测试/旧 config.local.yaml 没有 boss 段：必须当作关闭，
        # 否则升级后会在用户不知情时多跑一个浏览器来源。
        return {
            "enabled": False,
            "browser": "auto",
            "cities": list(DEFAULT_BOSS_CITIES),
            "max_pages_per_keyword": 3,
            "detail_cap_per_run": 15,
            "cdp_port": 9222,
        }
    if not isinstance(raw, dict):
        raise ConfigError("boss 必须是对象")
    boss = raw

    enabled = boss.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ConfigError("boss.enabled 必须是 true 或 false")
    boss["enabled"] = enabled

    browser = boss.get("browser", "auto")
    if browser not in ("auto", "edge", "chrome"):
        raise ConfigError("boss.browser 必须是 auto、edge 或 chrome")
    boss["browser"] = browser

    raw_cities = boss.get("cities", list(DEFAULT_BOSS_CITIES))
    if not isinstance(raw_cities, list) or not all(isinstance(city, str) for city in raw_cities):
        raise ConfigError("boss.cities 必须是城市名或 9 位城市码数组")
    cities = [city.strip() for city in raw_cities]
    if not cities or not any(cities):
        raise ConfigError("boss.cities 至少需要 1 个城市")
    if any(not city for city in cities):
        raise ConfigError("boss.cities 不能包含空白城市")
    boss["cities"] = cities

    max_pages = boss.get("max_pages_per_keyword", 3)
    if isinstance(max_pages, bool) or not isinstance(max_pages, int) or not 1 <= max_pages <= 20:
        raise ConfigError("boss.max_pages_per_keyword 必须是 1~20 的整数")
    boss["max_pages_per_keyword"] = max_pages

    detail_cap = boss.get("detail_cap_per_run", 15)
    if isinstance(detail_cap, bool) or not isinstance(detail_cap, int) or not 1 <= detail_cap <= 200:
        raise ConfigError("boss.detail_cap_per_run 必须是 1~200 的整数")
    boss["detail_cap_per_run"] = detail_cap

    cdp_port = boss.get("cdp_port", 9222)
    if isinstance(cdp_port, bool) or not isinstance(cdp_port, int) or not 1024 <= cdp_port <= 65535:
        raise ConfigError("boss.cdp_port 必须是 1024~65535 的整数")
    boss["cdp_port"] = cdp_port

    return boss


def validate_config(config: object) -> dict:
    """校验一份采集配置（文件来源或 API 注入共用同一套规则）。"""
    if not isinstance(config, dict):
        raise ConfigError("采集配置必须是对象")

    rate_limit = config.get("rate_limit") or {}
    liepin = config.get("liepin") or {}
    boss = _validate_boss(config.get("boss"))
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

    return {"rate_limit": rate_limit, "liepin": liepin, "boss": boss}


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
