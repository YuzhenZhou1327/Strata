import unittest

from collector.src.match import extract_min_years, location_match, match, normalize_prefs


PREFS = {
    "roles": ["产品经理", "数据分析师"],
    "locations": ["上海", "杭州", "远程"],
    "salary_min": 25000,
    "experience_min": None,
    "keywords_include": ["AI", "大模型", "Agent"],
    "keywords_exclude": ["销售", "外包"],
}


class MatchTest(unittest.TestCase):
    def test_engineering_title_cannot_pass_only_from_jd_keywords(self):
        job = {"title": "大模型算法工程师", "location": "上海", "salary_max": 50000}
        ok, reason = match(job, PREFS, "负责 AI 和大模型研究")
        self.assertFalse(ok)
        self.assertEqual(reason, "职能方向不匹配（工程类标题）")

    def test_ai_native_and_jd_do_not_rescue_non_target_titles(self):
        prefs = {**PREFS, "roles": [*PREFS["roles"], "AI原生"]}
        for title in ["AI原生开发工程师", "游戏引擎开发工程师-AI原生方向", "UE客户端专家"]:
            with self.subTest(title=title):
                ok, _ = match({"title": title, "location": "上海", "salary_max": 50000}, prefs, "负责 AI 产品")
                self.assertFalse(ok)
        ok, _ = match({"title": "Account Executive, Commercial", "location": "上海", "salary_max": 50000}, PREFS, "负责 AI 产品数据分析")
        self.assertFalse(ok)

    def test_target_role_titles_are_preserved(self):
        for title in ["数据分析师（算法方向）", "AI 产品经理", "商业数据分析师", "Data Analyst", "数据分析（内容生态）", "资深平台产品"]:
            with self.subTest(title=title):
                ok, _ = match({"title": title, "location": "上海", "salary_max": 50000}, PREFS, "负责 AI 分析")
                self.assertTrue(ok)

    def test_experience_filter_uses_job_minimum_requirement(self):
        prefs = {**PREFS, "experience_min": 3}
        job = {"title": "AI 产品经理", "location": "上海", "salary_max": 50000}
        ok, _ = match(job, prefs, "任职要求：3-5年工作经验")
        self.assertTrue(ok)
        ok, reason = match(job, prefs, "任职要求：5年以上工作经验")
        self.assertFalse(ok)
        self.assertIn("至少 5 年", reason)
        ok, _ = match(job, prefs, "任职要求：3-5年工作经验，1年以上团队管理经验优先")
        self.assertTrue(ok)
        ok, _ = match({**job, "_require_work_years": "3-5年"}, prefs, "任职要求：5年以上工作经验")
        self.assertTrue(ok)
        ok, _ = match(job, prefs, "任职要求：经验不限")
        self.assertTrue(ok)
        ok, _ = match(job, {**PREFS, "experience_min": 0}, "任职要求：1-3年工作经验")
        self.assertFalse(ok)

    def test_extract_min_years(self):
        self.assertEqual(extract_min_years("3-5年"), 3)
        self.assertEqual(extract_min_years("5年以上"), 5)
        self.assertEqual(extract_min_years("3-5年，1年以上团队管理经验优先"), 3)
        self.assertIsNone(extract_min_years("经验不限"))

    def test_extract_min_years_rejects_year_ranges_and_preferred_clauses(self):
        self.assertIsNone(extract_min_years("2020-2023年 在某公司任职"))
        self.assertIsNone(extract_min_years("2018年至2022年，负责相关项目"))
        self.assertIsNone(extract_min_years("任职要求：3年以上相关经验者优先"))
        self.assertIsNone(extract_min_years("3年以上相关经验者优先；5年以上加分"))
        self.assertIsNone(extract_min_years("Preferred: 5年以上"))
        self.assertIsNone(extract_min_years("5-3年"))
        self.assertIsNone(extract_min_years("41年以上"))
        self.assertIsNone(extract_min_years("120年以上"))
        self.assertEqual(extract_min_years("3-5年工作经验，5年以上者优先"), 3)
        self.assertEqual(extract_min_years("3年及以上工作经验"), 3)
        self.assertEqual(extract_min_years("3年或以上"), 3)
        self.assertEqual(extract_min_years("需要1-3年经验。Preferred: 5年以上"), 1)
        self.assertEqual(extract_min_years("3-5年工作经验；5年以上更佳。1年以上团队管理经验"), 3)
        self.assertEqual(extract_min_years("40年以上"), 40)
        self.assertEqual(extract_min_years("0年以上"), 0)
        self.assertEqual(extract_min_years("0-1年"), 0)
        self.assertEqual(extract_min_years("学历不限，3年以上工作经验"), 3)
        self.assertIsNone(extract_min_years("经验不限，3年以上工作经验"))

    def test_structured_no_experience_skips_jd_and_zero_years_is_valid(self):
        prefs = {**PREFS, "experience_min": 3}
        job = {"title": "AI 产品经理", "location": "上海", "salary_max": 50000}
        for value in ["不限", "经验不限", "无经验", "无需经验", "应届", "应届毕业生"]:
            with self.subTest(structured=value):
                ok, _ = match({**job, "_require_work_years": value}, prefs, "任职要求：5年以上工作经验")
                self.assertTrue(ok)
        # 「学历不限」不是经验字段的无要求声明，仍应回退 JD
        ok, _ = match({**job, "_require_work_years": "学历不限"}, prefs, "任职要求：5年以上工作经验")
        self.assertFalse(ok)
        # 非空但未识别格式的结构化字段也回退 JD
        ok, _ = match({**job, "_require_work_years": "面议"}, prefs, "任职要求：5年以上工作经验")
        self.assertFalse(ok)
        ok, _ = match({**job, "_require_work_years": ""}, prefs, "任职要求：经验不限")
        self.assertTrue(ok)
        # 年份区间不能被当作经验要求
        ok, _ = match(job, prefs, "岗位职责：2020-2023年连续三年获得行业奖项")
        self.assertTrue(ok)
        zero = {**PREFS, "experience_min": 0}
        ok, _ = match({**job, "_require_work_years": "0-1年"}, zero, "")
        self.assertTrue(ok)
        ok, reason = match({**job, "_require_work_years": "1年及以上"}, zero, "")
        self.assertFalse(ok)
        self.assertIn("至少 1 年", reason)

    def test_numeric_city_code_in_preferences_matches_city_name(self):
        self.assertTrue(location_match("深圳·南山", "AI 产品经理", ["050090"]))
        self.assertFalse(location_match("上海·浦东", "AI 产品经理", ["050090"]))
        self.assertFalse(location_match("上海", "AI 产品经理", ["999999"]))
        prefs = normalize_prefs({
            "roles": ["产品经理"],
            "locations": ["050090"],
            "salaryMin": None,
            "experienceMin": None,
            "keywordsInclude": [],
            "keywordsExclude": [],
        })
        self.assertEqual(prefs["locations"], ["深圳"])
        ok, _ = match({"title": "AI 产品经理", "location": "深圳", "salary_max": 50000}, prefs, "")
        self.assertTrue(ok)
        ok, _ = match({"title": "AI 产品经理", "location": "上海", "salary_max": 50000}, prefs, "")
        self.assertFalse(ok)

    def test_location_uses_current_preferences(self):
        self.assertTrue(location_match("深圳、杭州", "岗位", PREFS["locations"]))
        self.assertFalse(location_match("深圳、北京", "岗位", PREFS["locations"]))
        self.assertTrue(location_match("上海/深圳", "岗位", PREFS["locations"]))
        self.assertFalse(location_match("US - Remote", "Account Executive", PREFS["locations"]))
        self.assertTrue(location_match("中国 - Remote", "数据分析师", PREFS["locations"]))


if __name__ == "__main__":
    unittest.main()
