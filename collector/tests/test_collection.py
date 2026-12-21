import unittest
from unittest.mock import patch

import httpx

from collector.src.__main__ import run_collection
from collector.src.ingest import fetch_preferences
from collector.src.match import normalize_prefs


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


# boss_collector.boss_search_plan 的原始形状（4 键城市计划）；keywords/keywordFallback 由编排层补齐。
BOSS_PLAN = {
    "cities": ["上海"],
    "cityNames": ["上海"],
    "citySource": "preferences",
    "unmappedLocations": [],
}


def multi_config(liepin_enabled=True, boss_enabled=True):
    """猎聘 + BOSS 双源配置；数值与 config.yaml 默认值一致，便于断言合并结果。"""
    return {
        "rate_limit": {"search_interval_sec": 0.01, "detail_interval_sec": 0.01, "detail_cap_per_run": 10},
        "liepin": {"enabled": liepin_enabled, "cities": ["020"], "page_size": 40, "max_pages_per_keyword": 1},
        "boss": {
            "enabled": boss_enabled,
            "browser": "auto",
            "cities": ["上海"],
            "max_pages_per_keyword": 2,
            "detail_cap_per_run": 15,
            "cdp_port": 9222,
        },
    }


def boss_result(
    status="success",
    extracted=2,
    inserted=2,
    skipped=0,
    updated=0,
    filtered=0,
    filter_reasons=None,
    searched=5,
    already_known=0,
    detail_used=1,
    rate_limited=False,
    error=None,
    search=None,
):
    """按 boss 模块契约构造 run_boss_collection 返回值（mock 用）。"""
    plan = BOSS_PLAN if search is None else search
    return {
        "source": {
            "name": "BOSS直聘",
            "kind": "boss",
            "status": status,
            "extracted": extracted,
            "error": error,
            "search": plan,
        },
        "search": plan,
        "searched": searched,
        "alreadyKnown": already_known,
        "inserted": inserted,
        "skipped": skipped,
        "updated": updated,
        "filtered": filtered,
        "filterReasons": filter_reasons or {},
        "detailUsed": detail_used,
        "detailCap": 15,
        "rateLimited": rate_limited,
    }


def liepin_job(**overrides):
    job = {
        "title": "AI 产品经理",
        "company": "虚构公司",
        "location": "上海",
        "salary_min": 30000,
        "salary_max": 50000,
        "currency": "CNY",
        "source": "liepin",
        "source_url": "https://example.com/job/1",
        "description": "",
        "posted_at": None,
        "_require_work_years": "",
    }
    job.update(overrides)
    return job


class BossCollectionRunTest(unittest.TestCase):
    """双源编排：默认关闭旧配置、两源合计、搜索计划归属、状态映射与来源顺序。"""

    def test_missing_boss_section_keeps_boss_disabled_without_calling_boss(self):
        """旧配置只有 liepin：BOSS 来源显示 disabled，但猎聘报告字段保持旧语义。"""
        with patch("collector.src.__main__.load_config", return_value=config()), patch(
            "collector.src.__main__.fetch_preferences", return_value=PREFS
        ), patch("collector.src.__main__.search_keyword", return_value=[liepin_job()]), patch(
            "collector.src.__main__.fetch_existing_job_urls", return_value=set()
        ), patch(
            "collector.src.__main__.fetch_detail", return_value="负责 AI 产品设计与指标分析"
        ), patch(
            "collector.src.__main__.ingest_jobs", return_value={"inserted": 1, "skipped": 0, "updated": 0}
        ), patch("collector.src.__main__.run_boss_collection") as boss_run:
            report = run_collection()
        boss_run.assert_not_called()
        self.assertEqual(report["status"], "completed")
        self.assertEqual([source["name"] for source in report["sources"]], ["猎聘", "BOSS直聘"])
        self.assertEqual([source["kind"] for source in report["sources"]], ["liepin", "boss"])
        self.assertEqual(
            report["sources"][1],
            {"name": "BOSS直聘", "kind": "boss", "status": "disabled", "extracted": 0, "error": None},
        )
        self.assertEqual(report["sources"][0]["status"], "success")
        self.assertEqual(report["detailCap"], 10)
        self.assertEqual(report["inserted"], 1)
        self.assertEqual(report["searched"], 1)
        self.assertEqual(report["search"]["keywords"], ["产品经理"])
        self.assertIs(report["search"], report["sources"][0]["search"])

    def test_both_sources_merge_counts_filter_reasons_and_plans(self):
        prefs = {**PREFS, "keywordsExclude": ["外包"]}
        jobs = [
            liepin_job(),
            liepin_job(title="外包产品经理", source_url="https://example.com/job/2"),
        ]
        boss = boss_result(
            status="success",
            extracted=2,
            inserted=2,
            skipped=1,
            updated=1,
            filtered=2,
            filter_reasons={"薪资不匹配": 2},
            searched=5,
            already_known=3,
            detail_used=4,
        )
        with patch("collector.src.__main__.load_config", return_value=multi_config()), patch(
            "collector.src.__main__.fetch_preferences", return_value=prefs
        ) as fetch_prefs, patch(
            "collector.src.__main__.search_keyword", return_value=jobs
        ), patch(
            "collector.src.__main__.fetch_existing_job_urls", return_value=set()
        ), patch(
            "collector.src.__main__.fetch_detail", return_value="负责 AI 产品设计与指标分析"
        ), patch(
            "collector.src.__main__.ingest_jobs", return_value={"inserted": 1, "skipped": 0, "updated": 0}
        ), patch("collector.src.__main__.run_boss_collection", return_value=boss) as boss_run:
            report = run_collection()
        fetch_prefs.assert_called_once_with()
        boss_run.assert_called_once()
        boss_cfg, boss_prefs, boss_keywords, boss_fallback = boss_run.call_args.args
        self.assertEqual(boss_cfg, multi_config()["boss"])
        self.assertEqual(boss_prefs, normalize_prefs(prefs))
        self.assertEqual(boss_keywords, ["产品经理"])
        self.assertFalse(boss_fallback)

        self.assertEqual(report["status"], "completed")
        self.assertEqual(report["inserted"], 3)
        self.assertEqual(report["skipped"], 1)
        self.assertEqual(report["updated"], 1)
        self.assertEqual(report["filtered"], 3)
        self.assertEqual(report["filterReasons"], {"命中排除关键词": 1, "薪资不匹配": 2})
        self.assertEqual(report["searched"], 7)
        self.assertEqual(report["alreadyKnown"], 3)
        self.assertEqual(report["detailUsed"], 4)
        self.assertEqual(report["detailCap"], 25)
        self.assertFalse(report["rateLimited"])
        self.assertTrue(report["preferencesAvailable"])

        self.assertEqual([source["name"] for source in report["sources"]], ["猎聘", "BOSS直聘"])
        liepin_source, boss_source = report["sources"]
        self.assertEqual(liepin_source["status"], "success")
        self.assertEqual(liepin_source["extracted"], 1)
        self.assertEqual(liepin_source["inserted"], 1)
        self.assertEqual(liepin_source["search"], report["search"])
        self.assertEqual(report["search"]["keywords"], ["产品经理"])
        self.assertEqual(boss_source["status"], "success")
        self.assertEqual(boss_source["extracted"], 2)
        self.assertEqual(boss_source["inserted"], 2)
        self.assertEqual(boss_source["skipped"], 1)
        self.assertEqual(boss_source["updated"], 1)
        # BOSS 的 4 键城市计划由编排层补齐 keywords/keywordFallback（与顶层猎聘 plan 同形）。
        self.assertEqual(boss_source["search"], {**BOSS_PLAN, "keywords": ["产品经理"], "keywordFallback": False})
        self.assertIsNone(boss_source["error"])

    def test_boss_partial_merges_filter_reasons_and_rate_limit(self):
        prefs = {**PREFS, "keywordsExclude": ["外包"]}
        jobs = [
            liepin_job(),
            liepin_job(title="外包产品经理", source_url="https://example.com/job/2"),
        ]
        boss = boss_result(
            status="partial",
            extracted=0,
            inserted=0,
            skipped=0,
            updated=0,
            filtered=2,
            filter_reasons={"命中排除关键词": 2, "城市不匹配": 1},
            searched=4,
            already_known=0,
            detail_used=2,
            rate_limited=True,
            error="2 个请求未完成",
        )
        with patch("collector.src.__main__.load_config", return_value=multi_config()), patch(
            "collector.src.__main__.fetch_preferences", return_value=prefs
        ), patch("collector.src.__main__.search_keyword", return_value=jobs), patch(
            "collector.src.__main__.fetch_existing_job_urls", return_value=set()
        ), patch(
            "collector.src.__main__.fetch_detail", return_value="负责 AI 产品设计与指标分析"
        ), patch(
            "collector.src.__main__.ingest_jobs", return_value={"inserted": 1, "skipped": 0, "updated": 0}
        ), patch("collector.src.__main__.run_boss_collection", return_value=boss):
            report = run_collection()
        self.assertEqual(report["status"], "completed_with_errors")
        self.assertEqual(report["inserted"], 1)
        self.assertEqual(report["filtered"], 3)
        self.assertEqual(report["filterReasons"], {"命中排除关键词": 3, "城市不匹配": 1})
        self.assertEqual(report["searched"], 6)
        self.assertEqual(report["detailUsed"], 2)
        self.assertEqual(report["detailCap"], 25)
        self.assertTrue(report["rateLimited"])
        self.assertEqual([source["status"] for source in report["sources"]], ["success", "partial"])
        self.assertEqual(report["sources"][1]["error"], "2 个请求未完成")

    def test_boss_needs_login_marks_completed_with_errors_and_keeps_liepin_results(self):
        boss = boss_result(
            status="needs_login",
            extracted=0,
            inserted=0,
            skipped=0,
            updated=0,
            filtered=0,
            filter_reasons={},
            searched=0,
            already_known=0,
            detail_used=0,
            error="BOSS 直聘登录状态已失效，请先打开登录窗口完成登录",
        )
        with patch("collector.src.__main__.load_config", return_value=multi_config()), patch(
            "collector.src.__main__.fetch_preferences", return_value=PREFS
        ), patch("collector.src.__main__.search_keyword", return_value=[]), patch(
            "collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}
        ) as ingest, patch("collector.src.__main__.run_boss_collection", return_value=boss):
            report = run_collection()
        ingest.assert_called_once_with([])
        # needs_login 属于「需要用户处理」，映射为 completed_with_errors（service 据此继续评分）。
        self.assertEqual(report["status"], "completed_with_errors")
        self.assertEqual(report["sources"][0]["status"], "empty")
        self.assertEqual(report["sources"][1]["status"], "needs_login")
        self.assertIn("登录", report["sources"][1]["error"])
        # 两源都启用时顶层 search 仍用猎聘 plan。
        self.assertEqual(report["search"], report["sources"][0]["search"])
        self.assertEqual(report["search"]["keywords"], ["产品经理"])

    def test_boss_failed_marks_round_completed_with_errors(self):
        boss = boss_result(
            status="failed",
            extracted=0,
            inserted=0,
            skipped=0,
            updated=0,
            filtered=0,
            filter_reasons={},
            searched=2,
            already_known=0,
            detail_used=0,
            error="浏览器启动失败",
        )
        with patch("collector.src.__main__.load_config", return_value=multi_config()), patch(
            "collector.src.__main__.fetch_preferences", return_value=PREFS
        ), patch("collector.src.__main__.search_keyword", return_value=[]), patch(
            "collector.src.__main__.ingest_jobs", return_value={"inserted": 0, "skipped": 0, "updated": 0}
        ), patch("collector.src.__main__.run_boss_collection", return_value=boss):
            report = run_collection()
        self.assertEqual(report["status"], "completed_with_errors")
        self.assertEqual(report["sources"][0]["status"], "empty")
        self.assertEqual(report["sources"][1]["status"], "failed")
        self.assertEqual(report["sources"][1]["error"], "浏览器启动失败")

    def test_boss_phase_exception_keeps_liepin_results_and_marks_completed_with_errors(self):
        """BOSS 阶段意外异常（如查询已采集/入库 API 失败）：保留猎聘计数与来源，BOSS 记 failed。"""
        with patch("collector.src.__main__.load_config", return_value=multi_config()), patch(
            "collector.src.__main__.fetch_preferences", return_value=PREFS
        ), patch("collector.src.__main__.search_keyword", return_value=[liepin_job()]), patch(
            "collector.src.__main__.fetch_existing_job_urls", return_value=set()
        ), patch(
            "collector.src.__main__.fetch_detail", return_value="负责 AI 产品设计与指标分析"
        ), patch(
            "collector.src.__main__.ingest_jobs", return_value={"inserted": 1, "skipped": 0, "updated": 0}
        ) as ingest, patch(
            "collector.src.__main__.run_boss_collection", side_effect=RuntimeError("ingest boom")
        ):
            report = run_collection()

        # 猎聘照常入库；BOSS 的异常在编排层被隔离，不向 service 抛出。
        ingest.assert_called_once()
        self.assertEqual(report["status"], "completed_with_errors")
        self.assertEqual(report["inserted"], 1)
        self.assertEqual(report["searched"], 1)
        self.assertEqual(report["detailCap"], 25)
        self.assertEqual([source["status"] for source in report["sources"]], ["success", "failed"])
        liepin_source, boss_source = report["sources"]
        self.assertEqual(liepin_source["inserted"], 1)
        self.assertEqual(liepin_source["search"], report["search"])
        self.assertEqual(boss_source["name"], "BOSS直聘")
        self.assertEqual(boss_source["kind"], "boss")
        self.assertIn("RuntimeError", boss_source["error"])
        self.assertIn("ingest boom", boss_source["error"])
        self.assertIn("猎聘采集结果已保留", boss_source["error"])
        self.assertEqual(boss_source["inserted"], 0)
        self.assertEqual(boss_source["search"]["keywords"], ["产品经理"])

    def test_boss_only_uses_boss_plan_and_cap_with_liepin_disabled(self):
        prefs = {**PREFS, "roles": [], "keywordsInclude": []}
        boss_plan = {**BOSS_PLAN, "citySource": "config"}
        boss = boss_result(
            status="success",
            extracted=1,
            inserted=1,
            skipped=0,
            updated=0,
            filtered=0,
            searched=3,
            already_known=2,
            detail_used=4,
            search=boss_plan,
        )
        with patch("collector.src.__main__.load_config", return_value=multi_config(liepin_enabled=False)), patch(
            "collector.src.__main__.fetch_preferences", return_value=prefs
        ), patch("collector.src.__main__.search_keyword") as search, patch(
            "collector.src.__main__.ingest_jobs"
        ) as ingest, patch("collector.src.__main__.run_boss_collection", return_value=boss) as boss_run:
            report = run_collection()
        search.assert_not_called()
        ingest.assert_not_called()
        boss_run.assert_called_once()
        self.assertEqual(boss_run.call_args.args[2], ["产品经理"])
        self.assertTrue(boss_run.call_args.args[3])
        self.assertEqual(report["status"], "completed")
        # 仅 BOSS 启用：顶层 search 用 BOSS 的 4 键城市计划并由编排层补齐关键词/默认词标记；
        # 顶层 detailCap 用 BOSS 配额。
        expected_search = {**boss_plan, "keywords": ["产品经理"], "keywordFallback": True}
        self.assertEqual(report["search"], expected_search)
        self.assertEqual(report["detailCap"], 15)
        self.assertEqual(report["detailUsed"], 4)
        self.assertEqual(report["searched"], 3)
        self.assertEqual(report["alreadyKnown"], 2)
        self.assertEqual(report["inserted"], 1)
        self.assertEqual(report["filtered"], 0)
        self.assertTrue(report["preferencesAvailable"])
        self.assertEqual(
            report["sources"][0],
            {"name": "猎聘", "kind": "liepin", "status": "disabled", "extracted": 0, "error": None},
        )
        self.assertEqual(report["sources"][1]["status"], "success")
        self.assertEqual(report["sources"][1]["kind"], "boss")
        self.assertEqual(report["sources"][1]["inserted"], 1)
        self.assertEqual(report["sources"][1]["search"], expected_search)

    def test_boss_plan_existing_keywords_are_not_overwritten(self):
        """boss 计划已带 keywords/keywordFallback（新契约 6 键）时保留 boss 值，不用偏好推导值覆盖。"""
        boss_plan = {
            **BOSS_PLAN,
            "keywords": ["BOSS 自定义词"],
            "keywordFallback": False,
        }
        boss = boss_result(
            status="success",
            extracted=0,
            inserted=0,
            skipped=0,
            updated=0,
            filtered=0,
            searched=2,
            already_known=0,
            detail_used=0,
            search=boss_plan,
        )
        with patch("collector.src.__main__.load_config", return_value=multi_config(liepin_enabled=False)), patch(
            "collector.src.__main__.fetch_preferences", return_value=PREFS
        ), patch("collector.src.__main__.search_keyword") as search, patch(
            "collector.src.__main__.ingest_jobs"
        ) as ingest, patch("collector.src.__main__.run_boss_collection", return_value=boss):
            report = run_collection()
        search.assert_not_called()
        ingest.assert_not_called()
        self.assertEqual(report["search"], boss_plan)
        self.assertEqual(report["sources"][1]["search"], boss_plan)

    def test_both_disabled_reports_two_disabled_sources_in_fixed_order(self):
        with patch("collector.src.__main__.load_config", return_value=multi_config(False, False)), patch(
            "collector.src.__main__.fetch_preferences"
        ) as preferences, patch("collector.src.__main__.search_keyword") as search, patch(
            "collector.src.__main__.run_boss_collection"
        ) as boss_run, patch("collector.src.__main__.ingest_jobs") as ingest:
            report = run_collection()
        preferences.assert_not_called()
        search.assert_not_called()
        boss_run.assert_not_called()
        ingest.assert_not_called()
        self.assertEqual(report["status"], "all_disabled")
        self.assertEqual(
            report["sources"],
            [
                {"name": "猎聘", "kind": "liepin", "status": "disabled", "extracted": 0, "error": None},
                {"name": "BOSS直聘", "kind": "boss", "status": "disabled", "extracted": 0, "error": None},
            ],
        )
        # 全禁用保持旧实现字段集合（无 search/preferencesAvailable 等）与猎聘 detailCap。
        self.assertEqual(report["detailCap"], 10)
        self.assertEqual(report["inserted"], 0)
        self.assertEqual(report["filterReasons"], {})
        self.assertFalse(report["rateLimited"])
        self.assertNotIn("search", report)
        self.assertNotIn("preferencesAvailable", report)
        self.assertNotIn("searched", report)

    def test_legacy_disabled_config_also_reports_boss_disabled(self):
        with patch("collector.src.__main__.load_config", return_value=config(False)), patch(
            "collector.src.__main__.fetch_preferences"
        ) as preferences, patch("collector.src.__main__.search_keyword") as search, patch(
            "collector.src.__main__.run_boss_collection"
        ) as boss_run:
            report = run_collection()
        self.assertEqual(report["status"], "all_disabled")
        self.assertEqual([source["kind"] for source in report["sources"]], ["liepin", "boss"])
        self.assertEqual([source["status"] for source in report["sources"]], ["disabled", "disabled"])
        preferences.assert_not_called()
        search.assert_not_called()
        boss_run.assert_not_called()


class ReportFormatTest(unittest.TestCase):
    def test_print_report_lists_each_source_with_kind_and_needs_login_hint(self):
        from collector.src.report import print_report

        report = {
            "status": "completed_with_errors",
            "search": {
                "keywords": ["产品经理"],
                "keywordFallback": False,
                "cityNames": ["上海"],
                "citySource": "config",
            },
            "searched": 3,
            "alreadyKnown": 0,
            "preferencesAvailable": True,
            "inserted": 1,
            "skipped": 0,
            "updated": 0,
            "filtered": 0,
            "filterReasons": {},
            "detailUsed": 1,
            "detailCap": 25,
            "rateLimited": False,
            "sources": [
                {"name": "猎聘", "kind": "liepin", "status": "success", "extracted": 1, "inserted": 1, "error": None},
                {
                    "name": "BOSS直聘",
                    "kind": "boss",
                    "status": "needs_login",
                    "extracted": 0,
                    "inserted": 0,
                    "error": "登录状态失效",
                },
            ],
        }
        with self.assertLogs("report", level="INFO") as captured:
            print_report(report)
        text = "\n".join(captured.output)
        self.assertIn("猎聘（liepin）：", text)
        self.assertIn("新增 1", text)
        self.assertIn("BOSS直聘（boss）：需要登录", text)
        self.assertIn("打开 BOSS 登录窗口", text)
        self.assertIn("登录状态失效", text)


if __name__ == "__main__":
    unittest.main()
