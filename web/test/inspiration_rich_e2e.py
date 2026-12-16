import json
import os
import urllib.request
import uuid
from playwright.sync_api import sync_playwright

DEMO = os.environ.get("E2E_DEMO_MODE") == "1"
BASE = os.environ.get("E2E_BASE_URL", "http://127.0.0.1:4187")
API = os.environ.get("E2E_API_BASE", "http://127.0.0.1:3001/api")
TITLE = f"富文本真实验收-{uuid.uuid4()}"
PROJECT_TITLE = f"简化表单验收-{uuid.uuid4()}"
FACET = f"方向-{uuid.uuid4()}"
inspiration_id = None
material_id = None
current_page = None


def api(path, method="GET"):
    if DEMO:
        return current_page.evaluate("""async ({path, method}) => {
          const response = await fetch('/api' + path, {method})
          return response.json()
        }""", {"path": path, "method": method})
    request = urllib.request.Request(f"{API}{path}", method=method)
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def paste(page, html, text):
    page.evaluate("""({html, text}) => {
      const transfer = new DataTransfer()
      transfer.setData('text/html', html)
      transfer.setData('text/plain', text)
      const event = new ClipboardEvent('paste', {clipboardData: transfer, bubbles: true, cancelable: true})
      const target = [...document.querySelectorAll('.inspiration-rich-text')].find((element) => element.offsetParent !== null)
      target.dispatchEvent(event)
    }""", {"html": html, "text": text})


try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        current_page = page
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(f"{BASE}/inspirations", wait_until="networkidle")
        page.get_by_role("button", name="新建灵感", exact=True).click()
        page.get_by_role("textbox", name="灵感标题").fill(TITLE)
        paste(page, "", "| 方案 | 指标 |\n|:---|---:|\n| **模板** | 耗时 |")
        page.locator(".inspiration-rich-text:visible th").filter(has_text="方案").wait_for()
        assert page.locator(".inspiration-rich-text:visible strong").filter(has_text="模板").count() == 1
        paste(page, '<table><thead><tr><th>应用场景</th><th>结果</th></tr></thead><tbody><tr><td>日常复盘</td><td>可追溯</td></tr></tbody></table>', "应用场景\t结果\n日常复盘\t可追溯")
        page.locator(".inspiration-rich-text:visible th").filter(has_text="应用场景").wait_for()
        page.get_by_role("button", name="无序列表", exact=True).click()
        page.keyboard.type("第一项")
        assert page.locator(".inspiration-rich-text:visible ul li").filter(has_text="第一项").count() == 1
        page.get_by_role("button", name="有序列表", exact=True).click()
        page.keyboard.type("第二项")
        assert page.locator(".inspiration-rich-text:visible ol li").filter(has_text="第二项").count() == 1
        with page.expect_file_chooser() as file_chooser:
            page.get_by_role("button", name="上传图片", exact=True).click()
        file_chooser.value.set_files({"name": "验收.png", "mimeType": "image/png", "buffer": bytes([0x89, 0x50, 0x4E, 0x47])})
        image = page.locator(".inspiration-rich-text:visible img")
        image.wait_for()
        src = image.get_attribute("src")
        assert src and "/api/inspirations/" in src and "/assets/" in src
        page.get_by_role("button", name="图片宽度 75%", exact=True).click()
        assert image.get_attribute("data-width") == "75"
        if DEMO:
            image_data = current_page.evaluate("(url) => fetch(url).then(response => response.arrayBuffer()).then(buffer => [...new Uint8Array(buffer)])", src)
            assert image_data == [0x89, 0x50, 0x4E, 0x47]
        else:
            with urllib.request.urlopen(f"http://127.0.0.1:3001{src}", timeout=15) as response:
                assert response.read() == bytes([0x89, 0x50, 0x4E, 0x47])
        page.locator('span:visible').filter(has_text='已自动保存').wait_for(timeout=15000)
        page.reload(wait_until="networkidle")
        assert page.locator(".inspiration-rich-text:visible th").filter(has_text="方案").count() == 1
        assert page.locator(".inspiration-rich-text:visible img").count() == 1
        rows = api("/inspirations")
        inspiration_id = next(item["id"] for item in rows if item["title"] == TITLE)
        content = next(item for item in rows if item["id"] == inspiration_id)["content"]
        assert any(node.get("type") == "table" for node in content["content"])
        assert '"orderedList"' in json.dumps(content, ensure_ascii=False)
        assert not errors, errors

        page.goto(f"{BASE}/materials", wait_until="networkidle")
        page.get_by_role("button", name="新建项目", exact=True).click()
        assert page.get_by_text("系列名称", exact=True).count() == 0
        page.get_by_role("textbox", name="项目标题 *").fill(PROJECT_TITLE)
        page.locator("#m-facets").fill(FACET)
        page.locator("#m-facets").press("Enter")
        page.get_by_text(FACET, exact=True).wait_for()
        page.get_by_role("button", name="保存项目", exact=True).click()
        page.get_by_role("dialog").wait_for(state="hidden", timeout=15000)
        materials = api("/materials")
        saved = next(item for item in materials if item["title"] == PROJECT_TITLE)
        material_id = saved["id"]
        assert saved["project"] == PROJECT_TITLE
        assert saved["facets"] == [FACET]
        page.get_by_role("button", name=f"查看项目：{PROJECT_TITLE}", exact=True).click()
        page.get_by_role("button", name="编辑项目", exact=True).click()
        assert page.get_by_text("系列名称", exact=True).count() == 0
        assert page.get_by_role("textbox", name="项目标题 *").input_value() == PROJECT_TITLE
        browser.close()
    print(json.dumps({"ok": True, "coverage": ["markdown table", "Word HTML table", "bullet and ordered lists", "real image upload/download", "autosave and reload", "project title fallback", "facet persistence", "advanced fields collapsed"]}, ensure_ascii=False))
finally:
    if not DEMO and inspiration_id:
        api(f"/inspirations/{inspiration_id}", "DELETE")
    if not DEMO and material_id:
        api(f"/materials/{material_id}", "DELETE")
