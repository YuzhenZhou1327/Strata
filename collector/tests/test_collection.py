import unittest
from unittest.mock import patch

import httpx

from collector.src.__main__ import run_collection
from collector.src.ingest import fetch_preferences


def config(enabled=True):
    return {
        "rate_limit": {"search_interval_sec": 0.01, "detail_interval_sec": 0.01, "detail_cap_per_run": 10},
        "liepin": {"enabled": enabled, "cities": ["020"], "page_size": 40, "max_pages_per_keyword": 1},
    }


PREFS = {"roles": ["产品经理"], "locations": ["上海"], "salaryMin": None, "experienceMin": None, "keywordsInclude": [], "keywordsExclude": []}


class FetchPreferencesTest(unittest.TestCase):
    def test_missing_preferences_falls_back_to_empty(self):
        """偏好接口 404/不可用不能让整轮采集失败（曾导致只显示「采集执行失败」）。"""
        request = httpx.Request("GET", "http://127.0.0.1:1/api/preferences")
        response = httpx.Response(404, request=request)
        with patch("collector.src.ingest.httpx.get", return_value=response):
            self.assertEqual(fetch_preferences(), {})

    def test_connection_error_falls_back_to_empty(self):
        with patch("collector.src.ingest.httpx.get", side_effect=httpx.ConnectError("refused")):
            self.assertEqual(fetch_preferences(), {})


class CollectionRunTest(unittest.TestCase):
    def test_disabled_makes_no_api_or_source_requests(self):
        with patch("collector.src.__main__.load_config", return_value=config(False)), patch("collector.src.__main__.fetch_preferences") as preferences, patch("collector.src.__main__.search_keyword") as search:
            report = run_collection()
        self.assertEqual(report["status"], "all_disabled")
        preferences.assert_not_called()
        search.assert_not_called()

    def test_empty_liepin_search_completes_without_ingest(self):
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=PREFS), patch("collector.src.__main__.search_keyword", return_value=[]), patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}) as ingest:
            report = run_collection()
        self.assertEqual(report["status"], "completed")
        self.assertEqual(report["sources"][0]["status"], "empty")
        ingest.assert_called_once_with([])

    def test_liepin_search_detail_filter_and_ingest_payload(self):
        job = {"title": "AI 产品经理", "company": "虚构公司", "location": "上海", "salary_min": 30000, "salary_max": 50000, "currency": "CNY", "source": "liepin", "source_url": "https://example.com/job/1", "description": "", "posted_at": None, "_require_work_years": ""}
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=PREFS), patch("collector.src.__main__.search_keyword", return_value=[job]), patch("collector.src.__main__.fetch_existing_job_urls", return_value=set()), patch("collector.src.__main__.fetch_detail", return_value="负责 AI 产品设计与指标分析"), patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 1, "skipped": 0, "updated": 0}) as ingest:
            report = run_collection()
        payload = ingest.call_args.args[0]
        self.assertEqual(payload[0]["title"], "AI 产品经理")
        self.assertEqual(payload[0]["description"], "负责 AI 产品设计与指标分析")
        self.assertEqual(report["inserted"], 1)
        self.assertEqual(report["sources"][0]["name"], "猎聘")


if __name__ == "__main__":
    unittest.main()
