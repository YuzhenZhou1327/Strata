import unittest
from unittest.mock import patch

import httpx

from collector.src.__main__ import run_collection
from collector.src.ingest import fetch_preferences


def config(enabled=True, cities=None):
    return {
        "rate_limit": {"search_interval_sec": 0.01, "detail_interval_sec": 0.01, "detail_cap_per_run": 10},
        "liepin": {"enabled": enabled, "cities": cities or ["020"], "page_size": 40, "max_pages_per_keyword": 1},
    }


PREFS = {"roles": ["产品经理"], "locations": ["上海"], "salaryMin": None, "experienceMin": None, "keywordsInclude": [], "keywordsExclude": []}


class FetchPreferencesTest(unittest.TestCase):
    def test_missing_preferences_reports_unavailable(self):
        """偏好接口 404/不可用不能让整轮采集失败，但必须能被报告区分出来。"""
        request = httpx.Request("GET", "http://127.0.0.1:1/api/preferences")
        response = httpx.Response(404, request=request)
        with patch("collector.src.ingest.httpx.get", return_value=response):
            self.assertIsNone(fetch_preferences())

    def test_connection_error_reports_unavailable(self):
        with patch("collector.src.ingest.httpx.get", side_effect=httpx.ConnectError("refused")):
            self.assertIsNone(fetch_preferences())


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


class SearchScopeTest(unittest.TestCase):
    """搜索范围（关键词/城市）必须来自偏好，报告里原样交代；不允许静默兜底。"""

    def test_roles_and_include_keywords_both_drive_search(self):
        prefs = {**PREFS, "roles": [], "keywordsInclude": ["海外财务", "财务分析"], "locations": ["上海"]}
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=prefs), patch("collector.src.__main__.search_keyword", return_value=[]) as search, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        self.assertEqual([call.args[1] for call in search.call_args_list], ["海外财务", "财务分析"])
        self.assertEqual(report["search"]["keywords"], ["海外财务", "财务分析"])
        self.assertFalse(report["search"]["keywordFallback"])

    def test_default_keyword_only_when_nothing_configured(self):
        prefs = {**PREFS, "roles": [], "keywordsInclude": [], "locations": ["上海"]}
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=prefs), patch("collector.src.__main__.search_keyword", return_value=[]) as search, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        self.assertEqual([call.args[1] for call in search.call_args_list], ["产品经理"])
        self.assertTrue(report["search"]["keywordFallback"])

    def test_search_cities_come_from_preference_locations(self):
        prefs = {**PREFS, "roles": ["财务"], "locations": ["深圳", "远程", "杭州"]}
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=prefs), patch("collector.src.__main__.search_keyword", return_value=[]) as search, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        # 采集配置里写的是 020（上海），但偏好明确选了深圳/杭州 → 以偏好为准；「远程」不是城市
        self.assertEqual([call.args[2] for call in search.call_args_list], ["050090", "070020"])
        self.assertEqual(report["search"]["citySource"], "preferences")
        self.assertEqual(report["search"]["cityNames"], ["深圳", "杭州"])

    def test_unmapped_city_is_reported_and_config_used_as_fallback(self):
        prefs = {**PREFS, "roles": ["财务"], "locations": ["西安", "远程"]}
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=prefs), patch("collector.src.__main__.search_keyword", return_value=[]) as search, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        self.assertEqual([call.args[2] for call in search.call_args_list], ["020"])
        self.assertEqual(report["search"]["citySource"], "config")
        self.assertEqual(report["search"]["unmappedLocations"], ["西安"])

    def test_mixed_mapped_and_unmapped_cities_merge_config_fallback(self):
        """偏好 ['上海','西安']：不能因为上海已映射就丢掉设置里给西安补的城市码。"""
        prefs = {**PREFS, "roles": ["财务"], "locations": ["上海", "西安"]}
        with patch("collector.src.__main__.load_config", return_value=config(cities=["020", "029"])), patch("collector.src.__main__.fetch_preferences", return_value=prefs), patch("collector.src.__main__.search_keyword", return_value=[]) as search, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        self.assertEqual([call.args[2] for call in search.call_args_list], ["020", "029"])
        self.assertEqual(report["search"]["cities"], ["020", "029"])
        self.assertEqual(report["search"]["cityNames"], ["上海", "029"])
        self.assertEqual(report["search"]["citySource"], "preferences")
        self.assertEqual(report["search"]["unmappedLocations"], ["西安"])

    def test_unmapped_city_without_mapped_cities_merges_config_fallback(self):
        prefs = {**PREFS, "roles": ["财务"], "locations": ["西安"]}
        with patch("collector.src.__main__.load_config", return_value=config(cities=["020", "029"])), patch("collector.src.__main__.fetch_preferences", return_value=prefs), patch("collector.src.__main__.search_keyword", return_value=[]) as search, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        self.assertEqual([call.args[2] for call in search.call_args_list], ["020", "029"])
        self.assertEqual(report["search"]["cities"], ["020", "029"])
        self.assertEqual(report["search"]["citySource"], "config")
        self.assertEqual(report["search"]["unmappedLocations"], ["西安"])

    def test_already_known_jobs_are_counted_not_silently_dropped(self):
        job = {"title": "AI 产品经理", "company": "虚构公司", "location": "上海", "salary_min": 30000, "salary_max": 50000, "currency": "CNY", "source": "liepin", "source_url": "https://example.com/job/1", "description": "", "posted_at": None, "_require_work_years": ""}
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=PREFS), patch("collector.src.__main__.search_keyword", return_value=[job]), patch("collector.src.__main__.fetch_existing_job_urls", return_value={job["source_url"]}), patch("collector.src.__main__.fetch_detail") as detail, patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        self.assertEqual(report["alreadyKnown"], 1)
        self.assertEqual(report["inserted"], 0)
        detail.assert_not_called()

    def test_preferences_unavailable_is_flagged(self):
        with patch("collector.src.__main__.load_config", return_value=config()), patch("collector.src.__main__.fetch_preferences", return_value=None), patch("collector.src.__main__.search_keyword", return_value=[]), patch("collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}):
            report = run_collection()
        self.assertFalse(report["preferencesAvailable"])
        self.assertTrue(report["search"]["keywordFallback"])


if __name__ == "__main__":
    unittest.main()
