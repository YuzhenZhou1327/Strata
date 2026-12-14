"""CLI 与手动采集 worker 共用的猎聘采集流程。"""

import logging
import sys

import httpx

from .config import load_config, validate_config
from .ingest import fetch_existing_job_urls, fetch_preferences, ingest_jobs
from .match import match, normalize_prefs, screen
from .ratelimit import DetailBudget, RateLimitedError, RateLimiter
from .report import print_report
from .sources.liepin import fetch_detail, search_keyword

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
log = logging.getLogger("main")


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

    prefs = normalize_prefs(fetch_preferences())
    keywords = prefs["roles"] or ["产品经理"]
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
            for city in liepin_cfg["cities"]:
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
    for url in list(candidates):
        if url in known_urls:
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
    )
    log.info("采集完成：%s", report)
    return report


def run() -> int:
    print_report(run_collection())
    return 0


if __name__ == "__main__":
    sys.exit(run())
