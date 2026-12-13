import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = os.environ.get("DEMO_BASE_URL", "http://127.0.0.1:49273")
CAREER = {"configVersion": 2, "mode": "career", "modules": {"jobs": True, "materials": True, "inspirations": True, "questions": True, "ai-settings": True}, "defaultHome": "/jobs", "startup": "restore"}
DEMO_STORAGE = "nextcareer.public-demo.v1"
LEGACY_SEED = json.loads((Path(__file__).resolve().parents[1] / "src/demo/seed-v1.json").read_text())
COLLECTION_TITLE = "AI Native 产品经理（模拟采集）"
coverage = []


def read_demo_assets(page):
    return page.evaluate("""async () => {
        const paths = ['materials', 'inspirations', 'questions', 'jobs', 'preferences'];
        const entries = await Promise.all(paths.map(async path => [path, await (await fetch('/api/' + path)).json()]));
        return Object.fromEntries(entries);
    }""")


def check_job_toolbar(page):
    settings = page.get_by_role("button", name="推荐设置", exact=True).bounding_box()
    collect = page.get_by_role("button", name="获取最新岗位", exact=True).bounding_box()
    search = page.get_by_role("textbox", name="搜索岗位").bounding_box()
    assert settings and collect and search
    assert abs(settings["y"] - collect["y"]) <= 1 and settings["x"] + settings["width"] <= collect["x"]
    assert search["y"] >= collect["y"] + collect["height"]
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    context = browser.new_context(viewport={"width": 1440, "height": 950}, accept_downloads=True)
    page = context.new_page()
    errors = []
    requests = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: requests.append(request.url))

    page.goto(f"{BASE}/", wait_until="networkidle")
    assert page.url.endswith("/inspirations")
    rail = page.locator(".strata-rail")
    assert [rail.get_by_role("link").nth(i).inner_text() for i in range(3)] == ["项目库", "灵感库", "历史对话"]
    rail.get_by_role("button", name="设置", exact=True).click()
    settings = page.get_by_role("dialog", name="设置")
    assert settings.get_by_text("资产沉淀视图：项目库、灵感库、历史对话", exact=True).count() == 1
    assert settings.get_by_text("飞书", exact=False).count() == 0
    settings.get_by_role("button", name="求职准备", exact=False).click()
    page.keyboard.press("Escape")
    assert [rail.get_by_role("link").nth(i).inner_text() for i in range(5)] == ["项目库", "灵感库", "问题库", "历史对话", "岗位流"]
    assert page.locator("header").get_by_text("公开 Demo · 虚构数据", exact=False).count() == 1
    coverage.append("settings entry, work presets, ordered navigation and no Feishu")

    assets = read_demo_assets(page)
    assert len(assets["materials"]) == len(assets["inspirations"]) == 6
    material_ids = {item["id"] for item in assets["materials"]}
    assert len(assets["questions"]) == 4
    assert all(item["answerDraft"] and item["linkedMaterialId"] in material_ids for item in assets["questions"])
    assert sorted(job["status"] for job in assets["jobs"]) == ["applied", "interested"] + ["new"] * 6 + ["pass"]
    page.goto(f"{BASE}/materials", wait_until="networkidle")
    page.get_by_role("button", name="查看故事：搭建多模型任务评测框架", exact=True).click()
    for name in ("任务评测表.xlsx", "失败样例复盘.pdf"):
        with page.expect_download() as download_info:
            page.get_by_role("button", name=f"下载 {name}", exact=True).click()
        download = download_info.value
        assert download.suggested_filename == name
        source = "tasks.xlsx" if name.endswith(".xlsx") else "review.pdf"
        assert Path(download.path()).read_bytes() == (Path(__file__).resolve().parents[1] / "src/demo" / source).read_bytes()
    coverage.append("seed counts, question links and both attachment downloads")

    page.goto(f"{BASE}/preferences", wait_until="networkidle")
    assert "pref=open" in page.url
    drawer = page.get_by_role("dialog", name="推荐设置")
    drawer.wait_for()
    drawer.get_by_text("岗位来源", exact=True).click()
    assert drawer.get_by_text("collector/config.local.yaml", exact=False).count() == 1
    assert drawer.get_by_text("公开版仅从猎聘获取岗位", exact=False).count() == 1
    assert drawer.get_by_text("max_pages_per_keyword", exact=False).count() >= 1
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
    check_job_toolbar(page)
    page.get_by_role("button", name="获取最新岗位", exact=True).click()
    page.get_by_text("模拟采集完成，新增 1 个岗位", exact=False).wait_for()
    page.get_by_text(COLLECTION_TITLE, exact=True).wait_for()
    page.get_by_role("button", name="获取最新岗位", exact=True).click()
    page.get_by_text("模拟采集完成，没有新增岗位", exact=False).wait_for()
    coverage.append("demo collection, list refresh and stable duplicate result")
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
    assert page.url.endswith("/ai-settings")
    page.get_by_text("fake-provider / fake-demo-model", exact=True).first.wait_for()
    coverage.append("conversation history with fake provider")

    rail.get_by_role("button", name="设置", exact=True).click()
    settings = page.get_by_role("dialog", name="设置")
    settings.get_by_role("button", name="个人空间", exact=False).click()
    page.keyboard.press("Escape")
    assert rail.get_by_role("link", name="岗位流", exact=True).count() == 0
    assert rail.get_by_role("link", name="历史对话", exact=True).count() == 1
    page.goto(f"{BASE}/jobs", wait_until="networkidle")
    assert page.url.endswith("/materials")
    page.goto(f"{BASE}/", wait_until="networkidle")
    assert page.url.endswith("/materials")
    coverage.append("module visibility, hidden route and startup fallback")

    rail.get_by_role("button", name="设置", exact=True).click()
    settings = page.get_by_role("dialog", name="设置")
    settings.get_by_label("项目库", exact=True).uncheck()
    page.keyboard.press("Escape")
    page.get_by_role("button", name="调整上下文", exact=True).click()
    context_dialog = page.get_by_role("dialog", name="本次上下文")
    context_dialog.wait_for()
    assert context_dialog.get_by_text("素材故事", exact=True).count() == 0
    context_dialog.get_by_role("button", name="关闭", exact=True).click()
    coverage.append("AI context follows module visibility")

    rail.get_by_role("button", name="设置", exact=True).click()
    settings = page.get_by_role("dialog", name="设置")
    settings.get_by_role("button", name="恢复默认", exact=True).click()
    settings.get_by_role("button", name="数据管理", exact=True).click()
    with page.expect_download() as download_info:
        settings.get_by_role("button", name="导出 JSON", exact=True).click()
    download = download_info.value
    assert download.suggested_filename.startswith("strata-export-")
    data = json.loads(Path(download.path()).read_text())
    assert set(data["data"]) == {"jobs", "feedback_events", "preferences", "materials", "interview_questions", "inspirations", "conversations", "resume_strategy_reports"}
    assert "model_usage_requests" not in data["data"]
    settings.get_by_role("button", name="AI 设置", exact=True).click()
    assert settings.get_by_text("fake-provider", exact=True).count() == 1
    settings.get_by_role("button", name="关于", exact=True).click()
    assert settings.get_by_text("长期职业资产积累与管理工作台", exact=True).count() == 1
    page.keyboard.press("Escape")
    coverage.append("settings groups, fictional JSON export, read-only AI and about")

    migration = browser.new_context(viewport={"width": 1280, "height": 900})
    migration.add_init_script("localStorage.setItem('nextcareer.workbench.v1', JSON.stringify({mode:'daily',modules:{jobs:true,materials:true,inspirations:true,questions:true,'ai-settings':true},defaultHome:'/materials',startup:'restore'}))")
    old = migration.new_page()
    old.goto(f"{BASE}/", wait_until="networkidle")
    assert old.url.endswith("/inspirations")
    migrated = json.loads(old.evaluate("localStorage.getItem('nextcareer.workbench.v1')"))
    assert migrated["configVersion"] == 2 and migrated["modules"]["jobs"] is False and migrated["modules"]["questions"] is False
    coverage.append("legacy workbench JSON resets to configVersion 2")

    state = json.loads(page.evaluate("localStorage.getItem('nextcareer.public-demo.v1')"))
    assert state["preferences"]["id"] == "10000000-0000-4000-8000-000000000201"
    assert all(job["source"] == "demo" for job in state["jobs"])
    assert all(conversation["provider"] == "fake-provider" for conversation in state["conversations"])
    page.get_by_role("button", name="重置", exact=True).click()
    page.wait_for_load_state("networkidle")
    restored = json.loads(page.evaluate("localStorage.getItem('nextcareer.public-demo.v1')"))
    assert "验收关键词" not in restored["preferences"]["keywordsInclude"]
    coverage.append("only fictional local state and reset")

    legacy = browser.new_context()
    legacy_seed = json.loads(json.dumps(LEGACY_SEED))
    legacy_seed["inspirations"][0]["title"] = "用户修改过的灵感"
    legacy_seed["inspirations"][0]["version"] = 2
    legacy_seed["questions"].pop(1)
    legacy_seed["preferences"]["keywordsInclude"].append("用户自定义偏好")
    legacy_seed["materials"][1]["title"] = "用户修改过的项目故事"
    legacy_seed["jobs"][0]["status"] = "interested"
    legacy.add_init_script(f"if (!localStorage.getItem('{DEMO_STORAGE}')) localStorage.setItem('{DEMO_STORAGE}', {json.dumps(json.dumps(legacy_seed))})")
    old_demo = legacy.new_page()
    old_demo.goto(f"{BASE}/materials", wait_until="networkidle")
    upgraded = read_demo_assets(old_demo)
    assert len(upgraded["materials"]) == len(upgraded["inspirations"]) == 6
    assert len(upgraded["questions"]) == 3
    assert upgraded["materials"][0]["project"] == "智能助手质量评测"
    assert len(upgraded["materials"][0]["attachments"]) == 2
    assert any(item["title"] == "用户修改过的项目故事" for item in upgraded["materials"])
    assert any(item["title"] == "用户修改过的灵感" and item["version"] == 2 for item in upgraded["inspirations"])
    assert any(job["status"] == "interested" and job["id"] == legacy_seed["jobs"][0]["id"] for job in upgraded["jobs"])
    assert "用户自定义偏好" in upgraded["preferences"]["keywordsInclude"]
    old_demo.evaluate("fetch('/api/collection/runs', {method:'POST'})")
    old_demo.reload(wait_until="networkidle")
    assert old_demo.evaluate(f"JSON.parse(localStorage.getItem('{DEMO_STORAGE}')).seedVersion") == 2
    assert read_demo_assets(old_demo)["questions"] == upgraded["questions"]
    coverage.append("legacy seed upgrade preserves edits, feedback and deletions across reload")
    legacy.close()

    mobile = browser.new_context(viewport={"width": 390, "height": 844})
    mobile.add_init_script(f"localStorage.setItem('nextcareer.workbench.v1', JSON.stringify({json.dumps(CAREER)}))")
    m = mobile.new_page()
    m.goto(f"{BASE}/jobs", wait_until="networkidle")
    mobile_nav = m.locator("nav").nth(1)
    assert [mobile_nav.get_by_role("link").nth(i).inner_text() for i in range(4)] == ["项目库", "问题库", "历史对话", "岗位流"]
    assert m.get_by_role("button", name="设置", exact=True).count() == 1
    assert m.get_by_role("complementary", name="岗位详情").count() == 0
    m.get_by_role("button", name="展开详情", exact=True).first.click()
    assert m.get_by_role("button", name="收起详情", exact=True).count() == 1
    assert m.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    for width in (320, 768, 1024, 1280):
        m.set_viewport_size({"width": width, "height": 950})
        m.reload(wait_until="networkidle")
        check_job_toolbar(m)
        if width < 1024:
            m.get_by_role("button", name="AI 助手", exact=True).click()
            m.get_by_role("button", name="返回", exact=True).click()
        else:
            m.get_by_role("button", name="收起 AI 助手面板", exact=True).click()
            m.get_by_role("button", name="查看岗位：AI 产品经理（Agent 评测）", exact=True).click()
            m.get_by_role("complementary", name="岗位详情").wait_for()
        check_job_toolbar(m)
    coverage.append("mobile settings, navigation, inline details and no overflow")

    assert not errors, errors
    assert not [url for url in requests if "/api/" in url], requests
    browser.close()
print(json.dumps({"ok": True, "coverage": coverage, "apiNetworkRequests": 0}, ensure_ascii=False))
