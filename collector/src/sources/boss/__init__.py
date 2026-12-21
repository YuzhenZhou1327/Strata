"""BOSS 直聘数据源（Strata 第二数据源）。

对 eatmoreduck/boss-zhipin-scraper（MIT）的 CDP 被动捕获方案做适配：
- ``cdp.py``：CDP 会话、被动列表捕获、登录探测/等待、详情提取、浏览器定位/归属核对、
  只复制 zhipin 相关域名 Cookie 的安全登录态迁移；
- ``source.py``：城市计划、BOSS 搜索/详情/过滤/入库采集流程、setup 登录窗口流程；
- ``city_codes.py``：内嵌 374 城 BOSS 城市码表。
接口契约与运行边界见同目录 README.md。
"""

from .source import (
    boss_search_plan,
    map_boss_job,
    parse_salary,
    run_boss_collection,
    setup_boss_login,
)

__all__ = [
    "boss_search_plan",
    "map_boss_job",
    "parse_salary",
    "run_boss_collection",
    "setup_boss_login",
]
