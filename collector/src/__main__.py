"""CLI 与手动采集 worker 共用的一次性采集流程。"""

import logging
import sys

import httpx

from .config import load_config
from .ingest import fetch_existing_job_urls, fetch_preferences, ingest_jobs
from .match import match, normalize_prefs, screen
from .ratelimit import DetailBudget, RateLimitedError, RateLimiter
from .report import print_report
from .sources.liepin import fetch_detail, search_keyword
from .sources.official import monitor_company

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


def empty_report() -> dict:
    return {
        "status": "completed",
        "inserted": 0,
        "skipped": 0,
        "updated": 0,
        "filtered": 0,
        "filterReasons": {},
        "detailUsed": 0,
        "detailCap": 0,
        "rateLimited": False,
        "sources": [],
    }


def run_collection() -> dict:
    cfg = load_config()
    report = empty_report()
    report["detailCap"] = cfg["rate_limit"]["detail_cap_per_run"]
    liepin_enabled = cfg["liepin"]["enabled"]
    official_enabled = cfg["official"]["enabled"]
    companies = cfg["official"]["companies"]
    enabled_companies = [company for company in companies if company["enabled"]]

    liepin_source = {"name": "猎聘", "kind": "liepin", "status": "disabled" if not liepin_enabled else "empty", "extracted": 0, "error": None}
    report["sources"].append(liepin_source)
    if not official_enabled:
        report["sources"].append({"name": "企业官网", "kind": "official", "status": "disabled", "extracted": 0, "error": None})
    else:
        for company in companies:
            if not company["enabled"]:
                report["sources"].append({"name": company["name"], "kind": "official", "status": "disabled", "extracted": 0, "error": None})

    if not liepin_enabled and not (official_enabled and enabled_companies):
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
    searched = 0
    rate_limited = False

    if liepin_enabled:
        attempts = 0
        failures = 0
        with httpx.Client(timeout=30) as client:
            for keyword in keywords:
                for city in cfg["liepin"]["cities"]:
                    attempts += 1
                    try:
                        jobs = search_keyword(client, keyword, city, cfg["liepin"]["page_size"], cfg["liepin"]["max_pages_per_keyword"], search_limiter)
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
            for job in list(candidates.values()):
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

        liepin_source["extracted"] = len(accepted)
        if failures or detail_failures or rate_limited:
            liepin_source["status"] = "partial" if len(accepted) or attempts > failures else "failed"
            liepin_source["error"] = f"{failures + detail_failures} 个请求未完成" + ("，触发临时限流" if rate_limited else "")
        elif searched == 0:
            liepin_source["status"] = "empty"
        else:
            liepin_source["status"] = "success"

    official_accepted: list[dict] = []
    if official_enabled:
        with httpx.Client(timeout=30) as client:
            for company in enabled_companies:
                result = monitor_company(client, company, prefs, search_limiter)
                jobs = result.pop("jobs")
                result.update(kind="official", extracted=0, filtered=0)
                for job in jobs:
                    if job["source_url"] in candidates:
                        continue
                    ok, reason = screen(job, prefs)
                    if not ok:
                        filtered[reason] = filtered.get(reason, 0) + 1
                        result["filtered"] += 1
                        continue
                    ok, reason = match(job, prefs, job.get("description") or "")
                    if not ok:
                        filtered[reason] = filtered.get(reason, 0) + 1
                        result["filtered"] += 1
                        continue
                    candidates[job["source_url"]] = job
                    official_accepted.append(job)
                result["extracted"] = result["filtered"] + len([job for job in official_accepted if job["company"] == company["name"]])
                report["sources"].append(result)

    liepin_result = ingest_jobs([to_ingest_payload(job) for job in accepted])
    official_result = ingest_jobs([to_ingest_payload(job) for job in official_accepted])
    liepin_source.update(inserted=liepin_result["inserted"], skipped=liepin_result["skipped"], updated=liepin_result["updated"])
    report.update(
        inserted=liepin_result["inserted"] + official_result["inserted"],
        skipped=liepin_result["skipped"] + official_result["skipped"],
        updated=liepin_result["updated"] + official_result["updated"],
        filtered=sum(filtered.values()),
        filterReasons=filtered,
        detailUsed=budget.used,
        rateLimited=rate_limited,
    )
    if any(source["status"] in {"partial", "failed", "unsupported", "config_error"} for source in report["sources"]):
        report["status"] = "completed_with_errors"
    log.info("采集完成：%s", report)
    return report


def run() -> int:
    report = run_collection()
    print_report(report)
    return 0


if __name__ == "__main__":
    sys.exit(run())
