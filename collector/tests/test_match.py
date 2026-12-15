import unittest

from collector.src.match import extract_min_years, location_match, match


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

    def test_location_uses_current_preferences(self):
        self.assertTrue(location_match("深圳、杭州", "岗位", PREFS["locations"]))
        self.assertFalse(location_match("深圳、北京", "岗位", PREFS["locations"]))
        self.assertTrue(location_match("上海/深圳", "岗位", PREFS["locations"]))
        self.assertFalse(location_match("US - Remote", "Account Executive", PREFS["locations"]))
        self.assertTrue(location_match("中国 - Remote", "数据分析师", PREFS["locations"]))


if __name__ == "__main__":
    unittest.main()
