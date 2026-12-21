"""CLI 与手动采集 worker 共用的多来源采集流程（猎聘 + BOSS 直聘）。"""

import logging
import sys

import httpx

from .cities import city_name, select_search_cities
from .config import load_config, validate_config
from .ingest import fetch_existing_job_urls, fetch_preferences, ingest_jobs
from .match import match, normalize_prefs, screen
from .payload import DEFAULT_KEYWORD, build_search_keywords, to_ingest_payload
from .ratelimit import DetailBudget, RateLimitedError, RateLimiter
from .report import print_report
# BOSS 直聘作为第二来源；模块顶层导入便于单测 monkeypatch `collector.src.__main__.run_boss_collection`。
from .sources.boss import boss_search_plan, run_boss_collection
from .sources.liepin import fetch_detail, search_keyword

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
log = logging.getLogger("main")

# 搜索词/入库载荷构造已抽到 payload.py 供猎聘与 BOSS 两个来源共用；
# 这里 re-export，保持 `collector.src.__main__.DEFAULT_KEYWORD` 等旧引用路径可用。
__all__ = [
    "DEFAULT_KEYWORD",
    "build_search_keywords",
    "to_ingest_payload",
    "run_collection",
    "run",
]


def _disabled_source(name: str, kind: str) -> dict:
    """未启用来源的占位条目（固定出现在 sources 中，顺序为 [猎聘, BOSS直聘]）。"""
    return {"name": name, "kind": kind, "status": "disabled", "extracted": 0, "error": None}


def _count(value: object) -> int:
    """规整来源返回的计数字段：缺省或非整数值按 0，避免单个来源的脏数据拖垮整轮合并。"""
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return value


def _merge_filter_reasons(target: dict[str, int], extra: object) -> None:
    """合并各来源的过滤原因计数：同一个原因 key 相加。"""
    if not isinstance(extra, dict):
        return
    for reason, count in extra.items():
        key = str(reason)
        target[key] = target.get(key, 0) + _count(count)


def _boss_source_entry(boss_result: dict, keywords: list[str], keyword_fallback: bool) -> dict:
    """把 BOSS 模块返回的 source 规整成报告来源条目：补上入库计数与关键词项，与猎聘 source 形状对齐。"""
    source = {"name": "BOSS直聘", "kind": "boss", "status": "empty", "extracted": 0, "error": None}
    raw = boss_result.get("source")
    if isinstance(raw, dict):
        source.update(raw)
    # boss 模块的 source 契约只有 name/kind/status/extracted/error/search；
    # 逐源展示入库计数由编排层补齐（猎聘 source 一直带这三项）。
    source["inserted"] = _count(boss_result.get("inserted"))
    source["skipped"] = _count(boss_result.get("skipped"))
    source["updated"] = _count(boss_result.get("updated"))
    raw_plan = source.get("search")
    if not isinstance(raw_plan, dict):
        raw_plan = boss_result.get("search") if isinstance(boss_result.get("search"), dict) else {}
    plan = dict(raw_plan)
    # boss 的 plan 若已带 keywords/keywordFallback 则保留其值；旧 4 键 plan 用编排层本轮值补齐，
    # 让 report.sources[].search 与 report.search 同为正面前端使用的 CollectionSearch 形状。
    plan.setdefault("keywords", keywords)
    plan.setdefault("keywordFallback", keyword_fallback)
    source["search"] = plan
    return source


def _failed_boss_result(
    boss_cfg: dict, prefs: dict, keywords: list[str], keyword_fallback: bool, error: Exception
) -> dict:
    """BOSS 阶段意外异常时的失败来源结果。

    BOSS 是第二轮来源：它抛异常（典型：本地 API 查询已采集/入库时网络失败）不能把整轮
    标成 failed 并丢掉猎聘已入库的结果/计数；这里映射为 BOSS 来源 failed，顶层按
    completed_with_errors 处理（service 仍会触发评分）。
    """
    try:
        plan = boss_search_plan(
            prefs.get("locations") or [], boss_cfg.get("cities") or []
        )
    except Exception:  # noqa: BLE001 - 构造失败报告时不能再抛
        plan = {"cities": [], "cityNames": [], "citySource": "config", "unmappedLocations": []}
    plan = {**plan, "keywords": keywords, "keywordFallback": keyword_fallback}
    source = {
        "name": "BOSS直聘",
        "kind": "boss",
        "status": "failed",
        "extracted": 0,
        "error": (
            f"BOSS 直聘采集阶段异常（{type(error).__name__}: {error}）；"
            "猎聘采集结果已保留，可稍后重试 BOSS 直聘。"
        ),
        "search": plan,
    }
    return {
        "source": source,
        "search": plan,
        "searched": 0,
        "alreadyKnown": 0,
        "inserted": 0,
        "skipped": 0,
        "updated": 0,
        "filtered": 0,
        "filterReasons": {},
        "detailUsed": 0,
        "detailCap": _count(boss_cfg.get("detail_cap_per_run")),
        "rateLimited": False,
    }


def _run_liepin(
    liepin_cfg: dict,
    rate_limit_cfg: dict,
    prefs: dict,
    keywords: list[str],
    keyword_fallback: bool,
) -> dict:
    """猎聘单源采集：搜索 → 已采集过滤 → 详情/匹配 → 入库。

    保持旧单源实现的全部计数、状态与错误语义；所有可 patch 的依赖（search_keyword、
    fetch_detail、fetch_existing_job_urls、ingest_jobs 等）仍是本模块的全局名字。
    """
    source = {"name": "猎聘", "kind": "liepin", "status": "empty", "extracted": 0, "error": None}
    # 搜索城市以偏好里的「目标城市」为准；偏好里没有可搜索的城市时才用采集配置兜底。
    search_cities, unmapped_locations, city_source = select_search_cities(
        prefs["locations"], liepin_cfg["cities"]
    )
    plan = {
        "keywords": keywords,
        "keywordFallback": keyword_fallback,
        "cities": search_cities,
        "cityNames": [city_name(code) for code in search_cities],
        "citySource": city_source,
        "unmappedLocations": unmapped_locations,
    }
    log.info(
        "猎聘本轮搜索：关键词=%s（%s），城市=%s（%s）%s",
        keywords,
        "含内置默认词" if keyword_fallback else "来自偏好",
        search_cities,
        "来自偏好目标城市" if city_source == "preferences" else "来自采集配置兜底",
        f"；偏好城市未收录：{unmapped_locations}" if unmapped_locations else "",
    )
    search_limiter = RateLimiter(rate_limit_cfg["search_interval_sec"])
    detail_limiter = RateLimiter(rate_limit_cfg["detail_interval_sec"])
    budget = DetailBudget(rate_limit_cfg["detail_cap_per_run"])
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
                    log.error("猎聘搜索失败「%s」%s：%s", keyword, city, error)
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
                log.warning("猎聘详情抓取失败 %s：%s", job["source_url"], error)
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
    source["search"] = plan
    return {
        "source": source,
        "search": plan,
        "searched": searched,
        "alreadyKnown": already_known,
        "inserted": ingest_result["inserted"],
        "skipped": ingest_result["skipped"],
        "updated": ingest_result["updated"],
        "filtered": sum(filtered.values()),
        "filterReasons": filtered,
        "detailUsed": budget.used,
        "rateLimited": rate_limited,
    }


def run_collection(config: dict | None = None) -> dict:
    """执行一轮采集。config 缺省时读配置文件；桌面版由 api 在 POST /runs 注入运行时配置。"""
    cfg = validate_config(config) if config is not None else load_config()
    liepin_cfg = cfg["liepin"]
    # 兼容直接 patch load_config 返回未校验旧配置的旧测试/调用方：缺 boss 段即视为关闭；
    # 只给了部分字段时补默认值，避免下游读 detail_cap_per_run 等键时 KeyError。
    boss_cfg = {
        "enabled": False,
        "browser": "auto",
        "cities": ["上海"],
        "max_pages_per_keyword": 3,
        "detail_cap_per_run": 15,
        "cdp_port": 9222,
    }
    if isinstance(cfg.get("boss"), dict):
        boss_cfg.update(cfg["boss"])
    liepin_enabled = bool(liepin_cfg["enabled"])
    boss_enabled = bool(boss_cfg["enabled"])

    if not liepin_enabled and not boss_enabled:
        # 两个来源都关闭：不读偏好、不发任何请求；保留旧单源版 all_disabled 的全部顶层字段。
        return {
            "status": "all_disabled",
            "inserted": 0,
            "skipped": 0,
            "updated": 0,
            "filtered": 0,
            "filterReasons": {},
            "detailUsed": 0,
            # 旧版全禁用时返回猎聘配额；保持旧字段语义，不因 BOSS 关闭而变成 0。
            "detailCap": cfg["rate_limit"]["detail_cap_per_run"],
            "rateLimited": False,
            "sources": [_disabled_source("猎聘", "liepin"), _disabled_source("BOSS直聘", "boss")],
        }

    # 两源共用同一次偏好读取与搜索词计算。
    prefs_raw = fetch_preferences()
    preferences_available = prefs_raw is not None
    prefs = normalize_prefs(prefs_raw or {})
    keywords, keyword_fallback = build_search_keywords(prefs)

    liepin_result: dict | None = None
    boss_result: dict | None = None
    if liepin_enabled:
        liepin_result = _run_liepin(liepin_cfg, cfg["rate_limit"], prefs, keywords, keyword_fallback)
        log.info(
            "猎聘采集结果：状态=%s，命中=%s，新增=%s",
            liepin_result["source"]["status"],
            liepin_result["source"]["extracted"],
            liepin_result["inserted"],
        )
    if boss_enabled:
        try:
            boss_result = run_boss_collection(boss_cfg, prefs, keywords, keyword_fallback)
        except Exception as error:  # noqa: BLE001 - 第二来源异常不能丢掉猎聘已入库结果
            log.exception("BOSS 直聘采集阶段异常；保留猎聘结果")
            boss_result = _failed_boss_result(
                boss_cfg, prefs, keywords, keyword_fallback, error
            )
        boss_preview = boss_result.get("source") or {}
        log.info("BOSS直聘搜索计划：%s", boss_result.get("search") or boss_preview.get("search"))
        log.info(
            "BOSS直聘采集结果：状态=%s，命中=%s，新增=%s%s",
            boss_preview.get("status"),
            boss_preview.get("extracted", 0),
            _count(boss_result.get("inserted")),
            f"，错误：{boss_preview['error']}" if boss_preview.get("error") else "",
        )

    liepin_source = liepin_result["source"] if liepin_result is not None else _disabled_source("猎聘", "liepin")
    boss_source = (
        _boss_source_entry(boss_result, keywords, keyword_fallback)
        if boss_result is not None
        else _disabled_source("BOSS直聘", "boss")
    )
    sources = [liepin_source, boss_source]

    searched = 0
    already_known = 0
    inserted = 0
    skipped = 0
    updated = 0
    filtered = 0
    filter_reasons: dict[str, int] = {}
    detail_used = 0
    rate_limited = False
    top_search: dict | None = None

    if liepin_result is not None:
        searched += liepin_result["searched"]
        already_known += liepin_result["alreadyKnown"]
        inserted += liepin_result["inserted"]
        skipped += liepin_result["skipped"]
        updated += liepin_result["updated"]
        filtered += liepin_result["filtered"]
        detail_used += liepin_result["detailUsed"]
        rate_limited = rate_limited or liepin_result["rateLimited"]
        top_search = liepin_result["search"]
        _merge_filter_reasons(filter_reasons, liepin_result["filterReasons"])

    if boss_result is not None:
        searched += _count(boss_result.get("searched"))
        already_known += _count(boss_result.get("alreadyKnown"))
        inserted += _count(boss_result.get("inserted"))
        skipped += _count(boss_result.get("skipped"))
        updated += _count(boss_result.get("updated"))
        filtered += _count(boss_result.get("filtered"))
        detail_used += _count(boss_result.get("detailUsed"))
        rate_limited = rate_limited or bool(boss_result.get("rateLimited"))
        _merge_filter_reasons(filter_reasons, boss_result.get("filterReasons"))
        if top_search is None:
            # 仅启用 BOSS 时，顶层 search 用 BOSS 的搜索计划并防御性补齐关键词两项
            # （boss 计划若已带 keywords/keywordFallback 则保留其值），满足前端 CollectionSearch 形状；
            # 两源都启用时顶层 search 仍用猎聘 plan（旧字段/测试/UI 兼容），见上方分支。
            raw_plan = boss_result.get("search")
            if not isinstance(raw_plan, dict):
                raw_plan = boss_source.get("search") if isinstance(boss_source.get("search"), dict) else {}
            top_search = dict(raw_plan)
            top_search.setdefault("keywords", keywords)
            top_search.setdefault("keywordFallback", keyword_fallback)

    detail_cap = 0
    if liepin_enabled:
        detail_cap += cfg["rate_limit"]["detail_cap_per_run"]
    if boss_enabled:
        detail_cap += boss_cfg["detail_cap_per_run"]

    # 任一启用来源部分失败、失败或需要登录 → 整轮 completed_with_errors；
    # service 只在 all_disabled 时跳过评分，所以 needs_login 也会继续评分（已入库岗位不浪费）。
    error_statuses = {"partial", "failed", "needs_login"}
    status = "completed_with_errors" if any(source.get("status") in error_statuses for source in sources) else "completed"

    report = {
        "status": status,
        "inserted": inserted,
        "skipped": skipped,
        "updated": updated,
        "filtered": filtered,
        "filterReasons": filter_reasons,
        "detailUsed": detail_used,
        "detailCap": detail_cap,
        "rateLimited": rate_limited,
        "searched": searched,
        "alreadyKnown": already_known,
        "preferencesAvailable": preferences_available,
        "sources": sources,
        "search": top_search or {},
    }
    log.info("采集完成：%s", report)
    return report


def run() -> int:
    print_report(run_collection())
    return 0


if __name__ == "__main__":
    sys.exit(run())
