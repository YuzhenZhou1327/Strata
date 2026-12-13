import unittest
from unittest.mock import patch

import httpx

from collector.src.__main__ import run_collection
from collector.src.ratelimit import RateLimiter
from collector.src.sources.official import monitor_company


def config(liepin=True, official=True, companies=None):
    return {
        "rate_limit": {"search_interval_sec": 0.01, "detail_interval_sec": 0.01, "detail_cap_per_run": 10},
        "liepin": {"enabled": liepin, "cities": ["020"], "page_size": 40, "max_pages_per_keyword": 1},
        "official": {"enabled": official, "companies": companies if companies is not None else [{"name": "示例", "career_url": "https://example.com/jobs", "enabled": True}]},
    }


PREFS = {"roles": ["产品经理"], "locations": ["上海"], "salaryMin": None, "experienceMin": None, "keywordsInclude": [], "keywordsExclude": []}


class CollectionRunTest(unittest.TestCase):
    def test_all_disabled_makes_no_api_or_source_requests(self):
        with patch("collector.src.__main__.load_config", return_value=config(False, False)), patch("collector.src.__main__.fetch_preferences") as preferences:
            report = run_collection()
        self.assertEqual(report["status"], "all_disabled")
        preferences.assert_not_called()

    def test_only_liepin_does_not_call_official(self):
        with patch("collector.src.__main__.load_config", return_value=config(True, False)), patch("collector.src.__main__.fetch_preferences", return_value=PREFS), patch("collector.src.__main__.search_keyword", return_value=[]), patch("collector.src.__main__.monitor_company") as official, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        official.assert_not_called()
        self.assertEqual(report["sources"][0]["name"], "猎聘")

    def test_only_official_and_single_company_disable(self):
        companies = [{"name": "启用", "career_url": "https://example.com/jobs", "enabled": True}, {"name": "停用", "career_url": "https://disabled.example", "enabled": False}]
        with patch("collector.src.__main__.load_config", return_value=config(False, True, companies)), patch("collector.src.__main__.fetch_preferences", return_value=PREFS), patch("collector.src.__main__.search_keyword") as liepin, patch("collector.src.__main__.monitor_company", return_value={"name": "启用", "status": "empty", "jobs": [], "error": None}), patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        liepin.assert_not_called()
        self.assertEqual([source["name"] for source in report["sources"] if source["status"] == "disabled"], ["猎聘", "停用"])


class StaticSourceTest(unittest.TestCase):
    PREFS = {"roles": ["产品经理"], "keywords_include": [], "locations": ["上海"]}

    def monitor(self, response):
        transport = httpx.MockTransport(lambda request: response)
        with httpx.Client(transport=transport) as client:
            return monitor_company(client, {"name": "样例", "career_url": "https://sample.example/jobs"}, self.PREFS, RateLimiter(0))

    def test_unregistered_static_page_can_add_source(self):
        html = '<a href="/job/1">上海 AI 产品经理</a>' + '岗位职责' * 200
        result = self.monitor(httpx.Response(200, text=html))
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["name"], "样例")
        self.assertEqual(result["jobs"][0]["title"], "上海 AI 产品经理")

    def test_static_page_without_matching_links_is_empty(self):
        result = self.monitor(httpx.Response(200, text='<a href="/about">关于我们</a>' + '公司介绍' * 200))
        self.assertEqual(result["status"], "empty")

    def test_request_failure_and_js_page_are_distinct(self):
        failed = self.monitor(httpx.Response(500, text="failure"))
        unsupported = self.monitor(httpx.Response(200, text="<html><body>short</body></html>"))
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(unsupported["status"], "unsupported")


if __name__ == "__main__":
    unittest.main()
