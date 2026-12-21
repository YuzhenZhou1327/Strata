"""搜索词与入库载荷构造：猎聘与 BOSS 两个来源共用的纯函数。"""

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
    from .match import structured_min_years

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
