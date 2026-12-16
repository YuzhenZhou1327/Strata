"""CLI 与手动采集 worker 共用的猎聘采集流程。"""

import logging
import sys

import httpx

from .cities import city_name, select_search_cities
from .config import load_config, validate_config
from .ingest import fetch_existing_job_urls, fetch_preferences, ingest_jobs
from .match import match, normalize_prefs, screen, structured_min_years
from .ratelimit import DetailBudget, RateLimitedError, RateLimiter
from .report import print_report
from .sources.liepin import fetch_detail, search_keyword

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
log = logging.getLogger("main")

# 偏好里既没填「目标职能」也没填「包含关键词」时才用的内置默认搜索词。
# 它必须写进采集报告并让界面提示，否则用户会以为系统在按自己的配置搜。
DEFAULT_KEYWORD = "产品经理"


def build_search_keywords(prefs: dict) -> tuple[list[str], bool]:
    """搜索词 = 目标职能 + 包含关键词（去重保序）；两者皆空才退回内置默认词。

    历史实现只看 roles 且 roles 为空时静默用「产品经理」搜索——用户在「包含关键词」
    里填了「海外财务」，实际搜的却是产品经理，随后 40 条候选被「职能方向不匹配」全部丢掉，
    界面只显示「没有新增岗位」。包含关键词既是标题匹配条件，也必须参与搜索。
    """
    keywords: list[str] = []
    seen: set[str] = set()
    for raw in [*prefs["roles"], *prefs["keywords_include"]]:
        word = str(raw or "").strip()
        if not word or word.lower() in seen:
            continue
        seen.add(word.lower())
        keywords.append(word)
    if keywords:
        return keywords, False
    return [DEFAULT_KEYWORD], True


def to_ingest_payload(job: dict) -> dict:
    return {
        "title": job["title"],
        "company": job["company"],
        "location": job["location"] or None,
        "salaryMin": job["salary_min"],
        "salaryMax": job["salary_max"],
        "currency": job["currency"],
        "source": job["source"],
        "sourceUrl": job["source_url"],
        "description": job["description"],
        "postedAt": job["posted_at"],
        # API 用同一份结构化最低经验做列表过滤/重算经验分；NULL 时 API 回退解析 JD。
        "minExperienceYears": structured_min_years(job),
    }


def run_collection(config: dict | None = None) -> dict:
    """执行一轮采集。config 缺省时读配置文件；桌面版由 api 在 POST /runs 注入运行时配置。"""
    cfg = validate_config(config) if config is not None else load_config()
    liepin_cfg = cfg["liepin"]
    source = {"name": "猎聘", "kind": "liepin", "status": "disabled" if not liepin_cfg["enabled"] else "empty", "extracted": 0, "error": None}
    report = {
        "status": "completed", "inserted": 0, "skipped": 0, "updated": 0, "filtered": 0,
        "filterReasons": {}, "detailUsed": 0, "detailCap": cfg["rate_limit"]["detail_cap_per_run"],
        "rateLimited": False, "sources": [source],
    }
    if not liepin_cfg["enabled"]:
        report["status"] = "all_disabled"
        return report

    prefs_raw = fetch_preferences()
    preferences_available = prefs_raw is not None
    prefs = normalize_prefs(prefs_raw or {})
    keywords, keyword_fallback = build_search_keywords(prefs)
    # 搜索城市以偏好里的「目标城市」为准；偏好里没有可搜索的城市时才用采集配置兜底。
    search_cities, unmapped_locations, city_source = select_search_cities(
        prefs["locations"], liepin_cfg["cities"]
    )
    log.info(
        "本轮搜索：关键词=%s（%s），城市=%s（%s）%s",
        keywords,
        "含内置默认词" if keyword_fallback else "来自偏好",
        search_cities,
        "来自偏好目标城市" if city_source == "preferences" else "来自采集配置兜底",
        f"；偏好城市未收录：{unmapped_locations}" if unmapped_locations else "",
    )
    search_limiter = RateLimiter(cfg["rate_limit"]["search_interval_sec"])
    detail_limiter = RateLimiter(cfg["rate_limit"]["detail_interval_sec"])
    budget = DetailBudget(cfg["rate_limit"]["detail_cap_per_run"])
    candidates: dict[str, dict] = {}
    filtered: dict[str, int] = {}
    accepted: list[dict] = []
    attempts = 0
    failures = 0
    searched = 0
    rate_limited = False

    with httpx.Client(timeout=30) as client:
        for keyword in keywords:
            for city in search_cities:
                attempts += 1
                try:
                    jobs = search_keyword(client, keyword, city, liepin_cfg["page_size"], liepin_cfg["max_pages_per_keyword"], search_limiter)
                except httpx.HTTPError as error:
                    failures += 1
                    log.error("搜索失败「%s」%s：%s", keyword, city, error)
                    continue
                for job in jobs:
                    searched += 1
                    if job["source_url"] in candidates:
                        continue
                    ok, reason = screen(job, prefs)
                    if not ok:
                        filtered[reason] = filtered.get(reason, 0) + 1
                        continue
                    candidates[job["source_url"]] = job

    known_urls = fetch_existing_job_urls() if candidates else set()
    already_known = 0
    for url in list(candidates):
        if url in known_urls:
            # 已采集过（且已有 JD）的岗位不再抓详情；以前这类岗位被静默删掉，
            # 报告里 inserted/skipped 都是 0，和「根本没搜到」长得一模一样。
            already_known += 1
            del candidates[url]

    detail_failures = 0
    with httpx.Client(timeout=30) as client:
        for job in candidates.values():
            try:
                detail = fetch_detail(client, job["source_url"], detail_limiter, budget)
                jd_text = detail or ""
            except RateLimitedError:
                rate_limited = True
                break
            except httpx.HTTPError as error:
                detail_failures += 1
                log.warning("详情抓取失败 %s：%s", job["source_url"], error)
                continue
            job["_jd_text"] = jd_text
            job["description"] = jd_text
            ok, reason = match(job, prefs, jd_text)
            if not ok:
                filtered[reason] = filtered.get(reason, 0) + 1
                continue
            accepted.append(job)

    source["extracted"] = len(accepted)
    if failures or detail_failures or rate_limited:
        source["status"] = "partial" if accepted or attempts > failures else "failed"
        source["error"] = f"{failures + detail_failures} 个请求未完成" + ("，触发临时限流" if rate_limited else "")
    elif searched:
        source["status"] = "success"

    ingest_result = ingest_jobs([to_ingest_payload(job) for job in accepted])
    source.update(inserted=ingest_result["inserted"], skipped=ingest_result["skipped"], updated=ingest_result["updated"])
    report.update(
        status="completed_with_errors" if source["status"] in {"partial", "failed"} else "completed",
        inserted=ingest_result["inserted"], skipped=ingest_result["skipped"], updated=ingest_result["updated"],
        filtered=sum(filtered.values()), filterReasons=filtered, detailUsed=budget.used, rateLimited=rate_limited,
        searched=searched, alreadyKnown=already_known, preferencesAvailable=preferences_available,
        search={
            "keywords": keywords,
            "keywordFallback": keyword_fallback,
            "cities": search_cities,
            "cityNames": [city_name(code) for code in search_cities],
            "citySource": city_source,
            "unmappedLocations": unmapped_locations,
        },
    )
    log.info("采集完成：%s", report)
    return report


def run() -> int:
    print_report(run_collection())
    return 0


if __name__ == "__main__":
    sys.exit(run())
