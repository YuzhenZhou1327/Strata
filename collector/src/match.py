"""三维度硬过滤（§7）：职能方向 / 城市远程 / 职级年限（+ 验收口径的薪资下限）。
全部满足才入库；第一版宁可漏、不可噪。
"""

import re
from datetime import date, timedelta

from .cities import canonical_location

# 时效过滤（§9.3-3）：refreshTime 早于 120 天的岗位丢弃（pubTime 参数实测无效，必须客户端过滤）
MAX_POST_AGE_DAYS = 120

# 经验要求文本里明确表示「没有经验门槛」的短语。只认完整经验短语，
# 不能因为「学历不限」里的「不限」就放行。
JD_NO_EXPERIENCE_PHRASES = (
    "经验不限",
    "工作经验不限",
    "不限经验",
    "不限工作经验",
    "无经验要求",
    "无工作经验要求",
    "无需经验",
    "无需工作经验",
)
STRUCTURED_NO_EXPERIENCE_PHRASES = (
    *JD_NO_EXPERIENCE_PHRASES,
    "无经验",
    "不需要经验",
    "经验无要求",
    "应届",
)
_PREFERRED_CLAUSE = re.compile(r"优先|加分|更佳|preferred|prefer|plus", re.IGNORECASE)
_CLAUSE_SPLIT = re.compile(r"[，,；;。\.？?！!\r\n]+")
_RANGE_YEARS = re.compile(r"(?<!\d)(\d{1,2})(?!\d)\s*(?:-|~|—|–|到|至)\s*(\d{1,2})(?!\d)\s*年")
_MIN_YEARS = re.compile(r"(?<!\d)(\d{1,2})(?!\d)\s*年\s*(?:及以上|或以上|以上)")

NON_TARGET_TITLE_KEYWORDS = [
    "算法", "研发", "开发", "工程师", "架构师", "科学家", "研究员",
    "测试", "运维", "安全", "编译器", "硬件", "基础设施",
]
DOMAIN_ONLY_ROLES = {"ai native", "ai 原生", "ai原生"}
ROLE_TITLE_SYNONYMS = {
    "产品经理": ["产品经理", "平台产品", "用户产品", "营收产品", "产品专家", "product manager"],
    "数据分析师": ["数据分析师", "数据分析", "data analyst"],
}
NON_DOMESTIC_REMOTE_LOCATION = re.compile(
    r"\b(us|usa|united states|americas?|emea|europe|uk|canada|australia|singapore|japan|global)\b",
    re.IGNORECASE,
)


def normalize_prefs(p: dict) -> dict:
    """API 返回 camelCase，过滤逻辑统一用 snake_case。"""
    return {
        "roles": p.get("roles") or [],
        # 数字城市码（如 050090）统一还原成城市名，后续地点过滤才能匹配猎聘的
        # 「深圳·南山」这类中文地点；城市搜索仍由 cities_from_locations 映射回码。
        "locations": [canonical_location(raw) for raw in (p.get("locations") or [])],
        "salary_min": p.get("salaryMin"),
        "experience_min": p.get("experienceMin"),
        "keywords_include": p.get("keywordsInclude") or [],
        "keywords_exclude": p.get("keywordsExclude") or [],
    }


def _hit_any(text: str, keywords: list[str]) -> bool:
    low = text.lower()
    return any(k.lower() in low for k in keywords if k)


def screen(job: dict, prefs: dict) -> tuple[bool, str]:
    """初筛（详情抓取前，只用列表页字段）：排除关键词 / 城市 / 薪资。"""
    title = job.get("title") or ""
    location = job.get("location") or ""

    if _hit_any(title, prefs.get("keywords_exclude") or []):
        return False, "命中排除关键词"

    posted_at = job.get("posted_at") or ""
    if posted_at:
        try:
            posted = date.fromisoformat(str(posted_at)[:10])
        except ValueError:
            posted = None  # 解析不出 → 放行，与年限「提取不到 → 放行」同原则
        if posted and posted < date.today() - timedelta(days=MAX_POST_AGE_DAYS):
            return False, "发布超过 120 天"

    if not location_match(location, title, prefs.get("locations") or []):
        return False, "城市不匹配"

    salary_min_pref = prefs.get("salary_min")
    salary_max = job.get("salary_max")
    if salary_min_pref and salary_max and salary_max < salary_min_pref:
        return False, "薪资上限低于偏好下限"

    return True, ""


def location_match(location: str, title: str, locations: list[str]) -> bool:
    if not locations:
        return True
    # 无地点信息时放行，与年限「提取不到 → 放行」同原则
    if not location:
        return True
    normalized = [canonical_location(raw) for raw in locations]
    for loc in normalized:
        # 未知数字城市码没有对应城市名，不能拿数字串去比中文地点（会误判/永远不中）
        if loc and not loc.isdigit() and loc in location:
            return True
    # 偏好含「远程」时，只接受国内或未标注海外地区的远程岗位
    if "远程" in normalized:
        if NON_DOMESTIC_REMOTE_LOCATION.search(location):
            return False
        low = f"{location} {title}".lower()
        if "远程" in low or "remote" in low:
            return True
    return False


def match(job: dict, prefs: dict, jd_text: str) -> tuple[bool, str]:
    """入库前完整过滤（§7.2 三条规则 + 薪资下限）。jd_text 可为空串。"""
    title = job.get("title") or ""
    location = job.get("location") or ""

    # 1. 职能方向：标题必须匹配；AI Native 等领域词不能让工程标题通过
    if _hit_any(title, prefs.get("keywords_exclude") or []) or _hit_any(
        jd_text, prefs.get("keywords_exclude") or []
    ):
        return False, "命中排除关键词"
    configured_roles = prefs.get("roles") or []
    roles = [keyword for role in configured_roles for keyword in ROLE_TITLE_SYNONYMS.get(role, [role])]
    functional_roles = [role for role in roles if role.lower() not in DOMAIN_ONLY_ROLES]
    roles_hit = _hit_any(title, roles)
    engineering_title = _hit_any(title, NON_TARGET_TITLE_KEYWORDS)
    include_hit = _hit_any(title, prefs.get("keywords_include") or [])
    if engineering_title and not _hit_any(title, functional_roles):
        return False, "职能方向不匹配（工程类标题）"
    if not (roles_hit or include_hit or (not roles and not prefs.get("keywords_include"))):
        return False, "职能方向不匹配"

    # 2. 城市/远程
    if not location_match(location, title, prefs.get("locations") or []):
        return False, "城市不匹配"

    # 2.5 薪资下限（§9.2 验收口径）
    salary_min_pref = prefs.get("salary_min") or prefs.get("salaryMin")
    salary_max = job.get("salary_max")
    if salary_min_pref and salary_max and salary_max < salary_min_pref:
        return False, "薪资上限低于偏好下限"

    # 3. 经验年限：取岗位的最低经验要求，与「我的工作经验年限」比较；提取不到则放行（不误杀）
    # 优先使用列表页结构化字段（与 API 持久化的 minExperienceYears 同源），JD 文本兜底
    exp_years = prefs.get("experience_min")
    if exp_years is not None:
        years = structured_min_years(job)
        if years is None:
            # 结构化字段为空，或非空但是未识别格式时，才用 JD 文本兜底
            years = extract_min_years(jd_text)
        if years is not None and years > exp_years:
            return False, f"经验要求至少 {years} 年，高于你的 {exp_years} 年"

    return True, ""


def _compact(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def is_no_experience_requirement(text: str) -> bool:
    """结构化经验字段本身是否明确「不限/无经验/应届」。"""
    compact = _compact(str(text or ""))
    if not compact:
        return False
    if compact in {"不限", "无经验", "无需经验", "应届", "应届生", "应届毕业生"}:
        return True
    return any(phrase in compact for phrase in STRUCTURED_NO_EXPERIENCE_PHRASES)


def structured_min_years(job: dict) -> int | None:
    """从列表页结构化经验字段提取最低年限。

    返回 0 表示明确不限/应届/无经验（调用方不得再回退扫描 JD 的「优先」条款）；
    返回 None 表示字段缺失或无法识别，需要 JD 兜底。
    """
    raw_years = job.get("require_work_years")
    if raw_years is None or str(raw_years).strip() == "":
        raw_years = job.get("_require_work_years")
    years_text = str(raw_years).strip() if raw_years is not None else ""
    if is_no_experience_requirement(years_text):
        return 0
    return extract_min_years(years_text)


def extract_min_years(text: str) -> int | None:
    """提取岗位最低经验要求：

    - 「3-5年」取 3（要求 0≤X≤Y≤40）；「3年以上/3年及以上/3年或以上」取 3；
    - 只认 1–2 位、0–40 的数字，避免把「2020-2023年」这类年份区间当成经验；
    - 按中英文标点/换行分句，含「优先/加分/更佳/preferred/prefer/plus」的整句跳过；
    - 明确「经验不限/无经验要求」等短语直接返回 None；多个命中取最大下限。
    """
    if not text:
        return None
    compact = _compact(str(text))
    if any(phrase in compact for phrase in JD_NO_EXPERIENCE_PHRASES):
        return None
    best: int | None = None
    for clause in _CLAUSE_SPLIT.split(str(text)):
        if not clause.strip() or _PREFERRED_CLAUSE.search(clause):
            continue
        for m in _RANGE_YEARS.finditer(clause):
            low, high = int(m.group(1)), int(m.group(2))
            if low > 40 or high > 40 or low > high:
                continue
            best = low if best is None else max(best, low)
        for m in _MIN_YEARS.finditer(clause):
            value = int(m.group(1))
            if value > 40:
                continue
            best = value if best is None else max(best, value)
    return best
