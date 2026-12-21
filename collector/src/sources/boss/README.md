# BOSS 直聘数据源（`collector/src/sources/boss/`）

Strata 的第二数据源，适配自 [eatmoreduck/boss-zhipin-scraper](https://github.com/eatmoreduck/boss-zhipin-scraper)
（MIT，见同目录 `LICENSE`）。上游采用 **CDP 被动捕获**：附着到专用 Chromium 浏览器，旁听页面自身发出的
`/wapi/zpgeek/search/joblist.json` 响应（不注入 XHR），再逐条打开详情页渲染、提取 JD。

## 文件

| 文件 | 说明 |
| --- | --- |
| `__init__.py` | 导出 `run_boss_collection`、`setup_boss_login`、`boss_search_plan`、`map_boss_job`、`parse_salary` |
| `source.py` | 城市计划、薪资/岗位/经验映射、搜索→详情→match→入库编排、状态归类、`setup_boss_login` |
| `cdp.py` | vendored 上游适配层：CDP 会话、被动列表捕获、登录探测/等待、详情提取/校验、浏览器定位与归属核对、安全登录态复制 |
| `city_codes.py` | 内嵌 374 城码表（来自上游 `data/city_codes.json`，Python 模块，PyInstaller 无需外部数据文件） |
| `LICENSE` | 上游 MIT 许可与版权声明（Copyright (c) 2026 eatmoreduck） |

## 对外接口契约

```python
boss_search_plan(locations, fallback_cities) -> dict
# {"cities", "cityNames", "citySource": "preferences"|"config", "unmappedLocations"}

run_boss_collection(boss_cfg, prefs, keywords, keyword_fallback) -> dict
# {"source": {"name": "BOSS直聘", "kind": "boss", "status", "extracted", "error", "search"},
#  "search": {"keywords", "keywordFallback", "cities", "cityNames", "citySource", "unmappedLocations"},
#  "searched", "alreadyKnown", "inserted", "skipped", "updated",
#  "filtered", "filterReasons", "detailUsed", "detailCap", "rateLimited"}

setup_boss_login(browser="auto", timeout=270, copy_login_state=True, cdp_port=None) -> dict
# {"ok", "message", "browser": "edge"|"chrome"|None, "profileDir", "copiedLoginState"}
```

- `search` 与 `source.search` 是**完整 6 键**计划（与猎聘顶层 `search` 同形）；`boss_search_plan` 本身保持 4 键。
- `run_boss_collection`：`fetch_existing_job_urls()` 跳过已入库且有 JD 的 URL（计 `alreadyKnown`）→
  搜索（keywords × plan cities，`screen` 过滤、按稳定 `source_url` 去重）→ 详情（只抓前
  `detail_cap_per_run` 个候选）→ `match(job, prefs, jd_text)` → `ingest_jobs([to_ingest_payload(...)])`。
  预算外/未抓到详情/登录过期后的候选照常按空 JD 走 `match`（与猎聘预算耗尽一致，入库后下次补详情）。
- `searched` 是搜索返回的原始条目数；`filtered`/`filterReasons` 同时包含 `screen` 与 `match` 的过滤，
  以及缺标题/无法得到稳定详情 URL 的 `岗位信息不完整`；`extracted` 是 accepted 数量。
- `status` 取值：`success` / `empty` / `partial` / `failed` / `needs_login`；`ingest_jobs` 每个返回路径恰好
  调用一次（accepted 为空时传 `[]`，服务端不发请求）。
- `setup_boss_login` 的 `timeout` 是**整体墙钟时限**（默认 270s），期望内失败一律返回 `ok:false` + 可读中文
  `message`，不抛异常、不 kill 任何浏览器。`timeout=0` 会立即超时。

## 状态 / error 文案（前端按 `status` 展示，`error` 可读）

- `needs_login`：`BOSS 直聘需要登录或在浏览器中完成安全验证后重试（<detail>）`
  - 专用 profile 完全不存在且 CDP 未运行（从未 setup/登录）：不自动弹窗，detail 为
    “尚未完成 BOSS 直聘登录：请先在设置中打开 BOSS 登录窗口并登录 zhipin.com 后重试”；
  - 搜索/详情登录墙、code 31/37、安全验证：detail 形如 `BOSS 接口返回限制状态：code 31，...`、
    `未检测到可用登录态：...`、`抓取详情时登录态已过期：...`；
  - 触发 `needs_login` 后尽量把专用浏览器前台页面导航到 `https://www.zhipin.com/web/user/`，浏览器保持打开。
- `failed`：浏览器未找到、CDP 端口被其他浏览器/profile 占用（归属冲突）、CDP 启动/等待失败、
  全部搜索请求失败、无可用搜索城市等；`error` 为对应中文原因。
- `partial`：部分搜索请求失败、详情 CDP 异常、或详情限流（`rateLimited=true`）；已抓到的数据尽量入库。
- `empty`：搜索正常返回但无结果且无失败（`error=null`）。
- `success`：有搜索结果且无错误/无失败。

## 环境变量与路径

| 变量 | 用途 | 优先级 |
| --- | --- | --- |
| `STRATA_BOSS_PROFILE_DIR` | 专用 Chromium profile 目录 | 默认 `~/.strata/boss-profile`；桌面端注入 `<userData>/boss-profile` |
| `STRATA_BOSS_RESULT_DIR` | 搜索/详情中间快照目录（默认系统临时目录 `strata-boss-result`） | 不写 repo 或 `~/.boss-zhipin-scraper` |
| `STRATA_BOSS_CDP_PORT` | 专用浏览器 CDP 端口 | `run`：env > `boss.cfg.cdp_port` > 9222；`setup`：`cdp_port` 参数 > env > 9222 |

`run_boss_collection` 与 `setup_boss_login` 的归属核对都要求 `STRATA_BOSS_PROFILE_DIR` 指向实际启动的专用
profile（桌面端已注入；否则 `setup`/`run` 可能因 profile 不匹配报归属冲突，不会误用或关闭其他浏览器）。

## 权限与隐私

- `setup_boss_login(copy_login_state=True)` 仅在主浏览器未运行、专用 profile 尚无 BOSS 登录态、专用浏览器未运行时，
  才尝试复用主浏览器登录态；**不整库复制**：用 stdlib `sqlite3` 只保留 BOSS 相关域名
  （`zhipin.com` / `zhipin.cn` / `weizhipin.com` / `bosszhipin.com` 及其子域）的 cookie 行，删除其余站点，
  `wal_checkpoint` + `VACUUM` 重建并清掉 sidecar，只额外复制解密所需的 `Local State`；不复制密码/历史/书签。
  任一环节失败或无法确认就跳过复制，由用户在专用窗口登录。
- 登录窗口始终使用专用 profile（`--user-data-dir`），不会启动/操作用户日常浏览器窗口；不采集上传账号密码。
- `open_login_page`/`wait_for_login` 只在专用浏览器中打开 `zhipin.com`。

## 已知限制（请向用户说明）

1. **120 天时效过滤对 BOSS 不生效**：BOSS joblist 接口当前不返回发布时间/刷新时间字段（`posted_at=None`），
   上游实测确认；代码不编造时间，`screen` 在 `posted_at` 为空时放行。若未来接口带 `lastModifyTime` 等字段，
   `extract_posted_at` 会自动映射并恢复过滤。
2. **必须登录**：搜索接口未登录返回空薪资/风控；详情页需登录才能看完整 JD。未登录或登录过期统一 `needs_login`。
3. **风控风险来自上游方案**：被动捕获不注入 XHR，但仍有翻页 12–22s、详情 10–25s、详情等待 5–10s 等节拍；
   出现 code 31/37/安全验证/302 验证页时立即停止并提示用户在专用浏览器手动完成验证，不重试。
4. 详情页抓取较慢（每个详情渲染等待约 5–10s，间隔 10–25s；已去掉上游最后一个详情后的尾部空等）；
   详情上限由 `detail_cap_per_run` 控制。
5. `run_boss_collection` 与 `setup_boss_login` 的 CDP 端口来源不同（见上表）：若只在 `config.yaml` 改了
   `boss.cdp_port` 且未设 `STRATA_BOSS_CDP_PORT`，`/boss/setup` 仍使用默认 9222；正常桌面/API 默认 9222 一致。
