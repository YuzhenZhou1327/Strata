"""BOSS 直聘数据源适配（Strata 第二数据源）。

对 eatmoreduck/boss-zhipin-scraper（MIT）的 CDP 被动捕获方案做适配：
- 浏览器解析、CDP 会话、被动列表捕获、登录探测、详情提取 vendored 在 ``cdp.py``；
- 本文件负责：城市计划、薪资/岗位映射、筛选/匹配/入库编排、状态归类、登录窗口准备。

接口契约（collector-orchestration 按此调用，不改名）：
- ``boss_search_plan(locations, fallback_cities) -> dict``
  返回 4 键：``{"cities", "cityNames", "citySource", "unmappedLocations"}``。
- ``run_boss_collection(boss_cfg, prefs, keywords, keyword_fallback) -> dict``
  返回 ``{"source", "search", "searched", "alreadyKnown", "inserted", "skipped",
  "updated", "filtered", "filterReasons", "detailUsed", "detailCap", "rateLimited"}``；
  其中 ``source``/``search`` 是完整搜索计划（与猎聘顶层 search 同形）：
  ``{"keywords", "keywordFallback", "cities", "cityNames", "citySource", "unmappedLocations"}``。
- ``setup_boss_login(browser="auto", timeout=270, copy_login_state=True, cdp_port=None) -> dict``
  返回 ``{"ok", "message", "browser", "profileDir", "copiedLoginState"}``；``timeout`` 为整体墙钟时限。

BOSS 已知限制（务必告知用户/写进文档）：
1. BOSS 列表接口当前不返回发布时间/刷新时间，``posted_at`` 为 None，因此偏好里的
   「120 天内发布」时效过滤对 BOSS 来源**不生效**（无法在不编造时间的前提下本地过滤）。
2. BOSS 搜索与详情必须登录；未登录/风控（code 31/37/安全验证）归 ``needs_login``，不会反复重试。
3. 风控风险来自上游被动捕获方案：不注入 XHR、人类化滚动与 12–22s 翻页 / 10–25s 详情节拍；
   仍需用户避免高频连续采集，风控/验证时请在专用浏览器中手动完成验证。
4. 详情页 302/访问频繁/验证页会被识别为限流：停止后续详情、保留已抓详情，``rateLimited=True``
   且状态为 ``partial``；详情登录墙截断 → 停止后续详情、保留已抓详情并归 ``needs_login``。
"""

import logging
import os
import re
import time
from datetime import date, datetime
from urllib.parse import urlsplit, urlunsplit

from ...cities import NON_CITY_LOCATIONS
from ...ingest import fetch_existing_job_urls, ingest_jobs
from ...match import match, screen
from ...payload import to_ingest_payload
from . import cdp
from .city_codes import CITY_CODE_TO_NAME, CITY_NAME_TO_CODE

log = logging.getLogger("boss")

# 与 cdp.DEFAULT_CDP_PORT / cdp.CDP_PORT_ENV_VAR 保持一致（对 fake cdp 模块也可用）。
DEFAULT_CDP_PORT = 9222
CDP_PORT_ENV_VAR = "STRATA_BOSS_CDP_PORT"
DEFAULT_SETUP_TIMEOUT = 270

_REMOTE_LOCATIONS = {str(item).lower() for item in NON_CITY_LOCATIONS}
_BOSS_COOKIE_REMOTE_PLACEHOLDER = None  # 仅注释用：远程不是城市，不参与映射/未映射统计

# 薪资解析：支持 `15-30K·13薪` / `20-50K` / `6-8K` / `1.5-2万` / `150-300元/天`(→None) / `面议`(→None)。
# 「13薪/14薪」等薪数后缀不参与解析（数字后必须跟 K/千/万 才会被识别为金额）。
_SALARY_RANGE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(k|千|万)?\s*[-~—–至到]\s*(\d+(?:\.\d+)?)\s*(k|千|万)",
    re.IGNORECASE,
)
_SALARY_SINGLE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(k|千|万)", re.IGNORECASE)
_SALARY_YUAN_MONTH_RANGE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*元?\s*[-~—–至到]\s*(\d+(?:\.\d+)?)\s*元\s*/\s*月"
)
_SALARY_YUAN_MONTH_SINGLE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*元\s*/\s*月")
_SALARY_UNIT_MULTIPLIER = {"k": 1000, "千": 1000, "万": 10000}
_NON_MONTHLY_MARKERS = ("元/天", "元/时", "元/小时", "元/周", "元/日", "日薪", "时薪")
# 年薪/年包不能当月薪：`20-30万/年`、`年薪20-30万`、`20-30万每年` 等直接忽略（返回 None,None）。
_ANNUAL_SALARY_RE = re.compile(r"(?:/\s*年|每\s*年|年薪)")
_ANNUAL_SALARY_TEXT_MARKERS = ("年薪", "年包", "万元/年", "万/年", "元/年")

# 经验要求：BOSS 枚举值（jobExperience）→ 透传为 _require_work_years，交给现有
# match.structured_min_years/extract_min_years 解析（不在采集器里做经验淘汰）。
_EXPERIENCE_YEARS_RE = re.compile(
    r"(?<!\d)\d{1,2}(?:\.\d+)?\s*(?:[-~—–至到]\s*\d{1,2}(?:\.\d+)?\s*)?年(?:以内|以上|及以上|或以上|以下)?"
)
_EXPERIENCE_NO_REQUIREMENT = {
    "不限",
    "经验不限",
    "不限经验",
    "无经验",
    "无需经验",
    "不需要经验",
    "经验无要求",
    "在校",
    "在校生",
    "在校/应届",
    "在校/应届生",
    "应届",
    "应届生",
    "应届毕业生",
    "0-1年",
}
# 这些子串出现在「经验片段」里就说明是无门槛/在校/应届表述（如 BOSS 真实 tags「在校/应届 | 本科」）。
_EXPERIENCE_NO_REQUIREMENT_HINTS = ("经验不限", "不限经验", "无经验", "无需经验", "在校", "应届")


# ============================================================
# 薪资解析
# ============================================================
def parse_salary(text):
    """解析 BOSS salaryDesc 为月薪区间 ``(salary_min, salary_max)``（CNY 整数元）。

    - ``15-30K·13薪`` → ``(15000, 30000)``；``20-50K`` → ``(20000, 50000)``；
      ``6-8K`` → ``(6000, 8000)``；``1.5-2万`` → ``(15000, 20000)``；
      ``20K`` → ``(20000, 20000)``；``1.2万-1.8万`` / ``1.5万-2万`` 同样支持；
    - ``150-300元/天`` / ``100-200元/时`` 等非月薪、``面议``、无法解析 → ``(None, None)``；
    - ``8000-12000元/月`` / ``8000元/月`` 等「元/月」按月薪解析；``20-30万/年``、``年薪...``
      等年薪/年包**不当月薪**（直接返回 ``(None, None)``，避免 20 万/年 被当成 20 万/月）；
    - ``·13薪/·14薪`` 等薪数不年化、不干扰区间解析；
    - 保证 ``salary_min <= salary_max``（数字倒置时交换）；永远返回两个元素。
    """
    if text is None:
        return None, None
    raw = str(text).strip()
    if not raw:
        return None, None
    if "面议" in raw or any(marker in raw for marker in _NON_MONTHLY_MARKERS):
        return None, None
    if _ANNUAL_SALARY_RE.search(raw) or any(marker in raw for marker in _ANNUAL_SALARY_TEXT_MARKERS):
        return None, None

    found = _SALARY_YUAN_MONTH_RANGE_RE.search(raw)
    if found:
        low_yuan = int(round(float(found.group(1))))
        high_yuan = int(round(float(found.group(2))))
        if low_yuan > high_yuan:
            low_yuan, high_yuan = high_yuan, low_yuan
        return low_yuan, high_yuan
    found = _SALARY_YUAN_MONTH_SINGLE_RE.search(raw)
    if found:
        value = int(round(float(found.group(1))))
        return value, value

    found = _SALARY_RANGE_RE.search(raw)
    if found:
        low_number = float(found.group(1))
        high_number = float(found.group(3))
        high_unit = (found.group(4) or "").lower()
        low_unit = (found.group(2) or "").lower() or high_unit
        low_value = int(round(low_number * _SALARY_UNIT_MULTIPLIER[low_unit]))
        high_value = int(round(high_number * _SALARY_UNIT_MULTIPLIER[high_unit]))
        if low_value > high_value:
            low_value, high_value = high_value, low_value
        return low_value, high_value

    found = _SALARY_SINGLE_RE.search(raw)
    if found:
        unit = (found.group(2) or "").lower()
        value = int(round(float(found.group(1)) * _SALARY_UNIT_MULTIPLIER[unit]))
        return value, value
    return None, None


# ============================================================
# 经验要求映射（透传到 match.structured_min_years / ingest payload）
# ============================================================
def _looks_like_experience(text):
    compact = re.sub(r"\s+", "", str(text or ""))
    if not compact:
        return False
    if compact in _EXPERIENCE_NO_REQUIREMENT:
        return True
    if any(hint in compact for hint in _EXPERIENCE_NO_REQUIREMENT_HINTS):
        return True
    return bool(_EXPERIENCE_YEARS_RE.search(compact))


def _extract_experience_token(raw):
    """从 jobExperience 或 tags（如 ``"3-5年 | 本科"`` / ``"经验不限|本科"``）取出经验片段。"""
    text = str(raw or "").strip()
    if not text:
        return ""
    parts = [part.strip() for part in re.split(r"[|｜]", text) if part.strip()]
    for part in parts:
        if _looks_like_experience(part):
            return part
    # 无分隔符时，整段若本身就是经验表达（如 "3-5年"）才采用；"本科" 之类返回空。
    return text if _looks_like_experience(text) else ""


def boss_experience_requirement(job):
    """把 BOSS 岗位的经验要求映射为 ``_require_work_years``。

    优先级：原始 ``job_experience``（采集中由 map_api_job 从 API jobExperience 带入）→
    ``jobExperience`` → ``tags``（上游形如 ``"经验不限 | 本科"`` / ``"3-5年 | 本科"``）。
    映射规则（供现有 ``structured_min_years`` 正确得到 0/3/5/... 或 None）：
    - ``经验不限``/``不限`` → ``"经验不限"``（structured → 0）
    - ``在校生`` → ``"应届"``（structured → 0）；``应届生``/``应届`` → ``"应届"``（→ 0）
    - ``1年以内`` → ``"0-1年"``（structured → 0）
    - ``1-3年``/``3-5年``/``5-10年``/``10年以上``/``1年以上`` 等原样保留（→ 1/3/5/10/1）
    - 取不到经验片段 → ``""``（structured → None，由 JD 兜底，不误杀）
    """
    raw = job.get("job_experience") or job.get("jobExperience") or ""
    token = _extract_experience_token(raw)
    if not token:
        token = _extract_experience_token(job.get("tags") or "")
    if not token:
        return ""
    compact = re.sub(r"\s+", "", token)
    if compact in {"不限", "经验不限", "不限经验"} or "经验不限" in compact or "不限经验" in compact:
        return "经验不限"
    if "在校" in compact or "应届" in compact:
        # BOSS 真实 tags 形如「在校/应届 | 本科」：统一映射为「应届」，structured_min_years → 0。
        return "应届"
    if compact in {"无经验", "无需经验", "不需要经验", "经验无要求"}:
        return compact
    if compact in {"1年以内", "一年以内", "0-1年"}:
        return "0-1年"
    return token


# ============================================================
# 岗位映射
# ============================================================
def _clean_location(value):
    """清理 BOSS 地点里的空段：``"上海··"`` → ``"上海"``；``"上海·浦东新区·张江"`` 保留。"""
    parts = [part.strip() for part in str(value or "").replace("・", "·").split("·")]
    return "·".join(part for part in parts if part)


def _int_or_none(value):
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _normalize_posted_at(value):
    """把日期/ISO/epoch 归一成 ``YYYY-MM-DD``；无法识别返回 None（不编造）。"""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value).strip()
    if not text:
        return None
    found = re.match(r"^(\d{4}-\d{2}-\d{2})", text)
    if found:
        return found.group(1)
    return cdp.extract_posted_at({"posted_at": value})


def _stable_source_url(job):
    """稳定的 BOSS 详情 URL：优先 ``job_detail/<encryptJobId>.html``（无 query），
    否则取上游 job_link 去掉 query/fragment（同一岗位跨页稳定，便于去重/已入库跳过）。"""
    encrypt_id = str(job.get("encrypt_job_id") or job.get("encryptJobId") or "").strip()
    if encrypt_id:
        return f"https://www.zhipin.com/job_detail/{encrypt_id}.html"
    link = str(job.get("job_link") or "").strip()
    if not link:
        return ""
    if link.startswith("/"):
        link = "https://www.zhipin.com" + link
    parsed = urlsplit(link)
    if not parsed.scheme or not parsed.netloc or not parsed.path:
        return ""
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))


def map_boss_job(job):
    """把 BOSS 岗位（cdp.map_api_job 形状，也兼容原始 API 字段）映射为采集 job。

    返回 dict 或 None（缺标题/无法得到稳定详情 URL 时跳过并由上层计入过滤原因）。
    映射字段满足 ``match.screen/match`` 与 ``payload.to_ingest_payload`` 要求：
    ``title/company/location/salary_min/salary_max/currency/source/source_url/description/posted_at``，
    并带 ``_require_work_years`` 供 ``structured_min_years`` 与 ingest payload 的
    ``minExperienceYears`` 使用。另保留 boss_name/job_link/tags 等上游详情抓取兼容字段。
    """
    if not isinstance(job, dict):
        return None
    title = str(job.get("title") or job.get("jobName") or "").strip()
    if not title:
        return None
    company = str(
        job.get("company") or job.get("brandName") or job.get("boss_name") or ""
    ).strip()

    if job.get("location") is not None:
        location = _clean_location(job.get("location"))
    else:
        location = "·".join(
            part
            for part in (
                str(job.get("cityName") or "").strip(),
                str(job.get("areaDistrict") or "").strip(),
                str(job.get("businessDistrict") or "").strip(),
            )
            if part
        )

    salary_text = job.get("salary")
    if salary_text is None:
        salary_text = job.get("salaryDesc")
    if "salary_min" in job or "salary_max" in job:
        salary_min = _int_or_none(job.get("salary_min"))
        salary_max = _int_or_none(job.get("salary_max"))
        if salary_min is not None and salary_max is not None and salary_min > salary_max:
            salary_min, salary_max = salary_max, salary_min
    else:
        salary_min, salary_max = parse_salary(salary_text or "")

    source_url = _stable_source_url(job)
    if not source_url:
        return None
    encrypt_id = str(job.get("encrypt_job_id") or job.get("encryptJobId") or "")
    if not encrypt_id:
        found = re.search(r"/job_detail/([^/?#]+)\.html", urlsplit(source_url).path)
        if found:
            encrypt_id = found.group(1)

    if "posted_at" in job:
        posted_at = _normalize_posted_at(job.get("posted_at"))
    else:
        posted_at = cdp.extract_posted_at(job)

    existing_link = str(job.get("job_link") or "").strip()
    job_link = existing_link or source_url
    salary_value = str(salary_text or "")
    experience = boss_experience_requirement(job)
    return {
        # 入库/筛选必需字段
        "title": title,
        "company": company,
        "location": location,
        "salary_min": salary_min,
        "salary_max": salary_max,
        "currency": "CNY",
        "source": "boss",
        "source_url": source_url,
        "description": "",
        "posted_at": posted_at,
        # 结构化最低经验（match.structured_min_years 优先读 require_work_years；这里沿用上游
        # 采集器使用的 _require_work_years 私有键，to_ingest_payload 会转为 minExperienceYears）。
        "_require_work_years": experience,
        # 上游详情抓取/记录兼容字段（不进入 ingest payload；build_detail_record 需要）
        "job_id": str(job.get("job_id") or ""),
        "job_link": job_link,
        "salary": salary_value,
        "salary_source": str(
            job.get("salary_source") or ("api" if salary_value else "api_empty")
        ),
        "tags": str(job.get("tags") or ""),
        "boss_name": str(job.get("boss_name") or company),
        "boss_title": str(job.get("boss_title") or ""),
        "boss_active_status": str(job.get("boss_active_status") or ""),
        "company_scale": str(job.get("company_scale") or ""),
        "company_stage": str(job.get("company_stage") or ""),
        "company_industry": str(job.get("company_industry") or ""),
        "job_labels": str(job.get("job_labels") or ""),
        "skills": str(job.get("skills") or ""),
        "welfare": str(job.get("welfare") or ""),
        "security_id": str(job.get("security_id") or job.get("securityId") or ""),
        "lid": str(job.get("lid") or ""),
        "encrypt_job_id": encrypt_id,
        "job_experience": str(job.get("job_experience") or job.get("jobExperience") or ""),
        "job_degree": str(job.get("job_degree") or job.get("jobDegree") or ""),
    }


# ============================================================
# 城市计划
# ============================================================
def _resolve_plan_city(raw):
    """解析一个计划城市输入，返回 ``(规范城市, status)``；status ∈ city/skip/invalid。

    - 空 / 远程（远程、remote）→ skip（不计入未映射，对齐猎聘 NON_CITY_LOCATIONS）；
    - 中文城市名（374 城收录）→ 原名；
    - 9 位城市码：收录 → 规范中文名；未收录裸码 → 原样保留（BOSS 接受 9 位码）；
    - 其他中文名/非 9 位数字 → invalid（进入 unmappedLocations）。
    """
    value = str(raw or "").strip()
    if not value:
        return None, "skip"
    if value.lower() in _REMOTE_LOCATIONS:
        return None, "skip"
    if value in CITY_NAME_TO_CODE:
        return value, "city"
    if value in CITY_CODE_TO_NAME:
        return CITY_CODE_TO_NAME[value], "city"
    if re.fullmatch(r"\d{9}", value):
        return value, "city"
    return value, "invalid"


def _boss_city_display(city):
    """城市展示名：收录的 9 位码 → 中文名；未收录裸码原样返回。"""
    return CITY_CODE_TO_NAME.get(str(city or ""), str(city or ""))


def _boss_filter_prefs(prefs):
    """把偏好里的城市归一成可用于 screen/match 地点过滤的形式。

    - 已知 9 位城市码 → 中文城市名（BOSS 返回的 location 是中文，原样数字永远不匹配）；
    - 未收录 9 位码：无法与中文地点比较，且搜索本身已按该码限定城市，过滤时跳过；
    - 其余（中文名/远程等）原样保留去重。
    返回新 dict，不改调用方传入的 prefs。
    """
    normalized = []
    for raw in prefs.get("locations") or []:
        value = str(raw or "").strip()
        if not value:
            continue
        if value in CITY_CODE_TO_NAME:
            value = CITY_CODE_TO_NAME[value]
        elif re.fullmatch(r"\d{9}", value):
            continue
        if value not in normalized:
            normalized.append(value)
    return {**prefs, "locations": normalized}


def boss_search_plan(locations, fallback_cities):
    """决定本轮 BOSS 搜索城市（4 键 plan；语义对齐 ``cities.select_search_cities``）。

    - ``locations``：偏好目标城市（中文名，可能含远程/未收录城市/9 位码）；
    - ``fallback_cities``：配置 ``boss.cities``（中文名或 9 位码），仅在偏好无可用城市，
      或偏好含未收录城市时合并兜底（与猎聘一致）；
    - 返回 ``{"cities", "cityNames", "citySource", "unmappedLocations"}``：
      ``cities`` 为规范中文名（未收录 9 位码原样），``cityNames`` 为对应展示名；
      ``citySource`` ∈ ``"preferences"`` / ``"config"``；远程不计未映射；
      未收录中文名按出现顺序进 ``unmappedLocations``。
    """
    pref_cities = []
    unmapped = []
    for raw in locations or []:
        city, status = _resolve_plan_city(raw)
        if status == "city":
            if city not in pref_cities:
                pref_cities.append(city)
        elif status == "invalid":
            name = str(raw or "").strip()
            if name and name not in unmapped:
                unmapped.append(name)

    fallback = []
    for raw in fallback_cities or []:
        city, status = _resolve_plan_city(raw)
        if status == "city" and city not in fallback:
            fallback.append(city)

    if unmapped:
        merged = list(pref_cities)
        for city in fallback:
            if city not in merged:
                merged.append(city)
        cities = merged
        city_source = "preferences" if pref_cities else "config"
    elif pref_cities:
        cities = list(pref_cities)
        city_source = "preferences"
    else:
        cities = list(fallback)
        city_source = "config"

    return {
        "cities": list(cities),
        "cityNames": [_boss_city_display(city) for city in cities],
        "citySource": city_source,
        "unmappedLocations": list(unmapped),
    }


# ============================================================
# 运行辅助
# ============================================================
def _resolve_run_cdp_port(boss_cfg):
    """run 的 CDP 端口：``STRATA_BOSS_CDP_PORT`` > ``boss_cfg.cdp_port`` > 9222。"""
    env = (os.environ.get(CDP_PORT_ENV_VAR) or "").strip()
    if env:
        try:
            value = int(env)
            if value > 0:
                return value
        except ValueError:
            log.warning("环境变量 %s=%r 不是有效端口，忽略", CDP_PORT_ENV_VAR, env)
    try:
        value = int((boss_cfg or {}).get("cdp_port") or 0)
    except (TypeError, ValueError):
        value = 0
    return value if value > 0 else DEFAULT_CDP_PORT


def _positive_int(value, default):
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return parsed if parsed > 0 else default


def _safe_int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _error_detail(error):
    """取异常的可读 detail（BossLoginError.detail 优先），否则 str(error)。"""
    detail = getattr(error, "detail", None)
    text = str(detail if detail else error).strip()
    return text or type(error).__name__


def _login_message(detail):
    """needs_login 统一中文文案：``BOSS 直聘需要登录或在浏览器中完成安全验证后重试（...）``。"""
    body = str(detail or "").strip() or "未检测到可用登录态"
    return f"BOSS 直聘需要登录或在浏览器中完成安全验证后重试（{body}）"


def _ensure_failure_message(ensure, default=""):
    if isinstance(ensure, dict):
        message = str(ensure.get("message") or "").strip()
        if message:
            return message
    return default


def _add_filter(reasons, reason):
    reasons[reason] = reasons.get(reason, 0) + 1


def _empty_detail_summary():
    return {
        "details": [],
        "attempted": 0,
        "failed": 0,
        "cdpFailures": 0,
        "loginExpired": False,
        "rateLimited": False,
        "error": None,
        "errors": [],
    }


# ============================================================
# 采集主流程
# ============================================================
def run_boss_collection(boss_cfg, prefs, keywords, keyword_fallback):
    """执行一轮 BOSS 直聘采集：搜索 → 筛选/去重 → 详情 → match → 入库。

    期望内错误（浏览器未找到/CDP 起不来/搜索失败/登录风控/详情登录过期/详情限流）不抛异常，
    而是归类为 ``source.status`` ∈ success/empty/partial/failed/needs_login 并给出可读中文 error。
    - 专用 profile 不存在且 CDP 未运行时**不自动弹浏览器**：直接 ``needs_login``，提示去设置里
      打开 BOSS 登录窗口；profile 已存在或 CDP 已就绪时才走 ``ensure_boss_browser``（就绪时只做
      归属核对：端口被其他浏览器/非本专用 profile 占用 → ``failed``，不关闭/不误用；未就绪时
      启动专用浏览器并等 CDP 就绪，不等待登录）；
    - 已入库且已有 JD 的 URL 跳过（alreadyKnown，不再抓详情）；详情只抓前
      ``detail_cap_per_run`` 个候选，预算外/未抓到/登录过期后的候选按空 JD 走 ``match``
      （与猎聘预算耗尽行为一致，入库后下次运行会补详情）；
    - 登录/风控时尽量把专用浏览器前台页面导航到 ``https://www.zhipin.com/web/user/``，
      且保持浏览器打开；
    - ``ingest_jobs`` 每个返回路径恰好调用一次（accepted 为空也调用 ``[]``）。
    """
    boss_cfg = boss_cfg if isinstance(boss_cfg, dict) else {}
    prefs = prefs if isinstance(prefs, dict) else {}
    # 搜索计划与过滤各用一份城市视图：计划把 9 位码转成中文去搜；过滤前也要把偏好里的
    # 已知 9 位码归一成中文（否则 BOSS 返回的中文地点永远匹配不上，整源静默 0 结果）。
    filter_prefs = _boss_filter_prefs(prefs)
    plan = boss_search_plan(prefs.get("locations") or [], boss_cfg.get("cities") or [])
    keywords = [str(word).strip() for word in (keywords or []) if str(word or "").strip()]
    # 完整搜索计划（与猎聘顶层 search 同形）；boss_search_plan 本身保持 4 键。
    search = {"keywords": keywords, "keywordFallback": bool(keyword_fallback), **plan}
    port = _resolve_run_cdp_port(boss_cfg)
    cap = _positive_int(boss_cfg.get("detail_cap_per_run"), 100)
    max_pages = _positive_int(boss_cfg.get("max_pages_per_keyword"), 3)
    browser_choice = boss_cfg.get("browser") or "auto"

    filtered_reasons = {}
    candidates = {}
    accepted = []
    searched = 0
    already_known = 0
    search_errors = []
    search_attempts = 0
    login_error = None
    startup_error = None
    detail_summary = _empty_detail_summary()
    rate_limited = False
    cdp_dead = False
    browser_ready = False

    log.info(
        "BOSS 采集开始：关键词=%s%s，城市=%s，CDP 端口=%s",
        keywords,
        "（含内置默认词）" if keyword_fallback else "",
        plan["cities"],
        port,
    )

    # 1) 确保专用浏览器/CDP 可用，并核对端口归属。
    #    - CDP 已就绪：同样走 ensure 的归属核对（只核对，不启动/不 kill）；若 9222 被其他浏览器/
    #      非本专用 profile 占用 → failed（不误用别人的浏览器）；
    #    - CDP 未就绪且专用 profile 已存在/曾 setup：自动 ensure/启动（不等待登录，搜索首响应判定）；
    #    - CDP 未就绪且专用 profile 完全不存在（从未 setup/登录过）：不自动弹窗，直接 needs_login，
    #      提示用户去设置里点「打开 BOSS 登录窗口」。
    try:
        profile_dir = cdp.resolve_profile_dir()
        if cdp.is_cdp_ready(port):
            ensure = cdp.ensure_boss_browser(
                browser=browser_choice, cdp_port=port, profile_dir=profile_dir
            )
            if isinstance(ensure, dict) and ensure.get("ok"):
                browser_ready = True
            else:
                startup_error = _ensure_failure_message(
                    ensure,
                    "BOSS 直聘专用浏览器归属校验失败（CDP 端口可能被其他浏览器或 profile 占用），"
                    "请关闭冲突浏览器后重试。",
                )
        elif cdp.boss_profile_exists(profile_dir):
            ensure = cdp.ensure_boss_browser(
                browser=browser_choice, cdp_port=port, profile_dir=profile_dir
            )
            if isinstance(ensure, dict) and ensure.get("ok"):
                browser_ready = True
            else:
                startup_error = _ensure_failure_message(
                    ensure, "BOSS 直聘专用浏览器启动失败（CDP 端口不可用），请稍后重试。"
                )
        else:
            login_error = _login_message(
                "尚未完成 BOSS 直聘登录：请先在设置中打开 BOSS 登录窗口并登录 zhipin.com 后重试"
            )
    except Exception as error:  # noqa: BLE001 - 浏览器准备失败不向 run_collection 抛
        log.exception("BOSS 专用浏览器准备异常")
        startup_error = f"BOSS 直聘专用浏览器准备失败：{type(error).__name__}: {error}"
    if login_error is None and startup_error is None and not plan["cities"]:
        startup_error = "BOSS 直聘没有可用的搜索城市：请检查偏好目标城市或采集配置 boss.cities 后重试。"

    # 2) 搜索：keywords × plan cities；首响应登录门/风控抛 BossLoginError。
    if login_error is None and startup_error is None:
        for keyword in keywords:
            if login_error is not None or cdp_dead:
                break
            for city in plan["cities"]:
                search_attempts += 1
                try:
                    raw_jobs = cdp.search_jobs(
                        keyword, city, max_pages=max_pages, cdp_port=port
                    )
                except cdp.BossLoginError as error:
                    detail = _error_detail(error)
                    login_error = _login_message(detail)
                    log.warning("BOSS 搜索触发登录/风控（%s / %s）：%s", keyword, city, detail)
                    break
                except cdp.BossCDPError as error:
                    detail = _error_detail(error)
                    search_errors.append(detail)
                    log.error("BOSS 搜索 CDP 异常（%s / %s）：%s", keyword, city, detail)
                    cdp_dead = True
                    break
                except cdp.BossSearchError as error:
                    detail = _error_detail(error)
                    search_errors.append(detail)
                    log.error("BOSS 搜索失败（%s / %s）：%s", keyword, city, detail)
                    continue
                except Exception as error:  # noqa: BLE001 - 期望内不让整轮采集崩溃
                    log.exception("BOSS 搜索未预期异常（%s / %s）", keyword, city)
                    search_errors.append(
                        f"搜索「{keyword}」/城市 {city} 异常：{type(error).__name__}: {error}"
                    )
                    continue
                if not isinstance(raw_jobs, list):
                    raw_jobs = list(raw_jobs or [])
                for raw_job in raw_jobs:
                    searched += 1
                    job = map_boss_job(raw_job)
                    if job is None:
                        _add_filter(filtered_reasons, "岗位信息不完整")
                        continue
                    url = job["source_url"]
                    if url in candidates:
                        continue
                    ok, reason = screen(job, filter_prefs)
                    if not ok:
                        _add_filter(filtered_reasons, reason)
                        continue
                    candidates[url] = job

    # 3) 已入库且已有 JD 的岗位跳过（不再抓详情），但计入 alreadyKnown 供报告展示。
    if candidates:
        known_urls = fetch_existing_job_urls()
        for url in list(candidates):
            if url in known_urls:
                already_known += 1
                del candidates[url]

    # 4) 详情：受 detailCap 限制，只抓前 cap 个候选（与猎聘预算封顶一致）。
    #    详情登录过期/限流时停止后续详情，已抓到的详情保留；预算外/未抓到候选稍后空 JD 走 match。
    if candidates and login_error is None and startup_error is None and cap > 0:
        detail_jobs = list(candidates.values())[:cap]
        try:
            fetched = cdp.fetch_details(detail_jobs, max_details=cap, cdp_port=port)
            if isinstance(fetched, dict):
                detail_summary = {**_empty_detail_summary(), **fetched}
            else:
                detail_summary = {
                    **_empty_detail_summary(),
                    "cdpFailures": len(detail_jobs),
                    "error": "详情抓取返回无效结果",
                }
        except cdp.BossLoginError as error:
            login_error = _login_message(_error_detail(error))
            detail_summary = _empty_detail_summary()
        except Exception as error:  # noqa: BLE001 - 详情异常不向 run_collection 抛
            log.exception("BOSS 详情抓取异常")
            detail_summary = {
                **_empty_detail_summary(),
                "cdpFailures": len(detail_jobs),
                "error": f"详情抓取异常：{type(error).__name__}: {error}",
            }

    detail_error = str(detail_summary.get("error") or "").strip()
    detail_cdp_failures = _safe_int(detail_summary.get("cdpFailures"))
    rate_limited = bool(detail_summary.get("rateLimited"))
    if detail_summary.get("loginExpired") and login_error is None:
        login_error = _login_message(
            detail_error or "抓取详情时登录态已过期：页面被登录墙截断"
        )

    details_by_url = {}
    for record in detail_summary.get("details") or []:
        if not isinstance(record, dict):
            continue
        link = str(record.get("job_link") or record.get("link") or "")
        if link and link not in details_by_url:
            details_by_url[link] = str(record.get("jd") or "")

    # 5) 入库前完整 match：已抓详情用 JD；未抓/失败/预算外/登录过期后候选按空 JD（与猎聘一致）。
    for url, job in candidates.items():
        job_link = str(job.get("job_link") or url)
        jd_text = details_by_url.get(job_link, details_by_url.get(url, ""))
        job["description"] = jd_text
        ok, reason = match(job, filter_prefs, jd_text)
        if not ok:
            _add_filter(filtered_reasons, reason)
            continue
        accepted.append(job)

    # 6) 状态归类：needs_login > failed(启动/CDP) > partial/failed(请求失败/限流) > success/empty。
    n_search_failures = len(search_errors)
    n_failed = n_search_failures + detail_cdp_failures
    status = "empty"
    error = None
    if login_error is not None:
        status = "needs_login"
        error = login_error
    elif startup_error is not None:
        status = "failed"
        error = startup_error
    elif n_failed or rate_limited:
        parts = []
        if n_failed:
            parts.append(f"{n_failed} 个请求未完成")
        first_text = ""
        if search_errors:
            first_text = search_errors[0]
        elif detail_cdp_failures:
            first_text = detail_error or "详情抓取 CDP 异常"
        elif rate_limited:
            first_text = (
                detail_error
                if (detail_error and "限流" in detail_error)
                else "详情页触发限流，已停止抓取剩余详情"
            )
        if first_text:
            parts.append(first_text)
        if rate_limited and not any("限流" in part for part in parts):
            parts.append("触发临时限流")
        error = "；".join(parts) if parts else "部分请求未完成"
        status = (
            "partial" if (accepted or search_attempts > n_search_failures) else "failed"
        )
    elif searched:
        status = "success"
    else:
        status = "empty"

    # 登录/风控失败时尽量把专用浏览器前台页面导航到 /web/user/（best-effort，不阻塞报告）。
    if login_error is not None and browser_ready:
        try:
            cdp.open_login_page(port)
        except Exception as error:  # noqa: BLE001
            log.warning("导航 BOSS 登录页失败（忽略）：%s", error)

    # 7) 入库（accepted 为空也调用一次；服务端对空列表不发请求）。
    ingest_result = ingest_jobs([to_ingest_payload(job) for job in accepted])
    if not isinstance(ingest_result, dict):
        ingest_result = {}

    source = {
        "name": "BOSS直聘",
        "kind": "boss",
        "status": status,
        "extracted": len(accepted),
        "error": error,
        "search": search,
    }
    return {
        "source": source,
        "search": search,
        "searched": searched,
        "alreadyKnown": already_known,
        "inserted": _safe_int(ingest_result.get("inserted")),
        "skipped": _safe_int(ingest_result.get("skipped")),
        "updated": _safe_int(ingest_result.get("updated")),
        "filtered": sum(filtered_reasons.values()),
        "filterReasons": filtered_reasons,
        "detailUsed": _safe_int(detail_summary.get("attempted")),
        "detailCap": cap,
        "rateLimited": rate_limited,
    }


# ============================================================
# 登录窗口（setup）
# ============================================================
def _normalize_browser_option(browser):
    """setup 的 browser 参数归一：auto / edge / chrome；非法返回 None。"""
    if browser is None:
        return "auto"
    value = str(browser).strip().lower()
    if value in ("", "auto"):
        return "auto"
    if value in ("edge", "msedge", "microsoft edge", "microsoft-edge"):
        return "edge"
    if value in ("chrome", "google chrome", "google-chrome", "chromium"):
        return "chrome"
    return None


def _safe_timeout(timeout):
    if timeout is None:
        return float(DEFAULT_SETUP_TIMEOUT)
    try:
        value = float(timeout)
    except (TypeError, ValueError):
        return float(DEFAULT_SETUP_TIMEOUT)
    if value != value:  # NaN
        return float(DEFAULT_SETUP_TIMEOUT)
    return max(0.0, value)


def _setup_response(ok, message, browser, profile_dir, copied, note=""):
    text = str(message or "").strip()
    if note:
        text = f"{text} {note}".strip()
    return {
        "ok": bool(ok),
        "message": text,
        "browser": browser or None,
        "profileDir": profile_dir,
        "copiedLoginState": bool(copied),
    }


def _safe_login_failure_detail(port):
    try:
        detail = cdp.login_failure_detail(port)
    except Exception as error:  # noqa: BLE001
        log.warning("读取 BOSS 登录失败原因失败（忽略）：%s", error)
        detail = ""
    return str(detail or "").strip() or "未检测到可用登录态"


def setup_boss_login(browser="auto", timeout=270, copy_login_state=True, cdp_port=None):
    """准备 BOSS 直聘专用登录窗口：确保专用浏览器在 CDP 端口运行并等待用户登录。

    返回 ``{"ok", "message", "browser": "edge"|"chrome"|None, "profileDir", "copiedLoginState"}``；
    所有期望内失败（登录超时/风控验证/未找到浏览器/启动失败/CDP 超时/端口被其他 profile 或
    另一浏览器占用/非法参数）返回 ``ok:false`` + 可读中文 message，不抛异常；不 kill 任何浏览器。

    ``timeout`` 是**整体墙钟时限**（默认 270s）：从进入函数起算，包含复用/启动浏览器、
    ``wait_for_cdp``、复制登录态与 ``wait_for_login``；启动后按剩余时间调用 wait_for_login
    （预留约 1s）；剩余 <=0 直接返回 ok:false。

    ``copy_login_state``：仅当主浏览器未运行、专用 profile 尚无 BOSS 登录态、专用浏览器
    未在运行时，才尝试把主浏览器默认 profile 中 **zhipin 相关域名** 的 Cookies（SQLite 过滤后）
    与 Local State 复制进专用 profile；失败/不满足条件则不复制（copiedLoginState=false），
    由用户在专用窗口手动登录。成功复制返回 copiedLoginState=true（仅表示复制并过滤成功）。
    """
    started = time.monotonic()
    total = _safe_timeout(timeout)
    deadline = started + total
    port = cdp.resolve_cdp_port(cdp_port)
    profile_dir = cdp.resolve_profile_dir()
    requested = _normalize_browser_option(browser)
    if requested is None:
        return _setup_response(
            False,
            f"不支持的浏览器选项：{browser!r}（可选 auto / edge / chrome）",
            None,
            profile_dir,
            False,
        )

    copied = False
    copy_note = ""
    try:
        ensure = None
        if cdp.is_cdp_ready(port):
            # 端口已就绪：复用前由 ensure 核对专用 profile/浏览器归属（冲突只报错，不关闭）。
            ensure = cdp.ensure_boss_browser(
                browser=requested, cdp_port=port, profile_dir=profile_dir
            )
        else:
            copy_info = cdp.maybe_copy_login_state(
                requested, profile_dir, copy_login_state=bool(copy_login_state)
            )
            if isinstance(copy_info, dict):
                copied = bool(copy_info.get("copied"))
                # 已有 BOSS 登录态时不需要复制说明：成功以 wait_for_login 为准，失败也由
                # 失败详情说明；不要把“已有登录态/可直接复用”或“请手动登录”拼进消息。
                copy_note = (
                    ""
                    if copy_info.get("existing")
                    else str(copy_info.get("note") or "").strip()
                )
            remaining = deadline - time.monotonic()
            if remaining <= 1.0:
                return _setup_response(
                    False,
                    f"等待 BOSS 直聘登录超时（{total:g} 秒）：在启动专用浏览器前已无剩余等待时间。",
                    None,
                    profile_dir,
                    copied,
                    copy_note,
                )
            wait_timeout = max(1, min(30, int(remaining - 0.5)))
            ensure = cdp.ensure_boss_browser(
                browser=requested,
                cdp_port=port,
                profile_dir=profile_dir,
                wait_timeout=wait_timeout,
            )

        if not isinstance(ensure, dict) or not ensure.get("ok"):
            message = str(
                (ensure or {}).get("message") if isinstance(ensure, dict) else ""
            ).strip() or "BOSS 直聘专用浏览器准备失败，请稍后重试。"
            return _setup_response(
                False,
                message,
                (ensure or {}).get("browser") if isinstance(ensure, dict) else None,
                profile_dir,
                copied,
                copy_note,
            )

        kind = ensure.get("browser")
        label = cdp.browser_label(kind) if kind else "专用"
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return _setup_response(
                False,
                f"等待 BOSS 直聘登录超时（{total:g} 秒）：浏览器已启动/就绪，但已无剩余登录等待时间。",
                kind,
                profile_dir,
                copied,
                copy_note,
            )
        try:
            ok = bool(cdp.wait_for_login(port, timeout=max(0.5, remaining - 1.0)))
        except Exception as error:  # noqa: BLE001 - 浏览器保持打开，返回可读失败
            log.exception("等待 BOSS 直聘登录异常")
            detail = _safe_login_failure_detail(port)
            return _setup_response(
                False,
                f"等待 BOSS 直聘登录失败（{type(error).__name__}: {error}；{detail}）。"
                f"请在已打开的{label}专用浏览器窗口中登录 zhipin.com 后重试。",
                kind,
                profile_dir,
                copied,
                copy_note,
            )
        if ok:
            return _setup_response(
                True,
                f"BOSS 直聘登录态已就绪（{label}专用浏览器，CDP 端口 {port}）。",
                kind,
                profile_dir,
                copied,
                copy_note,
            )
        detail = _safe_login_failure_detail(port)
        return _setup_response(
            False,
            f"等待 BOSS 直聘登录未完成：{detail}。请在已打开的{label}专用浏览器窗口中登录 zhipin.com 后重试。",
            kind,
            profile_dir,
            copied,
            copy_note,
        )
    except Exception as error:  # noqa: BLE001 - 期望内不抛异常
        log.exception("setup_boss_login 未预期异常")
        return _setup_response(
            False,
            f"准备 BOSS 直聘登录窗口失败（{type(error).__name__}: {error}）。请稍后重试。",
            None,
            profile_dir,
            copied,
            copy_note,
        )


__all__ = [
    "boss_experience_requirement",
    "boss_search_plan",
    "map_boss_job",
    "parse_salary",
    "run_boss_collection",
    "setup_boss_login",
]
