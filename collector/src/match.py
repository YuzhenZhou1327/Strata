"""三维度硬过滤（§7）：职能方向 / 城市远程 / 职级年限（+ 验收口径的薪资下限）。
全部满足才入库；第一版宁可漏、不可噪。
"""

import re
from datetime import date, timedelta

# 时效过滤（§9.3-3）：refreshTime 早于 120 天的岗位丢弃（pubTime 参数实测无效，必须客户端过滤）
MAX_POST_AGE_DAYS = 120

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
        "locations": p.get("locations") or [],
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
    for loc in locations:
        if loc and loc in location:
            return True
    # 偏好含「远程」时，只接受国内或未标注海外地区的远程岗位
    if "远程" in locations:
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
    # 结构化字段两种键名都读（require_work_years / _require_work_years），JD 文本兜底
    exp_years = prefs.get("experience_min")
    if exp_years is not None:
        years_text = job.get("require_work_years") or job.get("_require_work_years") or ""
        years = extract_min_years(years_text)
        if years is None:
            years = extract_min_years(jd_text)
        if years is not None and years > exp_years:
            return False, f"经验要求至少 {years} 年，高于你的 {exp_years} 年"

    return True, ""


def extract_min_years(text: str) -> int | None:
    """从文本提取岗位经验要求下限：「3-5年」→3、「5年以上」→5；多个命中取最大值（最保守的入门要求）。"""
    if not text:
        return None
    best: int | None = None
    for m in re.finditer(r"(\d+)\s*(?:-|~|—|–|到|至)\s*(\d+)\s*年", text):
        v = int(m.group(1))
        best = v if best is None else max(best, v)
    for m in re.finditer(r"(\d+)\s*年以上", text):
        v = int(m.group(1))
        best = v if best is None else max(best, v)
    return best
