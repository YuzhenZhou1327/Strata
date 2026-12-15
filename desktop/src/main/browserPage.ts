// Strata 内置浏览器：带地址栏/前进后退/复制/系统浏览器入口的窗口页面。
// 页面本身通过 app:// 协议由主进程直接返回（app://strata/__strata_browser__?url=...），
// 远程网页放在 <webview> 里（独立 persist:strata-browser 会话，登录态与主界面隔离）。
export const BROWSER_ROUTE = '/__strata_browser__'

export const BROWSER_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Strata 内置浏览器</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: #0b0d12; color: #e5e7eb; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
  header { display: flex; align-items: center; gap: 6px; padding: 6px 8px; background: #141821; border-bottom: 1px solid #2a3140; flex: none; }
  button { appearance: none; border: 1px solid #2f3747; background: #1c2230; color: inherit; border-radius: 6px; height: 30px; min-width: 34px; padding: 0 8px; cursor: pointer; font-size: 13px; white-space: nowrap; }
  button:hover:not(:disabled) { background: #253047; }
  button:disabled { opacity: 0.4; cursor: default; }
  input#url { flex: 1; min-width: 120px; height: 30px; border: 1px solid #2f3747; background: #0f131b; color: #dbe4f0; border-radius: 6px; padding: 0 10px; font-size: 12px; outline: none; }
  input#url:focus { border-color: #4c7bd9; }
  .status { color: #8b95a7; font-size: 11px; min-width: 56px; text-align: center; white-space: nowrap; }
  webview { flex: 1; width: 100%; border: 0; background: #ffffff; }
</style>
</head>
<body>
<header>
  <button id="back" title="后退" disabled>←</button>
  <button id="forward" title="前进" disabled>→</button>
  <button id="reload" title="刷新">⟳</button>
  <input id="url" spellcheck="false" autocomplete="off" placeholder="输入网址后回车" />
  <button id="copy" title="复制链接">复制</button>
  <button id="external" title="在系统浏览器中打开">↗ 系统浏览器</button>
  <span class="status" id="status"></span>
</header>
<webview id="view" partition="persist:strata-browser" allowpopups></webview>
<script>
(function () {
  var view = document.getElementById('view')
  var urlInput = document.getElementById('url')
  var statusEl = document.getElementById('status')
  var back = document.getElementById('back')
  var forward = document.getElementById('forward')
  var reload = document.getElementById('reload')
  var copyBtn = document.getElementById('copy')
  var external = document.getElementById('external')

  var initial = new URLSearchParams(location.search).get('url') || ''
  if (initial) {
    urlInput.value = initial
    view.src = initial
  }

  function currentUrl() {
    try { return view.getURL() || urlInput.value } catch (e) { return urlInput.value }
  }
  function syncUrl(url) { if (url) urlInput.value = url }
  function updateNav() {
    try { back.disabled = !view.canGoBack(); forward.disabled = !view.canGoForward() } catch (e) {}
  }
  function normalize(input) {
    var value = String(input || '').trim()
    if (!value) return ''
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = 'https://' + value
    return /^(https?|mailto):/i.test(value) ? value : ''
  }
  function setTitle() {
    try {
      var t = view.getTitle()
      if (t) document.title = t + ' - Strata 内置浏览器'
    } catch (e) {}
  }

  view.addEventListener('did-start-loading', function () { statusEl.textContent = '加载中…' })
  view.addEventListener('did-stop-loading', function () { statusEl.textContent = ''; updateNav(); setTitle() })
  view.addEventListener('did-navigate', function (e) { syncUrl(e.url); updateNav(); setTitle() })
  view.addEventListener('did-navigate-in-page', function (e) { if (e.isMainFrame !== false) { syncUrl(e.url); updateNav() } })
  view.addEventListener('page-title-updated', setTitle)
  view.addEventListener('did-fail-load', function (e) {
    if (e.errorCode !== -3) statusEl.textContent = '加载失败：' + (e.errorDescription || e.errorCode)
  })

  back.addEventListener('click', function () { try { view.goBack() } catch (e) {} })
  forward.addEventListener('click', function () { try { view.goForward() } catch (e) {} })
  reload.addEventListener('click', function () { try { view.reload() } catch (e) {} })
  urlInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      var value = normalize(urlInput.value)
      if (value) view.loadURL(value)
    }
  })
  urlInput.addEventListener('focus', function () { urlInput.select() })
  copyBtn.addEventListener('click', function () {
    var text = currentUrl()
    if (!text || !navigator.clipboard) return
    navigator.clipboard.writeText(text).then(function () {
      copyBtn.textContent = '已复制'
      setTimeout(function () { copyBtn.textContent = '复制' }, 1200)
    }, function () {})
  })
  external.addEventListener('click', function () {
    var value = normalize(currentUrl())
    // 工具栏窗口的 setWindowOpenHandler 会把 http(s) 交给系统浏览器
    if (value) window.open(value, '_blank')
  })
})()
</script>
</body>
</html>`
