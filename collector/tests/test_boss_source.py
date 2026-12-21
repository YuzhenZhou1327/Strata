"""BOSS 直聘数据源适配测试（全 mock：不触碰真实浏览器 / 网络 / 9222 / 不 sleep）。"""

import os
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from collector.src.match import (
    match,
    normalize_prefs,
    screen,
    structured_min_years,
)
from collector.src.payload import to_ingest_payload
from collector.src.sources.boss import (
    boss_search_plan,
    map_boss_job,
    parse_salary,
    run_boss_collection,
    setup_boss_login,
)
from collector.src.sources.boss import cdp as real_cdp
from collector.src.sources.boss import source

PROFILE_DIR = r"C:\fake\boss-profile"
JD_MAIN = "岗位职责：负责产品规划与需求分析。"
JD_F = "岗位职责：负责产品线规划。"


# ============================================================
# 测试夹具
# ============================================================
def api_job(**overrides):
    """构造 BOSS joblist API 原始条目（字段名按上游实测）。"""
    raw = {
        "jobName": "高级产品经理",
        "salaryDesc": "15-30K·13薪",
        "cityName": "上海",
        "areaDistrict": "",
        "businessDistrict": "",
        "brandName": "示例科技",
        "bossName": "王女士",
        "bossTitle": "HRBP",
        "jobExperience": "3-5年",
        "jobDegree": "本科",
        "encryptJobId": "enc-default",
        "securityId": "sec-default",
        "lid": "lid-default",
        "jobId": "job-default",
        "jobLabels": ["3-5年", "本科"],
        "skills": ["Axure"],
        "welfareList": [],
        "brandScaleName": "100-499人",
        "brandStageName": "B轮",
        "brandIndustry": "互联网",
        "encryptBrandId": "brand-1",
        "encryptBossId": "boss-1",
    }
    raw.update(overrides)
    return raw


def api_entry(**overrides):
    """模拟 cdp.search_jobs 的返回条目（map_api_job 形状 + job_id）。"""
    mapped = real_cdp.map_api_job(api_job(**overrides))
    mapped["job_id"] = f"job-{overrides.get('encryptJobId', 'enc-default')}"
    return mapped


def url_for(encrypt_id):
    return f"https://www.zhipin.com/job_detail/{encrypt_id}.html"


def make_prefs(**overrides):
    value = {
        "roles": ["产品经理"],
        "locations": ["上海"],
        "salary_min": 10000,
        "experience_min": 3,
        "keywords_include": [],
        "keywords_exclude": [],
    }
    value.update(overrides)
    return value


def boss_cfg(**overrides):
    cfg = {
        "enabled": True,
        "browser": "auto",
        "cities": [],
        "max_pages_per_keyword": 3,
        "detail_cap_per_run": 100,
        "cdp_port": 9222,
    }
    cfg.update(overrides)
    return cfg


def empty_detail_summary(**overrides):
    summary = {
        "details": [],
        "attempted": 0,
        "failed": 0,
        "cdpFailures": 0,
        "loginExpired": False,
        "rateLimited": False,
        "error": None,
        "errors": [],
    }
    summary.update(overrides)
    return summary


def details_for(jobs, jd=JD_MAIN, **overrides):
    jobs = list(jobs or [])
    return empty_detail_summary(
        details=[{"job_link": job["job_link"], "jd": jd} for job in jobs],
        attempted=len(jobs),
        **overrides,
    )


def make_fake_cdp(**overrides):
    profile_mock = Mock(return_value=PROFILE_DIR)
    fake = SimpleNamespace(
        BossLoginError=real_cdp.BossLoginError,
        BossSearchError=real_cdp.BossSearchError,
        BossCDPError=real_cdp.BossCDPError,
        is_cdp_ready=Mock(return_value=True),
        resolve_profile_dir=profile_mock,
        resolve_cdp_port=Mock(
            side_effect=lambda cdp_port=None: 9222 if cdp_port is None else int(cdp_port)
        ),
        boss_profile_exists=Mock(return_value=True),
        ensure_boss_browser=Mock(
            return_value={
                "ok": True,
                "cdpReady": True,
                "launched": False,
                "browser": "edge",
                "message": "复用已运行的 BOSS 专用浏览器（CDP 端口 9222）",
            }
        ),
        maybe_copy_login_state=Mock(return_value={"copied": False, "note": ""}),
        wait_for_login=Mock(return_value=True),
        login_failure_detail=Mock(
            return_value="未检测到可用登录态：未检测到可用登录态：code 0"
        ),
        browser_label=real_cdp.browser_label,
        extract_posted_at=real_cdp.extract_posted_at,
        search_jobs=Mock(return_value=[]),
        fetch_details=Mock(return_value=empty_detail_summary()),
        open_login_page=Mock(return_value=True),
    )
    for key, value in overrides.items():
        setattr(fake, key, value)
    return fake


def install_run_env(monkeypatch, fake, known=None, ingest=None):
    monkeypatch.setattr(source, "cdp", fake)
    ingest_mock = Mock(
        return_value=ingest or {"inserted": 0, "skipped": 0, "updated": 0}
    )
    fetch_mock = Mock(return_value=set(known or ()))
    monkeypatch.setattr(source, "ingest_jobs", ingest_mock)
    monkeypatch.setattr(source, "fetch_existing_job_urls", fetch_mock)
    return ingest_mock, fetch_mock


def install_setup_env(monkeypatch, fake):
    monkeypatch.setattr(source, "cdp", fake)
    return fake


# ============================================================
# 1) 薪资解析
# ============================================================
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("15-30K·13薪", (15000, 30000)),
        ("20-50K", (20000, 50000)),
        ("6-8K", (6000, 8000)),
        ("15-30K·14薪·年终奖", (15000, 30000)),
        ("15K-30K", (15000, 30000)),
        ("1.5-2万", (15000, 20000)),
        ("1.2-1.8万", (12000, 18000)),
        ("20K", (20000, 20000)),
        ("20K·13薪", (20000, 20000)),
        ("3-4.5K", (3000, 4500)),
        ("30-15K", (15000, 30000)),
        ("8000-12000元/月", (8000, 12000)),
        ("8000-12000元/月·13薪", (8000, 12000)),
        ("8000元/月", (8000, 8000)),
        ("150-300元/天", (None, None)),
        ("100-200元/时", (None, None)),
        ("20-30万/年", (None, None)),
        ("20-30万/年·13薪", (None, None)),
        ("年薪20-30万", (None, None)),
        ("年包30-50万", (None, None)),
        ("面议", (None, None)),
        ("13薪", (None, None)),
        ("", (None, None)),
        (None, (None, None)),
    ],
)
def test_parse_salary_cases(text, expected):
    assert parse_salary(text) == expected


def test_parse_salary_never_treats_annual_as_monthly():
    # 「20-30万/年」不得被当成 200000-300000/月。
    assert parse_salary("20-30万/年") == (None, None)
    assert parse_salary("20-30万/年") != (200000, 300000)


def test_parse_salary_bounds_are_ordered():
    for text in ("15-30K·13薪", "30-15K", "8000-12000元/月", "12000-8000元/月"):
        low, high = parse_salary(text)
        assert low is not None and high is not None
        assert low <= high


# ============================================================
# 2) 城市计划
# ============================================================
def test_boss_search_plan_preferences_only():
    plan = boss_search_plan(["上海", "杭州", "远程", "remote"], ["北京", "010"])
    assert plan == {
        "cities": ["上海", "杭州"],
        "cityNames": ["上海", "杭州"],
        "citySource": "preferences",
        "unmappedLocations": [],
    }


def test_boss_search_plan_normalizes_nine_digit_codes():
    shanghai_code = "101020100"
    plan = boss_search_plan([shanghai_code], ["北京"])
    assert plan["cities"] == ["上海"]
    assert plan["cityNames"] == ["上海"]
    assert plan["citySource"] == "preferences"
    assert plan["unmappedLocations"] == []


def test_boss_search_plan_keeps_unknown_nine_digit_code():
    plan = boss_search_plan(["999999999"], [])
    assert plan["cities"] == ["999999999"]
    assert plan["cityNames"] == ["999999999"]
    assert plan["unmappedLocations"] == []
    assert plan["citySource"] == "preferences"


def test_boss_search_plan_unmapped_merges_fallback():
    plan = boss_search_plan(["上海", "火星", "火星"], ["北京", "101020100", "上海"])
    assert plan["cities"] == ["上海", "北京"]
    assert plan["cityNames"] == ["上海", "北京"]
    assert plan["citySource"] == "preferences"
    assert plan["unmappedLocations"] == ["火星"]


def test_boss_search_plan_only_unmapped_no_fallback():
    plan = boss_search_plan(["火星"], [])
    assert plan["cities"] == []
    assert plan["cityNames"] == []
    assert plan["citySource"] == "config"
    assert plan["unmappedLocations"] == ["火星"]


def test_boss_search_plan_fallback_when_no_usable_preferences():
    plan = boss_search_plan(["远程", "remote", ""], ["北京", "101020100"])
    assert plan["cities"] == ["北京", "上海"]
    assert plan["cityNames"] == ["北京", "上海"]
    assert plan["citySource"] == "config"
    assert plan["unmappedLocations"] == []


def test_boss_search_plan_empty_preferences_and_fallback():
    assert boss_search_plan([], []) == {
        "cities": [],
        "cityNames": [],
        "citySource": "config",
        "unmappedLocations": [],
    }


def test_boss_search_plan_fallback_accepts_nine_digit_and_unknown_raw():
    plan = boss_search_plan([], ["101020100", "999999999", "远程"])
    assert plan["cities"] == ["上海", "999999999"]
    assert plan["cityNames"] == ["上海", "999999999"]
    assert plan["citySource"] == "config"


# ============================================================
# 3) 岗位映射 / 经验映射 / screen+match 集成
# ============================================================
def test_map_boss_job_from_mapped_api_job():
    job = api_entry(
        encryptJobId="enc-1",
        securityId="sec-1",
        lid="lid-1",
        areaDistrict="浦东新区",
        businessDistrict="张江",
        cityName="上海",
    )
    mapped = map_boss_job(job)
    assert mapped["title"] == "高级产品经理"
    assert mapped["company"] == "示例科技"
    assert mapped["location"] == "上海·浦东新区·张江"
    assert mapped["salary_min"] == 15000
    assert mapped["salary_max"] == 30000
    assert mapped["currency"] == "CNY"
    assert mapped["source"] == "boss"
    assert mapped["source_url"] == "https://www.zhipin.com/job_detail/enc-1.html"
    assert "?" not in mapped["source_url"]
    assert mapped["job_link"] == "https://www.zhipin.com/job_detail/enc-1.html"
    assert mapped["posted_at"] is None
    assert mapped["description"] == ""
    assert mapped["_require_work_years"] == "3-5年"
    assert mapped["job_experience"] == "3-5年"
    # 供详情抓取/记录兼容的上游字段
    assert mapped["boss_name"] == "示例科技"
    assert mapped["security_id"] == "sec-1"
    assert mapped["lid"] == "lid-1"
    assert mapped["job_id"] == "job-enc-1"
    assert mapped["encrypt_job_id"] == "enc-1"


def test_map_boss_job_from_raw_api_job():
    raw = api_job(
        jobName="平台产品经理",
        cityName="上海",
        areaDistrict="",
        businessDistrict="",
        salaryDesc="8000-12000元/月",
        brandName="原始品牌",
        encryptJobId="enc-raw",
        jobExperience="经验不限",
        jobDegree="本科",
    )
    mapped = map_boss_job(raw)
    assert mapped["title"] == "平台产品经理"
    assert mapped["company"] == "原始品牌"
    assert mapped["location"] == "上海"
    assert mapped["salary_min"] == 8000
    assert mapped["salary_max"] == 12000
    assert mapped["source_url"] == "https://www.zhipin.com/job_detail/enc-raw.html"
    assert mapped["_require_work_years"] == "经验不限"
    assert mapped["posted_at"] is None


def test_map_boss_job_location_cleanup():
    mapped = map_boss_job(
        {"title": "产品经理", "location": "上海··", "encrypt_job_id": "enc-2"}
    )
    assert mapped["location"] == "上海"
    mapped = map_boss_job(
        {"title": "产品经理", "location": " 上海 · 浦东新区 ·  ", "encrypt_job_id": "enc-2"}
    )
    assert mapped["location"] == "上海·浦东新区"


def test_map_boss_job_company_fallbacks():
    assert (
        map_boss_job({"title": "产品经理", "company": "公司A", "encrypt_job_id": "e"})[
            "company"
        ]
        == "公司A"
    )
    assert (
        map_boss_job({"title": "产品经理", "brandName": "公司B", "encrypt_job_id": "e"})[
            "company"
        ]
        == "公司B"
    )
    assert (
        map_boss_job({"title": "产品经理", "boss_name": "公司C", "encrypt_job_id": "e"})[
            "company"
        ]
        == "公司C"
    )


def test_map_boss_job_source_url_stability():
    # 优先 encryptJobId 生成无 query 的规范详情 URL。
    mapped = map_boss_job(
        {
            "title": "产品经理",
            "encrypt_job_id": "enc-9",
            "job_link": "https://www.zhipin.com/job_detail/enc-9.html?lid=l1&securityId=s1",
        }
    )
    assert mapped["source_url"] == "https://www.zhipin.com/job_detail/enc-9.html"
    assert "?" not in mapped["source_url"]
    # 无 encryptJobId：用 job_link 去掉 query/fragment（跨次稳定，便于去重/已入库跳过）。
    mapped = map_boss_job(
        {
            "title": "产品经理",
            "job_link": "https://www.zhipin.com/job_detail/enc-8.html?lid=l1&securityId=s1#x",
        }
    )
    assert mapped["source_url"] == "https://www.zhipin.com/job_detail/enc-8.html"
    # 相对路径补全
    mapped = map_boss_job(
        {"title": "产品经理", "job_link": "/job_detail/enc-7.html?lid=l1"}
    )
    assert mapped["source_url"] == "https://www.zhipin.com/job_detail/enc-7.html"
    assert mapped["encrypt_job_id"] == "enc-7"


def test_map_boss_job_rejects_missing_title_or_unstable_url():
    assert map_boss_job({"jobName": "", "encrypt_job_id": "enc"}) is None
    assert map_boss_job({"title": "产品经理"}) is None
    assert map_boss_job({"title": "产品经理", "job_link": "not a url"}) is None
    assert map_boss_job({"title": "产品经理", "job_link": "https://www.zhipin.com"}) is None
    assert map_boss_job(None) is None


def test_map_boss_job_salary_range_ordered_and_explicit_fields():
    mapped = map_boss_job(
        {
            "title": "产品经理",
            "encrypt_job_id": "e",
            "salary_min": 30000,
            "salary_max": 15000,
        }
    )
    assert (mapped["salary_min"], mapped["salary_max"]) == (15000, 30000)


@pytest.mark.parametrize(
    ("experience", "tags", "expected_raw", "expected_years"),
    [
        ("3-5年", None, "3-5年", 3),
        ("1-3年", None, "1-3年", 1),
        ("5-10年", None, "5-10年", 5),
        ("10年以上", None, "10年以上", 10),
        ("3年以上", None, "3年以上", 3),
        ("经验不限", None, "经验不限", 0),
        ("不限", None, "经验不限", 0),
        ("在校/应届", None, "应届", 0),
        ("在校生", None, "应届", 0),
        ("应届生", None, "应届", 0),
        ("1年以内", None, "0-1年", 0),
        (None, "3-5年 | 本科", "3-5年", 3),
        (None, "经验不限 | 本科", "经验不限", 0),
        (None, "在校/应届 | 本科", "应届", 0),
        (None, "本科", "", None),
        ("", "本科", "", None),
    ],
)
def test_map_boss_job_experience_to_structured_min_years(
    experience, tags, expected_raw, expected_years
):
    raw = {
        "title": "产品经理",
        "encrypt_job_id": "enc-exp",
        "job_experience": experience or "",
        "tags": tags or "",
    }
    mapped = map_boss_job(raw)
    assert mapped["_require_work_years"] == expected_raw
    assert structured_min_years(mapped) == expected_years


def test_experience_job_experience_priority_over_tags():
    mapped = map_boss_job(
        {
            "title": "产品经理",
            "encrypt_job_id": "enc-exp",
            "job_experience": "5-10年",
            "tags": "3-5年 | 本科",
        }
    )
    assert mapped["_require_work_years"] == "5-10年"
    assert structured_min_years(mapped) == 5


def test_experience_from_real_map_api_job_tags():
    # 上游 map_api_job 会把 jobExperience+jobDegree 拼成 tags，并把原始值放 job_experience。
    mapped = map_boss_job(api_entry(encryptJobId="enc-intern", jobExperience="在校/应届"))
    assert mapped["_require_work_years"] == "应届"
    assert structured_min_years(mapped) == 0
    mapped = map_boss_job(api_entry(encryptJobId="enc-senior", jobExperience="5-10年"))
    assert structured_min_years(mapped) == 5
    mapped = map_boss_job(api_entry(encryptJobId="enc-any", jobExperience="经验不限"))
    assert structured_min_years(mapped) == 0


def test_map_boss_job_screen_match_integration():
    prefs = normalize_prefs(
        {
            "roles": ["产品经理"],
            "locations": ["上海"],
            "salaryMin": 10000,
            "experienceMin": 3,
            "keywordsInclude": [],
            "keywordsExclude": ["外包"],
        }
    )
    good = map_boss_job(api_entry(encryptJobId="enc-good"))
    assert screen(good, prefs) == (True, "")
    assert match(good, prefs, "") == (True, "")
    assert to_ingest_payload(good)["minExperienceYears"] == 3

    low_salary = map_boss_job(
        api_entry(encryptJobId="enc-low", salaryDesc="6-8K", jobExperience="经验不限")
    )
    assert screen(low_salary, prefs) == (False, "薪资上限低于偏好下限")

    other_city = map_boss_job(api_entry(encryptJobId="enc-city", cityName="北京"))
    assert screen(other_city, prefs) == (False, "城市不匹配")

    excluded = map_boss_job(
        api_entry(encryptJobId="enc-ex", jobName="外包产品经理", jobExperience="经验不限")
    )
    assert screen(excluded, prefs) == (False, "命中排除关键词")

    senior = map_boss_job(api_entry(encryptJobId="enc-senior", jobExperience="5-10年"))
    assert screen(senior, prefs) == (True, "")
    assert match(senior, prefs, "") == (False, "经验要求至少 5 年，高于你的 3 年")

    # 无 posted_at 不触发 120 天过滤（BOSS 列表接口当前无发布时间字段）。
    assert good["posted_at"] is None
    # 若未来带了发布时间，120 天过滤照常生效。
    old = map_boss_job({**api_entry(encryptJobId="enc-old"), "posted_at": "2020-01-01"})
    assert screen(old, prefs) == (False, "发布超过 120 天")


# ============================================================
# 4) run_boss_collection：全流程 mock
# ============================================================
def test_run_full_flow_success(monkeypatch):
    jobs_a = api_entry(encryptJobId="enc-a", jobName="高级产品经理", jobExperience="3-5年")
    jobs_b = api_entry(encryptJobId="enc-b", salaryDesc="6-8K", jobExperience="经验不限")
    jobs_d = api_entry(encryptJobId="enc-d", cityName="北京", jobExperience="经验不限")
    jobs_e = api_entry(encryptJobId="enc-e", jobName="外包产品经理", jobExperience="经验不限")
    jobs_f = api_entry(encryptJobId="enc-f", jobName="产品经理", jobExperience="5-10年")
    jobs_g = api_entry(
        encryptJobId="enc-g",
        jobName="平台产品经理",
        salaryDesc="20-30K",
        jobExperience="经验不限",
    )
    jobs_h = api_entry(encryptJobId="enc-h", jobExperience="3-5年")
    jobs_dup_a = api_entry(encryptJobId="enc-a", jobExperience="3-5年")
    jobs_invalid = {"title": "", "encrypt_job_id": "enc-x", "posted_at": None}
    raw_jobs = [jobs_a, jobs_b, jobs_d, jobs_e, jobs_f, jobs_g, jobs_h, jobs_dup_a, jobs_invalid]

    feed_details = []

    def fake_fetch_details(jobs, **kwargs):
        feed_details.append(list(jobs))
        return details_for(jobs, jd=JD_MAIN)

    fake = make_fake_cdp(
        search_jobs=Mock(return_value=raw_jobs),
        fetch_details=Mock(side_effect=fake_fetch_details),
    )
    ingest_mock, fetch_mock = install_run_env(
        monkeypatch,
        fake,
        known={url_for("enc-h")},
        ingest={"inserted": 2, "skipped": 0, "updated": 0},
    )
    cfg = boss_cfg(detail_cap_per_run=2)
    prefs = make_prefs(keywords_exclude=["外包"])

    result = run_boss_collection(cfg, prefs, ["产品经理"], False)

    # 搜索调用
    fake.search_jobs.assert_called_once_with(
        "产品经理", "上海", max_pages=3, cdp_port=9222
    )
    # 就绪时也走 ensure 的归属核对；不发起复制/登录等待
    fake.ensure_boss_browser.assert_called_once_with(
        browser="auto", cdp_port=9222, profile_dir=PROFILE_DIR
    )
    fake.maybe_copy_login_state.assert_not_called()
    # 已入库查询与详情预算（只抓前 2 个候选：A、F；G 预算外空 JD；H 已有 JD 被跳过）
    fetch_mock.assert_called_once_with()
    fake.fetch_details.assert_called_once()
    passed_jobs = feed_details[0]
    assert [job["source_url"] for job in passed_jobs] == [
        url_for("enc-a"),
        url_for("enc-f"),
    ]
    detail_call = fake.fetch_details.call_args
    assert detail_call.kwargs["max_details"] == 2
    assert detail_call.kwargs["cdp_port"] == 9222

    # 结果顶层
    assert result["source"]["name"] == "BOSS直聘"
    assert result["source"]["kind"] == "boss"
    assert result["source"]["status"] == "success"
    assert result["source"]["extracted"] == 2
    assert result["source"]["error"] is None
    assert result["searched"] == len(raw_jobs)
    assert result["alreadyKnown"] == 1
    assert result["inserted"] == 2
    assert result["skipped"] == 0
    assert result["updated"] == 0
    assert result["filtered"] == 5
    assert result["filterReasons"] == {
        "薪资上限低于偏好下限": 1,
        "城市不匹配": 1,
        "命中排除关键词": 1,
        "岗位信息不完整": 1,
        "经验要求至少 5 年，高于你的 3 年": 1,
    }
    assert result["detailUsed"] == 2
    assert result["detailCap"] == 2
    assert result["rateLimited"] is False
    fake.open_login_page.assert_not_called()

    # search：完整 6 键计划，与猎聘顶层 search 同形；boss_search_plan 自身仍是 4 键
    search = result["search"]
    assert list(search.keys()) == [
        "keywords",
        "keywordFallback",
        "cities",
        "cityNames",
        "citySource",
        "unmappedLocations",
    ]
    assert search == {
        "keywords": ["产品经理"],
        "keywordFallback": False,
        "cities": ["上海"],
        "cityNames": ["上海"],
        "citySource": "preferences",
        "unmappedLocations": [],
    }
    assert result["source"]["search"] == search

    # ingest：即使有过滤也一次调用；payload 含 minExperienceYears / 稳定 sourceUrl
    ingest_mock.assert_called_once()
    payloads = ingest_mock.call_args.args[0]
    assert [payload["sourceUrl"] for payload in payloads] == [
        url_for("enc-a"),
        url_for("enc-g"),
    ]
    payload_a, payload_g = payloads
    assert payload_a["source"] == "boss"
    assert payload_a["title"] == "高级产品经理"
    assert payload_a["company"] == "示例科技"
    assert payload_a["salaryMin"] == 15000
    assert payload_a["salaryMax"] == 30000
    assert payload_a["description"] == JD_MAIN
    assert payload_a["minExperienceYears"] == 3
    assert payload_a["postedAt"] is None
    assert payload_g["minExperienceYears"] == 0
    assert payload_g["description"] == ""


def test_run_known_nine_digit_location_code_filters_by_resolved_chinese_city(monkeypatch):
    """偏好目标城市填 BOSS 9 位码（如 101020100）时：搜索按码→上海，过滤也须按中文名匹配。"""
    job = api_entry(
        encryptJobId="enc-sh",
        cityName="上海·浦东新区",
        jobExperience="经验不限",
    )
    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[job]),
        fetch_details=Mock(side_effect=lambda items, **kwargs: details_for(items)),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 1, "skipped": 0, "updated": 0}
    )

    result = run_boss_collection(
        boss_cfg(), make_prefs(locations=["101020100"]), ["产品经理"], False
    )

    fake.search_jobs.assert_called_once_with(
        "产品经理", "上海", max_pages=3, cdp_port=9222
    )
    assert result["search"]["cities"] == ["上海"]
    assert result["source"]["status"] == "success"
    assert result["source"]["extracted"] == 1
    assert result["filterReasons"] == {}
    ingest_mock.assert_called_once()
    assert ingest_mock.call_args.args[0][0]["sourceUrl"] == url_for("enc-sh")


def test_run_unknown_nine_digit_location_code_does_not_filter_all_jobs(monkeypatch):
    """未收录 9 位码：搜索按该码限定城市，过滤阶段不拿数字去比中文地点（否则整源静默 0 结果）。"""
    job = api_entry(encryptJobId="enc-unknown", cityName="上海", jobExperience="经验不限")
    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[job]),
        fetch_details=Mock(side_effect=lambda items, **kwargs: details_for(items)),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 1, "skipped": 0, "updated": 0}
    )

    result = run_boss_collection(
        boss_cfg(), make_prefs(locations=["999999999"]), ["产品经理"], False
    )

    fake.search_jobs.assert_called_once_with(
        "产品经理", "999999999", max_pages=3, cdp_port=9222
    )
    assert result["search"]["cities"] == ["999999999"]
    assert result["source"]["extracted"] == 1
    assert result["filterReasons"] == {}
    ingest_mock.assert_called_once()


def test_run_empty_result(monkeypatch):
    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[]),
        fetch_details=Mock(return_value=empty_detail_summary()),
    )
    ingest_mock, fetch_mock = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(cdp_port=9333), make_prefs(), ["产品经理"], False
    )

    fake.is_cdp_ready.assert_called_once_with(9333)
    fake.ensure_boss_browser.assert_called_once_with(
        browser="auto", cdp_port=9333, profile_dir=PROFILE_DIR
    )
    fake.search_jobs.assert_called_once_with(
        "产品经理", "上海", max_pages=3, cdp_port=9333
    )
    fetch_mock.assert_not_called()
    fake.fetch_details.assert_not_called()
    ingest_mock.assert_called_once_with([])

    assert result["source"]["status"] == "empty"
    assert result["source"]["error"] is None
    assert result["source"]["extracted"] == 0
    assert result["searched"] == 0
    assert result["alreadyKnown"] == 0
    assert result["inserted"] == 0
    assert result["skipped"] == 0
    assert result["updated"] == 0
    assert result["filtered"] == 0
    assert result["filterReasons"] == {}
    assert result["detailUsed"] == 0
    assert result["detailCap"] == 100
    assert result["rateLimited"] is False
    assert result["search"] == result["source"]["search"]
    assert result["search"]["keywords"] == ["产品经理"]
    assert result["search"]["cities"] == ["上海"]


def test_run_iterates_keywords_and_cities(monkeypatch):
    fake = make_fake_cdp(search_jobs=Mock(return_value=[]))
    ingest_mock, _ = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(max_pages_per_keyword=2),
        make_prefs(locations=["上海", "杭州"], experience_min=None),
        ["产品经理", "数据分析师"],
        False,
    )
    assert [call.args for call in fake.search_jobs.call_args_list] == [
        ("产品经理", "上海"),
        ("产品经理", "杭州"),
        ("数据分析师", "上海"),
        ("数据分析师", "杭州"),
    ]
    for call in fake.search_jobs.call_args_list:
        assert call.kwargs == {"max_pages": 2, "cdp_port": 9222}
    assert result["source"]["status"] == "empty"
    ingest_mock.assert_called_once_with([])


def test_run_needs_login_when_profile_missing(monkeypatch):
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        boss_profile_exists=Mock(return_value=False),
    )
    ingest_mock, fetch_mock = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(), make_prefs(), ["产品经理"], False
    )

    fake.boss_profile_exists.assert_called_once_with(PROFILE_DIR)
    fake.ensure_boss_browser.assert_not_called()
    fake.search_jobs.assert_not_called()
    fetch_mock.assert_not_called()
    fake.fetch_details.assert_not_called()
    fake.open_login_page.assert_not_called()
    ingest_mock.assert_called_once_with([])

    assert result["source"]["status"] == "needs_login"
    assert result["source"]["extracted"] == 0
    error = result["source"]["error"]
    assert error.startswith("BOSS 直聘需要登录或在浏览器中完成安全验证后重试（")
    assert "打开 BOSS 登录窗口" in error
    assert "zhipin.com" in error
    assert result["search"]["keywords"] == ["产品经理"]
    assert result["searched"] == 0


def test_run_launches_browser_when_profile_exists(monkeypatch):
    jobs_a = api_entry(encryptJobId="enc-a")
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        boss_profile_exists=Mock(return_value=True),
        ensure_boss_browser=Mock(
            return_value={
                "ok": True,
                "cdpReady": True,
                "launched": True,
                "browser": "chrome",
                "message": "已启动 Chrome 专用浏览器（CDP 端口 9222）",
            }
        ),
        search_jobs=Mock(return_value=[jobs_a]),
        fetch_details=Mock(side_effect=lambda jobs, **kwargs: details_for(jobs)),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 1, "skipped": 0, "updated": 0}
    )
    result = run_boss_collection(
        boss_cfg(browser="chrome"), make_prefs(experience_min=None), ["产品经理"], False
    )

    fake.ensure_boss_browser.assert_called_once_with(
        browser="chrome", cdp_port=9222, profile_dir=PROFILE_DIR
    )
    # run 不等待登录（登录态由搜索首响应判定）
    fake.wait_for_login.assert_not_called()
    fake.maybe_copy_login_state.assert_not_called()
    assert result["source"]["status"] == "success"
    assert result["source"]["extracted"] == 1
    assert result["inserted"] == 1
    fake.open_login_page.assert_not_called()
    ingest_mock.assert_called_once()


def test_run_launch_failure_reports_failed(monkeypatch):
    message = "未找到可用的 Chrome 或 Microsoft Edge 浏览器，请先安装 Chrome/Edge 后重试。"
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        boss_profile_exists=Mock(return_value=True),
        ensure_boss_browser=Mock(
            return_value={"ok": False, "browser": None, "message": message}
        ),
    )
    ingest_mock, fetch_mock = install_run_env(monkeypatch, fake)
    result = run_boss_collection(boss_cfg(), make_prefs(), ["产品经理"], False)

    assert result["source"]["status"] == "failed"
    assert result["source"]["error"] == message
    fake.search_jobs.assert_not_called()
    fetch_mock.assert_not_called()
    fake.open_login_page.assert_not_called()
    ingest_mock.assert_called_once_with([])
    assert result["source"]["extracted"] == 0


def test_run_ready_port_ownership_conflict_reports_failed(monkeypatch):
    message = (
        "CDP 端口 9222 正由 Chrome 提供，而非 Microsoft Edge；"
        "为避免干扰你正在使用的浏览器，不会自动关闭它；请关闭占用该端口的浏览器后重试。"
    )
    fake = make_fake_cdp(
        ensure_boss_browser=Mock(
            return_value={"ok": False, "browser": "chrome", "message": message}
        )
    )
    ingest_mock, _ = install_run_env(monkeypatch, fake)
    result = run_boss_collection(boss_cfg(), make_prefs(), ["产品经理"], False)

    assert result["source"]["status"] == "failed"
    assert result["source"]["error"] == message
    fake.search_jobs.assert_not_called()
    fake.open_login_page.assert_not_called()
    ingest_mock.assert_called_once_with([])


def test_run_ensure_exception_is_contained(monkeypatch):
    fake = make_fake_cdp(
        ensure_boss_browser=Mock(side_effect=RuntimeError("进程枚举失败"))
    )
    ingest_mock, _ = install_run_env(monkeypatch, fake)
    result = run_boss_collection(boss_cfg(), make_prefs(), ["产品经理"], False)

    assert result["source"]["status"] == "failed"
    assert "BOSS 直聘专用浏览器准备失败" in result["source"]["error"]
    assert "RuntimeError: 进程枚举失败" in result["source"]["error"]
    fake.search_jobs.assert_not_called()
    ingest_mock.assert_called_once_with([])


def test_run_search_login_wall(monkeypatch):
    detail = "BOSS 接口返回限制状态：code 31，您的访问过于频繁"
    fake = make_fake_cdp(
        search_jobs=Mock(side_effect=real_cdp.BossLoginError(detail))
    )
    ingest_mock, fetch_mock = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(),
        make_prefs(locations=["上海", "杭州"]),
        ["产品经理", "数据分析师"],
        False,
    )

    # 登录门/风控立即停止后续搜索
    fake.search_jobs.assert_called_once_with(
        "产品经理", "上海", max_pages=3, cdp_port=9222
    )
    fetch_mock.assert_not_called()
    fake.fetch_details.assert_not_called()
    fake.open_login_page.assert_called_once_with(9222)
    ingest_mock.assert_called_once_with([])

    assert result["source"]["status"] == "needs_login"
    assert result["source"]["extracted"] == 0
    assert result["source"]["error"] == (
        "BOSS 直聘需要登录或在浏览器中完成安全验证后重试"
        f"（{detail}）"
    )
    assert result["searched"] == 0


def test_run_search_login_wall_after_launch(monkeypatch):
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        boss_profile_exists=Mock(return_value=True),
        search_jobs=Mock(side_effect=real_cdp.BossLoginError("未检测到可用登录态：未检测到可用登录态")),
    )
    install_run_env(monkeypatch, fake)
    result = run_boss_collection(boss_cfg(), make_prefs(), ["产品经理"], False)

    assert result["source"]["status"] == "needs_login"
    # 自动启动后触发登录墙：浏览器保持打开并导航到登录页
    fake.open_login_page.assert_called_once_with(9222)
    assert result["source"]["error"].startswith(
        "BOSS 直聘需要登录或在浏览器中完成安全验证后重试（"
    )


def test_run_partial_search_failure(monkeypatch):
    error_text = "未捕获到 BOSS 搜索页自身的职位响应（可能被重定向到验证/登录页）"
    jobs_a = api_entry(encryptJobId="enc-a")
    fake = make_fake_cdp(
        search_jobs=Mock(
            side_effect=[real_cdp.BossSearchError(error_text), [jobs_a]]
        ),
        fetch_details=Mock(side_effect=lambda jobs, **kwargs: details_for(jobs)),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 1, "skipped": 0, "updated": 0}
    )
    result = run_boss_collection(
        boss_cfg(),
        make_prefs(experience_min=None),
        ["产品经理", "数据分析师"],
        False,
    )

    assert fake.search_jobs.call_count == 2
    assert result["source"]["status"] == "partial"
    assert result["source"]["error"] == f"1 个请求未完成；{error_text}"
    assert result["source"]["extracted"] == 1
    assert result["searched"] == 1
    assert result["inserted"] == 1
    fake.open_login_page.assert_not_called()
    ingest_mock.assert_called_once()


def test_run_all_search_failures_reports_failed(monkeypatch):
    error_text = "BOSS 搜索接口响应异常：code -1，系统繁忙"
    fake = make_fake_cdp(
        search_jobs=Mock(side_effect=real_cdp.BossSearchError(error_text))
    )
    ingest_mock, fetch_mock = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(), make_prefs(experience_min=None), ["产品经理"], False
    )

    assert result["source"]["status"] == "failed"
    assert result["source"]["error"] == f"1 个请求未完成；{error_text}"
    assert result["source"]["extracted"] == 0
    assert result["searched"] == 0
    fetch_mock.assert_not_called()
    fake.fetch_details.assert_not_called()
    ingest_mock.assert_called_once_with([])


def test_run_search_cdp_failure_stops_immediately(monkeypatch):
    error_text = "无法连接 BOSS 专用浏览器 CDP 端口 9222：Connection refused"
    fake = make_fake_cdp(
        search_jobs=Mock(side_effect=real_cdp.BossCDPError(error_text))
    )
    ingest_mock, _ = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(),
        make_prefs(locations=["上海", "杭州"], experience_min=None),
        ["产品经理", "数据分析师"],
        False,
    )

    fake.search_jobs.assert_called_once()
    assert result["source"]["status"] == "failed"
    assert result["source"]["error"] == f"1 个请求未完成；{error_text}"
    fake.open_login_page.assert_not_called()
    ingest_mock.assert_called_once_with([])


def test_run_existing_job_with_jd_is_skipped(monkeypatch):
    jobs_a = api_entry(encryptJobId="enc-a")
    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[jobs_a]),
        fetch_details=Mock(return_value=empty_detail_summary()),
    )
    ingest_mock, fetch_mock = install_run_env(
        monkeypatch, fake, known={url_for("enc-a")}
    )
    result = run_boss_collection(boss_cfg(), make_prefs(), ["产品经理"], False)

    fetch_mock.assert_called_once_with()
    fake.fetch_details.assert_not_called()
    ingest_mock.assert_called_once_with([])
    assert result["source"]["status"] == "success"
    assert result["searched"] == 1
    assert result["alreadyKnown"] == 1
    assert result["source"]["extracted"] == 0
    assert result["filtered"] == 0
    assert result["detailUsed"] == 0


def test_run_detail_cap_truncates_and_keeps_out_of_budget_candidates(monkeypatch):
    jobs_a = api_entry(encryptJobId="enc-a", jobName="高级产品经理")
    jobs_b = api_entry(
        encryptJobId="enc-b", jobName="产品经理", jobExperience="经验不限"
    )
    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[jobs_a, jobs_b]),
        fetch_details=Mock(side_effect=lambda jobs, **kwargs: details_for(jobs)),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 2, "skipped": 0, "updated": 0}
    )
    cfg = boss_cfg(detail_cap_per_run=1)
    result = run_boss_collection(cfg, make_prefs(), ["产品经理"], False)

    passed = fake.fetch_details.call_args.args[0]
    assert [job["source_url"] for job in passed] == [url_for("enc-a")]
    assert fake.fetch_details.call_args.kwargs["max_details"] == 1
    assert result["source"]["status"] == "success"
    assert result["source"]["extracted"] == 2
    assert result["detailUsed"] == 1
    assert result["detailCap"] == 1
    payloads = ingest_mock.call_args.args[0]
    assert [payload["sourceUrl"] for payload in payloads] == [
        url_for("enc-a"),
        url_for("enc-b"),
    ]
    # 预算外候选按空 JD 走 match 并入库（下次运行再补详情）
    assert payloads[0]["description"] == JD_MAIN
    assert payloads[1]["description"] == ""
    assert payloads[1]["minExperienceYears"] == 0


def test_run_detail_login_expired_keeps_fetched_details(monkeypatch):
    jobs_a = api_entry(encryptJobId="enc-a", jobName="高级产品经理")
    jobs_b = api_entry(
        encryptJobId="enc-b", jobName="产品经理", jobExperience="经验不限"
    )
    jobs_c = api_entry(
        encryptJobId="enc-c", jobName="平台产品经理", jobExperience="经验不限"
    )
    detail_error = "抓取详情时登录态已过期：页面被登录墙截断或重定向到登录页"

    def fake_fetch(jobs, **kwargs):
        jobs = list(jobs)
        return empty_detail_summary(
            details=[{"job_link": jobs[0]["job_link"], "jd": JD_MAIN}],
            attempted=2,
            loginExpired=True,
            error=detail_error,
            errors=[detail_error],
        )

    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[jobs_a, jobs_b, jobs_c]),
        fetch_details=Mock(side_effect=fake_fetch),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 3, "skipped": 0, "updated": 0}
    )
    result = run_boss_collection(boss_cfg(), make_prefs(), ["产品经理"], False)

    assert result["source"]["status"] == "needs_login"
    assert result["source"]["error"] == (
        "BOSS 直聘需要登录或在浏览器中完成安全验证后重试"
        f"（{detail_error}）"
    )
    # 已抓到的详情尽量保留并入库；其余候选按空 JD 走 match
    assert result["source"]["extracted"] == 3
    assert result["detailUsed"] == 2
    assert result["rateLimited"] is False
    fake.open_login_page.assert_called_once_with(9222)
    payloads = ingest_mock.call_args.args[0]
    assert [payload["sourceUrl"] for payload in payloads] == [
        url_for("enc-a"),
        url_for("enc-b"),
        url_for("enc-c"),
    ]
    assert payloads[0]["description"] == JD_MAIN
    assert payloads[1]["description"] == ""
    assert payloads[2]["description"] == ""
    assert [payload["minExperienceYears"] for payload in payloads] == [3, 0, 0]


def test_run_detail_rate_limited_returns_partial(monkeypatch):
    jobs = [
        api_entry(
            encryptJobId=f"enc-{name}",
            jobName=f"{name}产品经理",
            jobExperience="经验不限",
            salaryDesc="20-30K",
        )
        for name in ("a", "b", "c")
    ]
    detail_error = "详情页触发限流：被重定向到安全验证/风控页"

    def fake_fetch(jobs_arg, **kwargs):
        jobs_arg = list(jobs_arg)
        return empty_detail_summary(
            details=[{"job_link": jobs_arg[0]["job_link"], "jd": JD_MAIN}],
            attempted=3,
            rateLimited=True,
            error=detail_error,
            errors=[detail_error],
        )

    fake = make_fake_cdp(
        search_jobs=Mock(return_value=jobs),
        fetch_details=Mock(side_effect=fake_fetch),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 3, "skipped": 0, "updated": 0}
    )
    result = run_boss_collection(
        boss_cfg(), make_prefs(experience_min=None), ["产品经理"], False
    )

    assert result["source"]["status"] == "partial"
    assert result["source"]["error"] == detail_error
    assert result["rateLimited"] is True
    assert result["source"]["extracted"] == 3
    assert result["detailUsed"] == 3
    fake.open_login_page.assert_not_called()
    payloads = ingest_mock.call_args.args[0]
    assert payloads[0]["description"] == JD_MAIN
    assert [payload["description"] for payload in payloads[1:]] == ["", ""]


def test_run_detail_cdp_failure_marks_partial_with_empty_jd(monkeypatch):
    jobs_a = api_entry(encryptJobId="enc-a")
    detail_error = "详情抓取 CDP 异常（高级产品经理）：ConnectionError: ws down"

    def fake_fetch(jobs, **kwargs):
        return empty_detail_summary(
            attempted=1, cdpFailures=1, error=detail_error, errors=[detail_error]
        )

    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[jobs_a]),
        fetch_details=Mock(side_effect=fake_fetch),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 1, "skipped": 0, "updated": 0}
    )
    result = run_boss_collection(
        boss_cfg(), make_prefs(experience_min=None), ["产品经理"], False
    )

    assert result["source"]["status"] == "partial"
    assert result["source"]["error"] == f"1 个请求未完成；{detail_error}"
    assert result["source"]["extracted"] == 1
    assert result["detailUsed"] == 1
    assert result["rateLimited"] is False
    payload = ingest_mock.call_args.args[0][0]
    assert payload["description"] == ""
    # 结构化经验来自列表页字段，不依赖 JD
    assert payload["minExperienceYears"] == 3


def test_run_detail_login_exception_returns_needs_login(monkeypatch):
    jobs_a = api_entry(encryptJobId="enc-a")
    fake = make_fake_cdp(
        search_jobs=Mock(return_value=[jobs_a]),
        fetch_details=Mock(side_effect=real_cdp.BossLoginError("详情会话登录态失效")),
    )
    ingest_mock, _ = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(), make_prefs(experience_min=None), ["产品经理"], False
    )

    assert result["source"]["status"] == "needs_login"
    assert result["source"]["error"] == (
        "BOSS 直聘需要登录或在浏览器中完成安全验证后重试（详情会话登录态失效）"
    )
    # 详情整体异常时未拿到 JD：候选仍按空 JD 走 match 入库，下次运行补详情
    assert result["source"]["extracted"] == 1
    assert result["detailUsed"] == 0
    fake.open_login_page.assert_called_once_with(9222)
    ingest_mock.assert_called_once()
    payload = ingest_mock.call_args.args[0][0]
    assert payload["sourceUrl"] == url_for("enc-a")
    assert payload["description"] == ""


def test_run_no_cities_reports_failed_without_browser_work(monkeypatch):
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=True),
    )
    ingest_mock, _ = install_run_env(monkeypatch, fake)
    result = run_boss_collection(
        boss_cfg(), make_prefs(locations=["远程", "火星"]), ["产品经理"], False
    )

    fake.is_cdp_ready.assert_called_once_with(9222)
    fake.search_jobs.assert_not_called()
    fake.open_login_page.assert_not_called()
    ingest_mock.assert_called_once_with([])
    assert result["source"]["status"] == "failed"
    assert "没有可用的搜索城市" in result["source"]["error"]
    assert result["search"]["unmappedLocations"] == ["火星"]
    assert result["search"]["cities"] == []


def test_run_threshold_filter_reasons_accumulate(monkeypatch):
    # 直接验证 screen + match 的过滤原因都计入 filtered/filterReasons。
    jobs = [
        api_entry(encryptJobId="enc-excluded", jobName="外包产品经理", jobExperience="经验不限"),
        api_entry(encryptJobId="enc-city", cityName="北京", jobExperience="经验不限"),
        api_entry(encryptJobId="enc-low", salaryDesc="5-7K", jobExperience="经验不限"),
        api_entry(encryptJobId="enc-exp", jobExperience="5-10年"),
        api_entry(encryptJobId="enc-ok", jobExperience="经验不限"),
    ]
    fake = make_fake_cdp(
        search_jobs=Mock(return_value=jobs),
        fetch_details=Mock(side_effect=lambda items, **kwargs: details_for([])),
    )
    ingest_mock, _ = install_run_env(
        monkeypatch, fake, ingest={"inserted": 1, "skipped": 0, "updated": 0}
    )
    result = run_boss_collection(
        boss_cfg(),
        make_prefs(keywords_exclude=["外包"]),
        ["产品经理"],
        False,
    )

    assert result["source"]["status"] == "success"
    assert result["source"]["extracted"] == 1
    assert result["searched"] == 5
    assert result["filtered"] == 4
    assert result["filterReasons"] == {
        "命中排除关键词": 1,
        "城市不匹配": 1,
        "薪资上限低于偏好下限": 1,
        "经验要求至少 5 年，高于你的 3 年": 1,
    }
    ingest_mock.assert_called_once()
    assert ingest_mock.call_args.args[0][0]["sourceUrl"] == url_for("enc-ok")


def test_run_cdp_port_priority(monkeypatch):
    monkeypatch.delenv("STRATA_BOSS_CDP_PORT", raising=False)
    assert source._resolve_run_cdp_port({"cdp_port": 9333}) == 9333
    assert source._resolve_run_cdp_port({}) == 9222
    monkeypatch.setenv("STRATA_BOSS_CDP_PORT", "9444")
    assert source._resolve_run_cdp_port({"cdp_port": 9333}) == 9444
    monkeypatch.setenv("STRATA_BOSS_CDP_PORT", "not-a-port")
    assert source._resolve_run_cdp_port({"cdp_port": 9333}) == 9333
    monkeypatch.delenv("STRATA_BOSS_CDP_PORT")
    assert source._resolve_run_cdp_port({"cdp_port": 0}) == 9222


# ============================================================
# 5) setup_boss_login（全 mock）
# ============================================================
def test_setup_reuses_ready_cdp(monkeypatch):
    fake = make_fake_cdp()
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    fake.is_cdp_ready.assert_called_once_with(9222)
    fake.ensure_boss_browser.assert_called_once_with(
        browser="auto", cdp_port=9222, profile_dir=PROFILE_DIR
    )
    fake.maybe_copy_login_state.assert_not_called()
    fake.wait_for_login.assert_called_once()
    wait_args, wait_kwargs = fake.wait_for_login.call_args
    assert wait_args == (9222,)
    # 默认整体墙钟 270s：ready 后把剩余时间（预留 1s）传给 wait_for_login
    assert 260 <= wait_kwargs["timeout"] <= 269.5

    assert result["ok"] is True
    assert result["browser"] == "edge"
    assert result["profileDir"] == PROFILE_DIR
    assert result["copiedLoginState"] is False
    assert "BOSS 直聘登录态已就绪" in result["message"]
    assert "Microsoft Edge" in result["message"]


def test_setup_ready_port_ownership_conflict(monkeypatch):
    message = (
        "CDP 端口 9222 已被其他浏览器 profile 占用（期望专用 profile："
        f"{PROFILE_DIR}）。为避免干扰你正在使用的浏览器，不会自动关闭它；"
        "请关闭占用该端口的浏览器后重试，或改用其他 cdp_port。"
    )
    fake = make_fake_cdp(
        ensure_boss_browser=Mock(
            return_value={"ok": False, "browser": "chrome", "message": message}
        )
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login(browser="edge")

    fake.wait_for_login.assert_not_called()
    assert result["ok"] is False
    assert result["message"] == message
    assert result["browser"] == "chrome"
    assert result["profileDir"] == PROFILE_DIR
    assert result["copiedLoginState"] is False


def test_setup_launch_and_copy_success(monkeypatch):
    note = (
        "已尝试复用主 Microsoft Edge 的 BOSS 登录态（仅复制 zhipin 相关域名 Cookies "
        "+ Local State 到专用 profile）；若未生效，请在专用浏览器窗口中登录 zhipin.com。"
    )
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        maybe_copy_login_state=Mock(return_value={"copied": True, "note": note}),
        ensure_boss_browser=Mock(
            return_value={
                "ok": True,
                "cdpReady": True,
                "launched": True,
                "browser": "edge",
                "message": "已启动 Microsoft Edge 专用浏览器（CDP 端口 9222）",
            }
        ),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login(copy_login_state=True)

    fake.maybe_copy_login_state.assert_called_once_with(
        "auto", PROFILE_DIR, copy_login_state=True
    )
    fake.ensure_boss_browser.assert_called_once()
    ensure_kwargs = fake.ensure_boss_browser.call_args.kwargs
    assert ensure_kwargs["browser"] == "auto"
    assert ensure_kwargs["cdp_port"] == 9222
    assert ensure_kwargs["profile_dir"] == PROFILE_DIR
    assert 1 <= ensure_kwargs["wait_timeout"] <= 30
    assert fake.wait_for_login.call_count == 1

    assert result["ok"] is True
    assert result["browser"] == "edge"
    assert result["copiedLoginState"] is True
    assert result["profileDir"] == PROFILE_DIR
    assert "BOSS 直聘登录态已就绪" in result["message"]
    assert note in result["message"]


def test_setup_launch_without_copy_when_main_browser_running(monkeypatch):
    note = (
        "检测到主 Microsoft Edge 正在运行，未复制登录态（避免占用/锁定中的 Cookies）；"
        "请在专用浏览器窗口中手动登录 zhipin.com。"
    )
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        maybe_copy_login_state=Mock(return_value={"copied": False, "note": note}),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    assert result["ok"] is True
    assert result["copiedLoginState"] is False
    assert "正在运行" in result["message"]
    assert "手动登录" in result["message"]


def test_setup_existing_login_does_not_append_manual_login_note(monkeypatch):
    """主 Edge 在运行 + 专用 profile 已有登录态：成功消息只说已就绪，不出现“手动登录/已有登录态”。"""
    note = "专用 profile 已有 BOSS 登录态，未覆盖；可直接复用。"
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        maybe_copy_login_state=Mock(
            return_value={"copied": False, "note": note, "existing": True}
        ),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    assert result["ok"] is True
    assert result["copiedLoginState"] is False
    assert "BOSS 直聘登录态已就绪" in result["message"]
    assert "手动登录" not in result["message"]
    assert "已有 BOSS 登录态" not in result["message"]


def test_setup_invalid_browser_option(monkeypatch):
    fake = make_fake_cdp()
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login(browser="safari")

    fake.is_cdp_ready.assert_not_called()
    fake.ensure_boss_browser.assert_not_called()
    fake.wait_for_login.assert_not_called()
    assert result["ok"] is False
    assert "不支持的浏览器选项" in result["message"]
    assert result["browser"] is None
    assert result["profileDir"] == PROFILE_DIR
    assert result["copiedLoginState"] is False


def test_setup_explicit_edge_and_cdp_port(monkeypatch):
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        ensure_boss_browser=Mock(
            return_value={
                "ok": True,
                "cdpReady": True,
                "launched": True,
                "browser": "edge",
                "message": "已启动",
            }
        ),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login(browser="edge", cdp_port=9555, copy_login_state=False)

    fake.resolve_cdp_port.assert_called_once_with(9555)
    fake.is_cdp_ready.assert_called_once_with(9555)
    assert fake.maybe_copy_login_state.call_args.kwargs["copy_login_state"] is False
    assert fake.ensure_boss_browser.call_args.kwargs["cdp_port"] == 9555
    assert fake.ensure_boss_browser.call_args.kwargs["browser"] == "edge"
    assert fake.wait_for_login.call_args.args == (9555,)
    assert result["ok"] is True
    assert result["browser"] == "edge"


def test_setup_launch_failure_returns_ok_false(monkeypatch):
    message = "未找到可用的 Chrome 或 Microsoft Edge 浏览器，请先安装 Chrome/Edge 后重试。"
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        ensure_boss_browser=Mock(
            return_value={"ok": False, "browser": None, "message": message}
        ),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    fake.wait_for_login.assert_not_called()
    assert result == {
        "ok": False,
        "message": message,
        "browser": None,
        "profileDir": PROFILE_DIR,
        "copiedLoginState": False,
    }


def test_setup_wait_timeout_returns_ok_false(monkeypatch):
    detail = "BOSS 接口返回限制状态：code 37，访问频繁"
    fake = make_fake_cdp(
        wait_for_login=Mock(return_value=False),
        login_failure_detail=Mock(return_value=detail),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    fake.login_failure_detail.assert_called_once_with(9222)
    assert result["ok"] is False
    assert result["browser"] == "edge"
    assert result["profileDir"] == PROFILE_DIR
    assert result["copiedLoginState"] is False
    assert "等待 BOSS 直聘登录未完成" in result["message"]
    assert detail in result["message"]
    assert "登录 zhipin.com" in result["message"]
    assert "Microsoft Edge" in result["message"]


def test_setup_wait_exception_is_contained(monkeypatch):
    fake = make_fake_cdp(
        wait_for_login=Mock(side_effect=RuntimeError("CDP 连接中断")),
        login_failure_detail=Mock(return_value="未检测到可用登录态"),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    assert result["ok"] is False
    assert "等待 BOSS 直聘登录失败" in result["message"]
    assert "CDP 连接中断" in result["message"]
    assert result["browser"] == "edge"
    assert result["profileDir"] == PROFILE_DIR


def test_setup_overall_timeout_before_launch(monkeypatch):
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        maybe_copy_login_state=Mock(return_value={"copied": False, "note": ""}),
    )
    install_setup_env(monkeypatch, fake)
    # 进入函数 started=0；复制后检查剩余时间时已是 100s，30s 墙钟已耗尽。
    monkeypatch.setattr(source.time, "monotonic", Mock(side_effect=[0.0, 100.0]))

    result = setup_boss_login(timeout=30)

    fake.ensure_boss_browser.assert_not_called()
    fake.wait_for_login.assert_not_called()
    assert result["ok"] is False
    assert "等待 BOSS 直聘登录超时（30 秒）" in result["message"]
    assert "无剩余等待时间" in result["message"]
    assert result["browser"] is None
    assert result["profileDir"] == PROFILE_DIR
    assert result["copiedLoginState"] is False


def test_setup_overall_timeout_after_ensure_ready(monkeypatch):
    fake = make_fake_cdp(is_cdp_ready=Mock(return_value=True))
    install_setup_env(monkeypatch, fake)
    # started=0；ensure 返回时已 40s，超过 timeout=30s。
    monkeypatch.setattr(source.time, "monotonic", Mock(side_effect=[0.0, 40.0]))

    result = setup_boss_login(timeout=30)

    fake.wait_for_login.assert_not_called()
    assert result["ok"] is False
    assert "等待 BOSS 直聘登录超时（30 秒）" in result["message"]
    assert "浏览器已启动/就绪" in result["message"]
    assert result["browser"] == "edge"


def test_setup_passes_remaining_time_to_wait_for_login(monkeypatch):
    fake = make_fake_cdp()
    install_setup_env(monkeypatch, fake)
    # started=100；ensure 返回时 110；timeout=30 → 剩余 20 → wait_for_login 约 19s。
    monkeypatch.setattr(source.time, "monotonic", Mock(side_effect=[100.0, 110.0]))

    result = setup_boss_login(timeout=30)

    timeout_arg = fake.wait_for_login.call_args.kwargs["timeout"]
    assert timeout_arg == pytest.approx(19.0)
    assert result["ok"] is True


def test_setup_profile_dir_from_env(monkeypatch, tmp_path):
    env_profile = tmp_path / "env-boss-profile"
    monkeypatch.setenv("STRATA_BOSS_PROFILE_DIR", str(env_profile))
    fake = make_fake_cdp(
        is_cdp_ready=Mock(return_value=False),
        resolve_profile_dir=real_cdp.resolve_profile_dir,
        resolve_cdp_port=real_cdp.resolve_cdp_port,
        maybe_copy_login_state=Mock(return_value={"copied": False, "note": ""}),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    assert result["ok"] is True
    assert result["profileDir"] == os.path.abspath(str(env_profile))
    fake.ensure_boss_browser.assert_called_once_with(
        browser="auto",
        cdp_port=9222,
        profile_dir=os.path.abspath(str(env_profile)),
        wait_timeout=30,
    )
    # 读取环境变量/准备登录不创建 profile 目录（由真正的 ensure 创建）
    assert not env_profile.exists()


def test_setup_never_raises_on_unexpected_error(monkeypatch):
    fake = make_fake_cdp(
        is_cdp_ready=Mock(side_effect=RuntimeError("探测异常")),
    )
    install_setup_env(monkeypatch, fake)

    result = setup_boss_login()

    assert result["ok"] is False
    assert "准备 BOSS 直聘登录窗口失败" in result["message"]
    assert "探测异常" in result["message"]
    assert result["profileDir"] == PROFILE_DIR
