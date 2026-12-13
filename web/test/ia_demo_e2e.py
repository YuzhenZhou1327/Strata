import json
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:49273"
coverage = []
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    context = browser.new_context(viewport={"width": 1440, "height": 950})
    page = context.new_page()
    errors = []
    requests = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: requests.append(request.url))

    page.goto(f"{BASE}/", wait_until="networkidle")
    assert page.url.endswith("/inspirations")
    rail = page.locator(".strata-rail")
    assert [rail.get_by_role("link").nth(i).inner_text() for i in range(5)] == ["项目库", "灵感库", "问题库", "历史对话", "岗位流"]
    assert page.locator("header").get_by_text("公开 Demo · 虚构数据", exact=False).count() == 1
    assert page.get_by_role("button", name="设置", exact=True).count() == 0
    coverage.append("demo home, ordered navigation and no global settings UI")

    page.goto(f"{BASE}/preferences", wait_until="networkidle")
    assert "pref=open" in page.url
    drawer = page.get_by_role("dialog", name="推荐设置")
    drawer.wait_for()
    drawer.get_by_role("button", name="北京", exact=True).click()
    include = drawer.locator("input[placeholder='回车添加']").first
    include.fill("验收关键词")
    include.press("Enter")
    include.fill("验收关键词")
    include.press("Enter")
    assert drawer.get_by_text("验收关键词", exact=True).count() == 1
    drawer.get_by_role("button", name="关闭", exact=True).click()
    page.get_by_role("alertdialog").wait_for()
    page.get_by_role("button", name="继续编辑", exact=True).click()
    drawer.get_by_role("button", name="保存偏好", exact=True).click()
    drawer.get_by_role("button", name="已保存", exact=True).wait_for()
    drawer.get_by_role("button", name="关闭", exact=True).click()
    coverage.append("preference redirect, chips, dirty close and local save")

    page.goto(f"{BASE}/jobs?focus=10000000-0000-4000-8000-000000000002", wait_until="networkidle")
    details = page.get_by_role("complementary", name="岗位详情")
    details.wait_for()
    assert details.get_by_text("数据产品经理（指标体系）", exact=True).count() == 1
    details.get_by_role("button", name="关闭详情", exact=True).click()
    page.goto(f"{BASE}/jobs", wait_until="networkidle")
    for label in ["推荐岗位", "感兴趣", "已投递", "不合适"]:
        assert page.get_by_role("tab", name=label, exact=False).count() == 1
    search = page.get_by_role("textbox", name="搜索岗位")
    search.fill("北辰")
    assert page.get_by_text("AI 产品经理（Agent 评测）", exact=True).count() == 1
    assert page.get_by_text("商业分析师（增长方向）", exact=True).count() == 0
    search.fill("")
    page.get_by_text("AI 产品经理（Agent 评测）", exact=True).click()
    details = page.get_by_role("complementary", name="岗位详情")
    details.get_by_role("button", name="感兴趣", exact=True).click()
    page.get_by_role("dialog").get_by_role("button", name="确认", exact=True).click()
    page.get_by_role("dialog").wait_for(state="hidden")
    assert page.get_by_text("AI 产品经理（Agent 评测）", exact=True).count() == 2
    page.reload(wait_until="networkidle")
    assert page.get_by_text("AI 产品经理（Agent 评测）", exact=True).count() == 0
    coverage.append("job tabs, filters, deep link, feedback and persistence")

    page.get_by_role("tab", name="感兴趣", exact=False).click()
    page.get_by_label("时间筛选", exact=True).click()
    page.get_by_role("option", name="近 7 天", exact=True).click()
    page.get_by_text("当前筛选条件下没有匹配岗位", exact=True).wait_for()
    assert page.get_by_role("button", name="清除筛选 ×", exact=True).count() == 1
    page.get_by_role("button", name="清除筛选", exact=True).click()
    page.get_by_text("数据产品经理（指标体系）", exact=True).wait_for()
    coverage.append("active filter indicator and empty-state recovery")

    page.get_by_role("button", name="调整上下文", exact=True).click()
    context_dialog = page.get_by_role("dialog", name="本次上下文")
    context_dialog.wait_for()
    assert context_dialog.get_by_text("素材故事", exact=True).count() == 1
    assert context_dialog.get_by_text("求职偏好", exact=True).count() == 1
    context_dialog.get_by_role("button", name="关闭", exact=True).click()
    composer = page.get_by_placeholder("输入问题…")
    composer.fill("请整理这段虚构经历")
    page.get_by_role("button", name="发送", exact=True).click()
    page.get_by_text("虚构 AI 回复：你提到了", exact=False).last.wait_for()
    coverage.append("full AI context and browser-only fake streaming")

    page.goto(f"{BASE}/history", wait_until="networkidle")
    page.get_by_text("fake-provider / fake-demo-model", exact=True).first.wait_for()
    coverage.append("conversation history with fake provider")

    state = json.loads(page.evaluate("localStorage.getItem('nextcareer.public-demo.v1')"))
    assert state["preferences"]["id"] == "10000000-0000-4000-8000-000000000201"
    assert "pushEnabled" not in state["preferences"]
    assert all(job["source"] == "demo" for job in state["jobs"])
    assert all(conversation["provider"] == "fake-provider" for conversation in state["conversations"])
    page.get_by_role("button", name="重置", exact=True).click()
    page.wait_for_load_state("networkidle")
    restored = json.loads(page.evaluate("localStorage.getItem('nextcareer.public-demo.v1')"))
    assert "验收关键词" not in restored["preferences"]["keywordsInclude"]
    coverage.append("only fictional local state and reset")

    mobile = browser.new_context(viewport={"width": 390, "height": 844})
    m = mobile.new_page()
    m.goto(f"{BASE}/jobs", wait_until="networkidle")
    mobile_nav = m.locator("nav").nth(1)
    assert [mobile_nav.get_by_role("link").nth(i).inner_text() for i in range(4)] == ["项目库", "问题库", "历史对话", "岗位流"]
    assert m.get_by_role("button", name="设置", exact=True).count() == 0
    assert m.get_by_role("complementary", name="岗位详情").count() == 0
    m.get_by_role("button", name="展开详情", exact=True).first.click()
    assert m.get_by_role("button", name="收起详情", exact=True).count() == 1
    assert m.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    coverage.append("mobile navigation, inline details and no overflow")

    assert not errors, errors
    assert not [url for url in requests if "/api/" in url], requests
    browser.close()
print(json.dumps({"ok": True, "coverage": coverage, "apiNetworkRequests": 0}, ensure_ascii=False))
