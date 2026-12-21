"""BOSS 直聘 CDP 适配层测试（不访问 9222 / 真实浏览器 / 网络；不 sleep）。

覆盖：路径与端口解析（env 优先）、浏览器启动/归属核对、登录态安全复制
（仅 zhipin 相关域名 Cookie + Local State）、发布时间/登录响应分类、详情停因等。
"""

import os
import shutil
import sqlite3
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import Mock

import pytest

from collector.src.sources.boss import cdp

BOSS_TZ = timezone(timedelta(hours=8))


# ============================================================
# 环境变量 / 路径 / 端口
# ============================================================
def test_resolve_profile_dir_env_and_explicit(monkeypatch, tmp_path):
    monkeypatch.delenv(cdp.PROFILE_DIR_ENV_VAR, raising=False)
    expected_default = os.path.abspath(
        os.path.expanduser(os.path.join("~", ".strata", "boss-profile"))
    )
    assert cdp.resolve_profile_dir() == expected_default
    assert cdp.DEFAULT_PROFILE_SUBPATH == (".strata", "boss-profile")

    env_profile = tmp_path / "env-boss-profile"
    monkeypatch.setenv(cdp.PROFILE_DIR_ENV_VAR, str(env_profile))
    assert cdp.resolve_profile_dir() == os.path.abspath(str(env_profile))
    # 解析路径不应创建目录（import/只读探测无副作用）
    assert not env_profile.exists()

    explicit = tmp_path / "explicit-profile"
    monkeypatch.setenv(cdp.PROFILE_DIR_ENV_VAR, str(env_profile))
    assert cdp.resolve_profile_dir(str(explicit)) == os.path.abspath(str(explicit))
    assert not explicit.exists()


def test_resolve_result_dir_env_and_default(monkeypatch, tmp_path):
    monkeypatch.delenv(cdp.RESULT_DIR_ENV_VAR, raising=False)
    expected_default = os.path.join(tempfile.gettempdir(), cdp.DEFAULT_RESULT_DIR_NAME)
    assert cdp.resolve_result_dir() == expected_default
    assert cdp.DEFAULT_RESULT_DIR == expected_default
    # 不落到上游 ~/.boss-zhipin-scraper 或仓库/用户目录
    assert ".boss-zhipin-scraper" not in expected_default
    assert "strata" in cdp.DEFAULT_RESULT_DIR_NAME

    env_dir = tmp_path / "env-result"
    monkeypatch.setenv(cdp.RESULT_DIR_ENV_VAR, str(env_dir))
    assert cdp.resolve_result_dir() == os.path.abspath(str(env_dir))
    assert not env_dir.exists()

    explicit = tmp_path / "explicit-result"
    assert cdp.resolve_result_dir(str(explicit)) == os.path.abspath(str(explicit))
    assert not explicit.exists()


def test_default_result_path_uses_temp_result_dir(monkeypatch, tmp_path):
    result_dir = tmp_path / "res"
    monkeypatch.setenv(cdp.RESULT_DIR_ENV_VAR, str(result_dir))
    path = cdp._default_result_path("jobs")
    assert path.startswith(os.path.abspath(str(result_dir)) + os.sep)
    assert os.path.basename(path).startswith("boss_jobs_")
    assert path.endswith(".json")
    assert not result_dir.exists()  # 只算路径，不创建目录


def test_resolve_cdp_port_priority(monkeypatch):
    monkeypatch.delenv(cdp.CDP_PORT_ENV_VAR, raising=False)
    assert cdp.DEFAULT_CDP_PORT == 9222
    assert cdp.resolve_cdp_port() == 9222
    assert cdp.resolve_cdp_port(9333) == 9333
    assert cdp.resolve_cdp_port("9555") == 9555
    assert cdp.resolve_cdp_port(0) == 9222
    assert cdp.resolve_cdp_port("bad") == 9222

    monkeypatch.setenv(cdp.CDP_PORT_ENV_VAR, "9444")
    assert cdp.resolve_cdp_port() == 9444
    # 显式参数优先于环境变量
    assert cdp.resolve_cdp_port(9333) == 9333

    monkeypatch.setenv(cdp.CDP_PORT_ENV_VAR, "not-a-port")
    assert cdp.resolve_cdp_port() == 9222


def test_boss_profile_exists(monkeypatch, tmp_path):
    profile = tmp_path / "boss-profile"
    assert cdp.boss_profile_exists(str(profile)) is False
    profile.mkdir()
    assert cdp.boss_profile_exists(str(profile)) is True


# ============================================================
# 发布时间 / 登录响应分类 / 详情停因
# ============================================================
def test_extract_posted_at():
    ts_ms = 1750000000000
    expected = datetime.fromtimestamp(ts_ms / 1000, tz=BOSS_TZ).date().isoformat()
    assert cdp.extract_posted_at({"lastModifyTime": ts_ms}) == expected
    assert cdp.extract_posted_at({"lastModifyTime": str(ts_ms)}) == expected
    assert cdp.extract_posted_at({"publishTime": "2025-03-01 10:00:00"}) == "2025-03-01"
    assert cdp.extract_posted_at({"jobTime": "2025年3月1日"}) == "2025-03-01"
    ts_sec = 1740000000
    assert (
        cdp.extract_posted_at({"refreshTime": ts_sec})
        == datetime.fromtimestamp(ts_sec, tz=BOSS_TZ).date().isoformat()
    )
    # 当前 BOSS joblist 无发布时间字段 → 必须 None（不编造）
    assert cdp.extract_posted_at({"jobName": "产品经理", "salaryDesc": "15-30K"}) is None
    assert cdp.extract_posted_at({"lastModifyTime": "not-a-date"}) is None
    assert cdp.extract_posted_at({"lastModifyTime": None}) is None
    assert cdp.extract_posted_at(None) is None


def test_map_api_job_fields():
    raw = {
        "jobName": "高级产品经理",
        "salaryDesc": "15-30K·13薪",
        "cityName": "上海",
        "areaDistrict": "浦东新区",
        "businessDistrict": "张江",
        "brandName": "示例科技",
        "bossName": "王女士",
        "bossTitle": "HRBP",
        "brandScaleName": "100-499人",
        "brandStageName": "B轮",
        "brandIndustry": "互联网",
        "jobExperience": "3-5年",
        "jobDegree": "本科",
        "jobLabels": ["3-5年", "本科"],
        "skills": ["Axure"],
        "welfareList": ["五险一金"],
        "securityId": "sec-1",
        "lid": "lid-1",
        "encryptJobId": "enc-1",
        "encryptBossId": "boss-1",
        "encryptBrandId": "brand-1",
        "jobId": "job-1",
    }
    job = cdp.map_api_job(raw)
    assert job["title"] == "高级产品经理"
    assert job["salary"] == "15-30K·13薪"
    assert job["salary_source"] == "api"
    assert job["location"] == "上海·浦东新区·张江"
    assert job["tags"] == "3-5年 | 本科"
    # 上游 boss_name 字段来自 brandName（公司名；boss_title 才是招聘者头衔）
    assert job["boss_name"] == "示例科技"
    assert job["boss_title"] == "HRBP"
    assert job["job_labels"] == "3-5年 | 本科"
    assert job["skills"] == "Axure"
    assert job["security_id"] == "sec-1"
    assert job["lid"] == "lid-1"
    assert job["encrypt_job_id"] == "enc-1"
    assert job["job_link"] == "https://www.zhipin.com/job_detail/enc-1.html"
    assert job["company_link"] == "https://www.zhipin.com/gongsi/brand-1.html"
    # Strata 追加：原始经验/学历（tags 会丢「不限」）与发布时间（当前接口无 → None）
    assert job["job_experience"] == "3-5年"
    assert job["job_degree"] == "本科"
    assert job["posted_at"] is None

    # 「不限」会被上游 tags 丢掉，但 job_experience 保留；空薪资 → api_empty
    job2 = cdp.map_api_job(
        {
            "jobName": "产品经理",
            "salaryDesc": "",
            "cityName": "上海",
            "jobExperience": "不限",
            "jobDegree": "本科",
            "encryptJobId": "enc-2",
        }
    )
    assert job2["tags"] == "本科"
    assert job2["job_experience"] == "不限"
    assert job2["salary_source"] == "api_empty"
    assert job2["posted_at"] is None
    assert cdp.map_api_job(None) is None


def test_classify_login_probe_response():
    status = cdp.LoginProbeStatus
    available = {"code": 0, "zpData": {"jobList": [{"salaryDesc": "15-30K"}]}}
    assert cdp.classify_login_probe_response(available).status is status.AVAILABLE
    assert cdp.is_logged_in_search_response(available) is True

    unauth = {"code": 0, "zpData": {"jobList": [{"salaryDesc": "  "}]}}
    assert cdp.classify_login_probe_response(unauth).status is status.UNAUTHENTICATED
    assert cdp.is_logged_in_search_response(unauth) is False
    assert "未检测到可用登录态" in cdp.describe_login_probe_result(
        cdp.classify_login_probe_response(unauth)
    )

    restricted31 = cdp.classify_login_probe_response(
        {"code": 31, "message": "您的访问过于频繁"}
    )
    assert restricted31.status is status.RESTRICTED
    assert restricted31.code == 31
    detail31 = cdp.describe_login_probe_result(restricted31)
    assert "BOSS 接口返回限制状态" in detail31
    assert "code 31" in detail31
    assert "频繁" in detail31

    restricted37 = cdp.classify_login_probe_response({"code": 37, "message": ""})
    assert restricted37.status is status.RESTRICTED
    assert restricted37.code == 37

    # code 不在码表时按 message 关键字兜底识别风控
    restricted_msg = cdp.classify_login_probe_response(
        {"code": 9999, "message": "环境存在异常，请完成安全校验"}
    )
    assert restricted_msg.status is status.RESTRICTED

    empty = {"code": 0, "zpData": {"jobList": []}}
    assert cdp.classify_login_probe_response(empty).status is status.EMPTY

    assert (
        cdp.classify_login_probe_response({"code": 0}).status is status.RESPONSE_ERROR
    )
    assert (
        cdp.classify_login_probe_response({"code": 0, "zpData": {}}).status
        is status.RESPONSE_ERROR
    )
    assert (
        cdp.classify_login_probe_response(
            {"code": -1, "message": "系统繁忙"}
        ).status
        is status.RESPONSE_ERROR
    )
    assert cdp.classify_login_probe_response(None).status is status.RESPONSE_ERROR
    assert cdp.classify_login_probe_response([]).status is status.RESPONSE_ERROR
    assert (
        cdp.classify_login_probe_response({}, http_status=401).status
        is status.UNAUTHENTICATED
    )
    assert (
        cdp.classify_login_probe_response({}, http_status=429).status
        is status.RESTRICTED
    )
    server_error = cdp.classify_login_probe_response({}, http_status=500)
    assert server_error.status is status.RESPONSE_ERROR
    assert server_error.retryable is True


def test_detail_stop_reason_classification():
    assert cdp._detail_stop_reason(
        {"jd": "", "page_text": "登录查看完整内容", "url": "https://www.zhipin.com/job_detail/x.html"}
    )[0] == "login"
    assert cdp._detail_stop_reason(
        {"jd": "", "page_text": "", "url": "https://www.zhipin.com/web/user/?ka=header-login"}
    )[0] == "login"
    assert cdp._detail_stop_reason(
        {"jd": "", "page_text": "访问频繁，请稍后再试", "url": "https://www.zhipin.com/job_detail/x.html"}
    )[0] == "rate_limit"
    assert cdp._detail_stop_reason(
        {"jd": "", "page_text": "", "url": "https://www.zhipin.com/web/security-check.html"}
    )[0] == "rate_limit"
    assert cdp._detail_stop_reason(
        {"jd": "岗位职责：负责产品规划。", "page_text": "正常职位描述", "url": "https://www.zhipin.com/job_detail/x.html"}
    ) == (None, "")
    assert cdp._detail_stop_reason(None) == (None, "")


def test_extract_detail_fields_rejects_login_wall_and_short_page():
    with pytest.raises(cdp.DetailLoginRequiredError):
        cdp.extract_detail_fields({"jd": "", "page_text": "登录查看完整内容"})
    with pytest.raises(cdp.DetailExtractionError):
        cdp.extract_detail_fields({"jd": "太短", "page_text": "太短"})


def test_build_detail_url_adds_lid_and_security_id():
    job = {
        "job_link": "https://www.zhipin.com/job_detail/enc-1.html",
        "lid": "lid-1",
        "security_id": "sec-1",
    }
    url = cdp.build_detail_url(job)
    assert url.startswith("https://www.zhipin.com/job_detail/enc-1.html?")
    assert "lid=lid-1" in url
    assert "securityId=sec-1" in url
    # 稳定 job_link 保持不变
    assert job["job_link"] == "https://www.zhipin.com/job_detail/enc-1.html"

    job2 = {
        "job_link": "https://www.zhipin.com/job_detail/e.html?ka=search_list_1",
        "lid": "lid-2",
        "security_id": "sec-2",
    }
    url2 = cdp.build_detail_url(job2)
    assert "ka=search_list_1" in url2
    assert "lid=lid-2" in url2
    assert "securityId=sec-2" in url2

    assert (
        cdp.build_detail_url({"job_link": "https://www.zhipin.com/job_detail/e.html"})
        == "https://www.zhipin.com/job_detail/e.html"
    )
    assert cdp.build_detail_url({}) == ""


def test_build_launch_command_visible_window_and_profile():
    executable = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    profile = r"C:\Users\demo\AppData\Roaming\strata-desktop\boss-profile"
    command = cdp.build_launch_command(executable, 9223, profile)
    assert command[0] == executable
    assert "--remote-debugging-port=9223" in command
    assert f"--user-data-dir={profile}" in command
    assert "--no-first-run" in command
    assert not any("headless" in part.lower() for part in command)
    # 只放行采集器自身会用的本机 Origin，禁止通配；登录 Cookie 在专用 profile 里。
    assert (
        "--remote-allow-origins=http://127.0.0.1:9223,http://localhost:9223,http://[::1]:9223"
        in command
    )
    assert "--remote-allow-origins=*" not in command


# ============================================================
# Cookie 筛选与安全复制（仅 zhipin 相关域名）
# ============================================================
@pytest.mark.parametrize(
    ("host", "expected"),
    [
        (".zhipin.com", True),
        ("zhipin.com", True),
        ("www.zhipin.com", True),
        ("passport.zhipin.com", True),
        ("ZHIPIN.COM", True),
        ("zhipin.cn", True),
        ("www.zhipin.cn", True),
        ("weizhipin.com", True),
        ("bosszhipin.com", True),
        ("evilzhipin.com", False),
        ("zhipin.com.evil.com", False),
        ("www.zhipin.com.evil.com", False),
        ("example.com", False),
        ("", False),
        (None, False),
    ],
)
def test_is_boss_cookie_host(host, expected):
    assert cdp.is_boss_cookie_host(host) is expected


def _create_cookie_db(source_dir, rows, layout=("Default", "Network", "Cookies"), wal=False):
    db_path = Path(source_dir).joinpath(*layout)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    if wal:
        conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        "CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, name TEXT, "
        "value TEXT, encrypted_value BLOB, path TEXT, is_secure INTEGER, is_httponly INTEGER)"
    )
    conn.executemany(
        "INSERT INTO cookies (creation_utc, host_key, name, value, encrypted_value, "
        "path, is_secure, is_httponly) VALUES (?,?,?,?,?,?,?,?)",
        rows,
    )
    conn.commit()
    return conn, str(db_path)


def _cookie_row(host, name, value="v"):
    return (0, host, name, value, b"", "/", 1, 1)


def _write_local_state(source_dir, content='{"os_crypt": {"encrypted_key": "ZW5j"}}'):
    Path(source_dir, "Local State").write_text(content, encoding="utf-8")


def test_find_cookie_db_preferences(tmp_path):
    assert cdp.find_cookie_db(str(tmp_path)) is None
    legacy = tmp_path / "Default" / "Cookies"
    legacy.parent.mkdir(parents=True)
    legacy.write_bytes(b"x")
    assert cdp.find_cookie_db(str(tmp_path)) == os.path.join("Default", "Cookies")
    network = tmp_path / "Default" / "Network" / "Cookies"
    network.parent.mkdir(parents=True)
    network.write_bytes(b"y")
    assert cdp.find_cookie_db(str(tmp_path)) == os.path.join(
        "Default", "Network", "Cookies"
    )


def test_copy_boss_login_state_filters_to_boss_domains(tmp_path):
    source = tmp_path / "main-profile"
    target = tmp_path / "boss-profile"
    rows = [
        _cookie_row(".zhipin.com", "zp_token", "t1"),
        _cookie_row("www.zhipin.com", "bst", "t2"),
        _cookie_row("passport.zhipin.com", "passport", "t3"),
        _cookie_row("weizhipin.com", "w", "t4"),
        _cookie_row("bosszhipin.com", "b", "t5"),
        _cookie_row("example.com", "tracker", "other"),
        _cookie_row(".google.com", "sid", "other2"),
        _cookie_row("evilzhipin.com", "evil", "other3"),
        _cookie_row("zhipin.com.evil.com", "evil2", "other4"),
        _cookie_row("www.zhipin.com.evil.com", "evil3", "other5"),
    ]
    conn, _ = _create_cookie_db(source, rows)
    conn.close()
    _write_local_state(source)

    info = cdp.copy_boss_login_state(str(source), str(target))

    assert info["copied"] is True
    assert info["skipped"] is False
    assert info["cookies"] == 5
    target_db = target / "Default" / "Network" / "Cookies"
    assert target_db.is_file()
    got = sqlite3.connect(str(target_db))
    try:
        hosts = [row[0] for row in got.execute("SELECT host_key FROM cookies")]
        names = [row[0] for row in got.execute("SELECT name FROM cookies")]
    finally:
        got.close()
    assert sorted(hosts) == sorted(
        [
            ".zhipin.com",
            "www.zhipin.com",
            "passport.zhipin.com",
            "weizhipin.com",
            "bosszhipin.com",
        ]
    )
    assert sorted(names) == sorted(["zp_token", "bst", "passport", "w", "b"])
    assert "tracker" not in names and "sid" not in names and "evil" not in names
    assert (target / "Local State").read_text(encoding="utf-8") == (
        source / "Local State"
    ).read_text(encoding="utf-8")
    # 过滤后的数据库不残留非 BOSS 行/旁路文件；staging 清理干净
    assert not list(target.glob(".login-copy-staging*"))
    for suffix in ("-wal", "-shm", "-journal"):
        assert not Path(str(target_db) + suffix).exists()


def test_copy_boss_login_state_replaces_existing_non_boss_target_cookies(tmp_path):
    source = tmp_path / "main-profile"
    target = tmp_path / "boss-profile"
    conn, _ = _create_cookie_db(
        source, [_cookie_row(".zhipin.com", "zp_token", "t1")]
    )
    conn.close()
    _write_local_state(source)
    # 专用 profile 旧 Cookies（无 BOSS 登录态）与旧 WAL 应被替换，不残留
    old_conn, _ = _create_cookie_db(
        target,
        [_cookie_row("example.com", "old_tracker", "old")],
        wal=True,
    )
    old_conn.close()
    _write_local_state(target, '{"old": true}')

    info = cdp.copy_boss_login_state(str(source), str(target))

    assert info["copied"] is True
    got = sqlite3.connect(str(target / "Default" / "Network" / "Cookies"))
    try:
        names = [row[0] for row in got.execute("SELECT name FROM cookies")]
    finally:
        got.close()
    assert names == ["zp_token"]
    for suffix in ("-wal", "-shm", "-journal"):
        assert not (target / "Default" / "Network" / ("Cookies" + suffix)).exists()


def test_copy_boss_login_state_includes_wal_rows_and_filters_them(tmp_path):
    source = tmp_path / "main-profile-wal"
    snapshot = tmp_path / "main-profile-snapshot"
    target = tmp_path / "boss-profile"
    rows = [
        _cookie_row(".zhipin.com", "wal_token", "v1"),
        _cookie_row("example.com", "wal_tracker", "v2"),
    ]
    conn, _ = _create_cookie_db(source, rows, wal=True)
    try:
        # 连接保持打开：最新行仍在 -wal 中；复制目录得到带 WAL 的快照来验证 WAL 场景。
        shutil.copytree(source, snapshot)
    finally:
        conn.close()
    _write_local_state(snapshot)
    assert (snapshot / "Default" / "Network" / "Cookies-wal").exists()

    info = cdp.copy_boss_login_state(str(snapshot), str(target))

    assert info["copied"] is True
    assert info["cookies"] == 1
    got = sqlite3.connect(str(target / "Default" / "Network" / "Cookies"))
    try:
        hosts = [row[0] for row in got.execute("SELECT host_key FROM cookies")]
        names = [row[0] for row in got.execute("SELECT name FROM cookies")]
    finally:
        got.close()
    assert hosts == [".zhipin.com"]
    assert names == ["wal_token"]
    for suffix in ("-wal", "-shm", "-journal"):
        assert not (
            target / "Default" / "Network" / ("Cookies" + suffix)
        ).exists()


def test_copy_boss_login_state_skips_when_no_boss_cookies(tmp_path):
    source = tmp_path / "main-profile"
    target = tmp_path / "boss-profile"
    conn, _ = _create_cookie_db(
        source,
        [
            _cookie_row("example.com", "tracker"),
            _cookie_row("evilzhipin.com", "evil"),
        ],
    )
    conn.close()
    _write_local_state(source)

    info = cdp.copy_boss_login_state(str(source), str(target))

    assert info["copied"] is False
    assert info["skipped"] is True
    assert info["cookies"] == 0
    assert "BOSS" in info["reason"]
    assert not (target / "Default" / "Network" / "Cookies").exists()
    assert not (target / "Local State").exists()
    assert not list(target.glob(".login-copy-staging*"))


def test_copy_boss_login_state_skips_without_local_state(tmp_path):
    source = tmp_path / "main-profile"
    target = tmp_path / "boss-profile"
    conn, _ = _create_cookie_db(source, [_cookie_row(".zhipin.com", "zp_token")])
    conn.close()

    info = cdp.copy_boss_login_state(str(source), str(target))

    assert info["copied"] is False
    assert "Local State" in info["reason"]
    assert not (target / "Default" / "Network" / "Cookies").exists()


def test_copy_boss_login_state_skips_when_source_missing(tmp_path):
    info = cdp.copy_boss_login_state(str(tmp_path / "missing"), str(tmp_path / "target"))
    assert info["copied"] is False
    assert "未找到" in info["reason"]


def test_copy_boss_login_state_legacy_cookie_layout(tmp_path):
    source = tmp_path / "main-profile"
    target = tmp_path / "boss-profile"
    conn, _ = _create_cookie_db(
        source,
        [_cookie_row(".zhipin.com", "legacy_token")],
        layout=("Default", "Cookies"),
    )
    conn.close()
    _write_local_state(source)

    info = cdp.copy_boss_login_state(str(source), str(target))

    assert info["copied"] is True
    assert info["cookies"] == 1
    assert (target / "Default" / "Cookies").is_file()
    got = sqlite3.connect(str(target / "Default" / "Cookies"))
    try:
        names = [row[0] for row in got.execute("SELECT name FROM cookies")]
    finally:
        got.close()
    assert names == ["legacy_token"]


def test_profile_has_boss_login(tmp_path):
    assert cdp.profile_has_boss_login(str(tmp_path / "absent")) is False

    with_boss = tmp_path / "with-boss"
    conn, _ = _create_cookie_db(
        with_boss, [_cookie_row(".zhipin.com", "a"), _cookie_row("example.com", "b")]
    )
    conn.close()
    assert cdp.profile_has_boss_login(str(with_boss)) is True

    no_boss = tmp_path / "no-boss"
    conn, _ = _create_cookie_db(no_boss, [_cookie_row("example.com", "b")])
    conn.close()
    assert cdp.profile_has_boss_login(str(no_boss)) is False

    # 数据库存在但无法读取 → 保守按已有登录态处理（避免覆盖专用窗口登录）
    corrupt = tmp_path / "corrupt"
    corrupt_db = corrupt / "Default" / "Network" / "Cookies"
    corrupt_db.parent.mkdir(parents=True)
    corrupt_db.write_text("not a sqlite database", encoding="utf-8")
    assert cdp.profile_has_boss_login(str(corrupt)) is True


def test_extract_user_data_dir():
    assert (
        cdp.extract_user_data_dir(r'msedge.exe --user-data-dir="C:\A B\profile" --x')
        == r"C:\A B\profile"
    )
    assert (
        cdp.extract_user_data_dir(r"msedge.exe --user-data-dir=C:\plain\profile --x")
        == r"C:\plain\profile"
    )
    assert cdp.extract_user_data_dir("msedge.exe --x") is None
    assert cdp.extract_user_data_dir("") is None


def test_browser_running_detection_with_fake_processes(monkeypatch, tmp_path):
    dedicated = os.path.abspath(str(tmp_path / "boss-profile"))
    dedicated_cmd = (
        f'"C:\\fake\\msedge.exe" --remote-debugging-port=9222 '
        f'--user-data-dir="{dedicated}"'
    )
    other_cmd = (
        '"C:\\fake\\msedge.exe" --user-data-dir='
        '"C:\\Users\\fake\\AppData\\Local\\Microsoft\\Edge\\User Data"'
    )

    monkeypatch.setattr(
        cdp, "query_browser_processes", lambda browser=None: [(1, dedicated_cmd)]
    )
    assert cdp.dedicated_profile_running(dedicated) is True
    assert cdp.main_browser_running("edge", dedicated_profile_dir=dedicated) is False

    monkeypatch.setattr(
        cdp, "query_browser_processes", lambda browser=None: [(2, other_cmd)]
    )
    assert cdp.dedicated_profile_running(dedicated) is False
    assert cdp.main_browser_running("edge", dedicated_profile_dir=dedicated) is True

    monkeypatch.setattr(
        cdp,
        "query_browser_processes",
        lambda browser=None: [(1, dedicated_cmd), (2, other_cmd)],
    )
    assert cdp.main_browser_running("edge", dedicated_profile_dir=dedicated) is True

    monkeypatch.setattr(cdp, "query_browser_processes", lambda browser=None: None)
    assert cdp.dedicated_profile_running(dedicated) is None
    assert cdp.main_browser_running("edge", dedicated_profile_dir=dedicated) is None


def _patch_maybe_env(monkeypatch, tmp_path, **overrides):
    profile = os.path.abspath(str(tmp_path / "boss-profile"))
    default_profile = r"C:\Users\fake\AppData\Local\Microsoft\Edge\User Data"
    defaults = {
        "resolve_browser": Mock(return_value=("edge", r"C:\fake\msedge.exe")),
        "resolve_profile_dir": Mock(return_value=profile),
        "main_browser_running": Mock(return_value=False),
        "dedicated_profile_running": Mock(return_value=False),
        "profile_has_boss_login": Mock(return_value=False),
        "copy_boss_login_state": Mock(return_value={"copied": True, "cookies": 2}),
        "get_default_profile_dir": Mock(return_value=default_profile),
    }
    defaults.update(overrides)
    for name, value in defaults.items():
        monkeypatch.setattr(cdp, name, value)
    return defaults, profile, default_profile


def test_maybe_copy_login_state_success(monkeypatch, tmp_path):
    env, profile, default_profile = _patch_maybe_env(monkeypatch, tmp_path)

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result["copied"] is True
    assert "已尝试复用主 Microsoft Edge" in result["note"]
    assert "zhipin.com" in result["note"]
    env["copy_boss_login_state"].assert_called_once_with(default_profile, profile)
    env["main_browser_running"].assert_called_once_with(
        "edge", dedicated_profile_dir=profile
    )


def test_maybe_copy_login_state_skips_when_main_browser_running(monkeypatch, tmp_path):
    env, profile, _ = _patch_maybe_env(
        monkeypatch, tmp_path, main_browser_running=Mock(return_value=True)
    )

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result["copied"] is False
    assert "正在运行" in result["note"]
    assert "未复制" in result["note"]
    env["copy_boss_login_state"].assert_not_called()


def test_maybe_copy_login_state_skips_when_main_browser_state_unknown(monkeypatch, tmp_path):
    env, profile, _ = _patch_maybe_env(
        monkeypatch, tmp_path, main_browser_running=Mock(return_value=None)
    )

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result["copied"] is False
    assert "无法确认" in result["note"]
    env["copy_boss_login_state"].assert_not_called()


def test_maybe_copy_login_state_skips_when_dedicated_running(monkeypatch, tmp_path):
    env, profile, _ = _patch_maybe_env(
        monkeypatch, tmp_path, dedicated_profile_running=Mock(return_value=True)
    )

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result["copied"] is False
    assert "正在运行或状态无法确认" in result["note"]
    env["copy_boss_login_state"].assert_not_called()


def test_maybe_copy_login_state_does_not_overwrite_existing_login(monkeypatch, tmp_path):
    env, profile, _ = _patch_maybe_env(
        monkeypatch, tmp_path, profile_has_boss_login=Mock(return_value=True)
    )

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result["copied"] is False
    assert "已有 BOSS 登录态" in result["note"]
    env["copy_boss_login_state"].assert_not_called()


def test_maybe_copy_login_state_existing_login_checked_before_main_running(monkeypatch, tmp_path):
    """主 Edge 运行 + 专用 profile 已有登录态：先判已有登录，不再提示“手动登录”。"""
    env, profile, _ = _patch_maybe_env(
        monkeypatch,
        tmp_path,
        main_browser_running=Mock(return_value=True),
        profile_has_boss_login=Mock(return_value=True),
    )

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result["copied"] is False
    assert result["existing"] is True
    assert "已有 BOSS 登录态" in result["note"]
    assert "手动登录" not in result["note"]
    env["main_browser_running"].assert_not_called()
    env["copy_boss_login_state"].assert_not_called()


def test_maybe_copy_login_state_reports_filter_failure(monkeypatch, tmp_path):
    env, profile, _ = _patch_maybe_env(
        monkeypatch,
        tmp_path,
        copy_boss_login_state=Mock(
            return_value={
                "copied": False,
                "cookies": 0,
                "reason": "主浏览器里没有 BOSS 相关域名的登录态 Cookie",
            }
        ),
    )

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result["copied"] is False
    assert "没有 BOSS 相关域名" in result["note"]
    assert "手动登录 zhipin.com" in result["note"]


def test_maybe_copy_login_state_disabled(monkeypatch, tmp_path):
    env, profile, _ = _patch_maybe_env(monkeypatch, tmp_path)

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=False)

    assert result == {"copied": False, "note": ""}
    env["resolve_browser"].assert_not_called()
    env["copy_boss_login_state"].assert_not_called()


def test_maybe_copy_login_state_no_browser(monkeypatch, tmp_path):
    env, profile, _ = _patch_maybe_env(
        monkeypatch, tmp_path, resolve_browser=Mock(return_value=(None, None))
    )

    result = cdp.maybe_copy_login_state("auto", profile, copy_login_state=True)

    assert result == {"copied": False, "note": ""}
    env["copy_boss_login_state"].assert_not_called()


# ============================================================
# ensure_boss_browser：复用/启动/归属核对
# ============================================================
def _patch_ensure_env(monkeypatch, tmp_path, **overrides):
    profile = os.path.abspath(str(tmp_path / "boss-profile"))
    monkeypatch.setenv(cdp.PROFILE_DIR_ENV_VAR, profile)
    monkeypatch.delenv(cdp.CDP_PORT_ENV_VAR, raising=False)
    defaults = {
        "is_cdp_ready": Mock(return_value=False),
        "resolve_browser": Mock(return_value=("edge", r"C:\fake\msedge.exe")),
        "prepare_cdp_profile": Mock(),
        "launch_browser": Mock(),
        "wait_for_cdp": Mock(return_value=True),
        "cdp_browser_kind": Mock(return_value="edge"),
        "browser_commands_for_cdp_port": Mock(return_value=[]),
    }
    defaults.update(overrides)
    for name, value in defaults.items():
        monkeypatch.setattr(cdp, name, value)
    return defaults, profile


def test_ensure_boss_browser_launch_success(monkeypatch, tmp_path):
    env, profile = _patch_ensure_env(monkeypatch, tmp_path)

    result = cdp.ensure_boss_browser(browser="auto", cdp_port=9333)

    assert result["ok"] is True
    assert result["cdpReady"] is True
    assert result["launched"] is True
    assert result["browser"] == "edge"
    assert result["profileDir"] == profile
    assert "已启动 Microsoft Edge" in result["message"]
    env["resolve_browser"].assert_called_once_with("auto")
    env["prepare_cdp_profile"].assert_called_once_with(
        copy_login_state=False, cdp_data_dir=profile
    )
    expected_cmd = cdp.build_launch_command(
        r"C:\fake\msedge.exe", 9333, profile
    )
    env["launch_browser"].assert_called_once_with(expected_cmd)
    env["wait_for_cdp"].assert_called_once_with(9333, timeout=30)


def test_ensure_boss_browser_auto_prefers_edge_on_windows(monkeypatch, tmp_path):
    # 在 Windows 上 auto 的解析顺序是 Edge → Chrome；其他平台 Chrome → Edge。
    order = cdp.browser_auto_order()
    if os.name == "nt":
        assert order == ("edge", "chrome")
    else:
        assert order == ("chrome", "edge")
    assert cdp.normalize_browser_choice("msedge") == "edge"
    assert cdp.normalize_browser_choice("chrome") == "chrome"
    assert cdp.normalize_browser_choice("auto") == "auto"
    assert cdp.normalize_browser_choice("safari") is None
    assert cdp.browser_label("edge") == "Microsoft Edge"
    assert cdp.browser_label("chrome") == "Chrome"


def test_ensure_boss_browser_no_browser_found(monkeypatch, tmp_path):
    env, profile = _patch_ensure_env(
        monkeypatch, tmp_path, resolve_browser=Mock(return_value=(None, None))
    )

    result = cdp.ensure_boss_browser(browser="auto")

    assert result["ok"] is False
    assert result["browser"] is None
    assert result["launched"] is False
    assert result["profileDir"] == profile
    assert "未找到可用的 Chrome 或 Microsoft Edge 浏览器" in result["message"]
    env["prepare_cdp_profile"].assert_not_called()
    env["launch_browser"].assert_not_called()


def test_ensure_boss_browser_explicit_browser_missing(monkeypatch, tmp_path):
    env, _ = _patch_ensure_env(
        monkeypatch, tmp_path, resolve_browser=Mock(return_value=("edge", None))
    )

    result = cdp.ensure_boss_browser(browser="edge")

    assert result["ok"] is False
    assert result["browser"] == "edge"
    assert "未找到 Microsoft Edge 可执行文件" in result["message"]
    env["launch_browser"].assert_not_called()


def test_ensure_boss_browser_launch_oserror(monkeypatch, tmp_path):
    env, profile = _patch_ensure_env(
        monkeypatch, tmp_path, launch_browser=Mock(side_effect=OSError("boom"))
    )

    result = cdp.ensure_boss_browser(browser="auto")

    assert result["ok"] is False
    assert result["launched"] is False
    assert result["profileDir"] == profile
    assert "启动 Microsoft Edge 失败：boom" in result["message"]
    env["wait_for_cdp"].assert_not_called()


def test_ensure_boss_browser_cdp_wait_timeout(monkeypatch, tmp_path):
    env, profile = _patch_ensure_env(
        monkeypatch, tmp_path, wait_for_cdp=Mock(return_value=False)
    )

    result = cdp.ensure_boss_browser(browser="auto", cdp_port=9444, wait_timeout=12)

    assert result["ok"] is False
    assert result["launched"] is True
    assert result["browser"] == "edge"
    assert "CDP 端口 9444 在 12 秒内未就绪" in result["message"]
    assert "请关闭后重试" in result["message"]
    env["wait_for_cdp"].assert_called_once_with(9444, timeout=12)


def test_ensure_boss_browser_zero_wait_timeout(monkeypatch, tmp_path):
    env, _ = _patch_ensure_env(monkeypatch, tmp_path)

    result = cdp.ensure_boss_browser(browser="auto", cdp_port=9222, wait_timeout=0)

    assert result["ok"] is False
    assert result["launched"] is True
    assert "剩余等待时间为 0" in result["message"]
    env["wait_for_cdp"].assert_not_called()


def test_ensure_boss_browser_reuses_ready_instance(monkeypatch, tmp_path):
    env, profile = _patch_ensure_env(
        monkeypatch, tmp_path, is_cdp_ready=Mock(return_value=True)
    )

    result = cdp.ensure_boss_browser(browser="auto")

    assert result["ok"] is True
    assert result["cdpReady"] is True
    assert result["launched"] is False
    assert result["browser"] == "edge"
    assert "复用已运行的 BOSS 专用浏览器" in result["message"]
    env["launch_browser"].assert_not_called()
    env["prepare_cdp_profile"].assert_not_called()


def test_ensure_boss_browser_reuses_dedicated_profile(monkeypatch, tmp_path):
    profile_path = os.path.abspath(str(tmp_path / "boss-profile"))
    env, profile = _patch_ensure_env(
        monkeypatch,
        tmp_path,
        is_cdp_ready=Mock(return_value=True),
        browser_commands_for_cdp_port=Mock(
            return_value=[
                f'"C:\\fake\\msedge.exe" --remote-debugging-port=9222 '
                f'--user-data-dir="{profile_path}"'
            ]
        ),
    )
    assert profile == profile_path

    result = cdp.ensure_boss_browser(browser="auto")

    assert result["ok"] is True
    assert result["browser"] == "edge"
    assert result["launched"] is False
    env["launch_browser"].assert_not_called()


def test_ensure_boss_browser_detects_wrong_browser_kind(monkeypatch, tmp_path):
    env, _ = _patch_ensure_env(
        monkeypatch,
        tmp_path,
        is_cdp_ready=Mock(return_value=True),
        cdp_browser_kind=Mock(return_value="chrome"),
    )

    result = cdp.ensure_boss_browser(browser="edge")

    assert result["ok"] is False
    assert result["cdpReady"] is True
    assert result["launched"] is False
    assert result["browser"] == "chrome"
    assert "正由 Chrome 提供，而非 Microsoft Edge" in result["message"]
    assert "不会自动关闭" in result["message"]
    env["launch_browser"].assert_not_called()


def test_ensure_boss_browser_detects_foreign_profile(monkeypatch, tmp_path):
    env, profile = _patch_ensure_env(
        monkeypatch,
        tmp_path,
        is_cdp_ready=Mock(return_value=True),
        browser_commands_for_cdp_port=Mock(
            return_value=[
                '"C:\\fake\\msedge.exe" --remote-debugging-port=9222 '
                '--user-data-dir="C:\\Users\\other\\SomeOtherProfile"'
            ]
        ),
    )

    result = cdp.ensure_boss_browser(browser="auto")

    assert result["ok"] is False
    assert result["cdpReady"] is True
    assert result["launched"] is False
    assert "已被其他浏览器 profile 占用" in result["message"]
    assert profile in result["message"]
    assert "不会自动关闭" in result["message"]
    env["launch_browser"].assert_not_called()


def test_ensure_boss_browser_invalid_browser(monkeypatch, tmp_path):
    env, profile = _patch_ensure_env(monkeypatch, tmp_path)

    result = cdp.ensure_boss_browser(browser="safari")

    assert result["ok"] is False
    assert result["browser"] is None
    assert result["profileDir"] == profile
    assert "不支持的浏览器选项" in result["message"]
    env["is_cdp_ready"].assert_not_called()
    env["launch_browser"].assert_not_called()


def test_open_login_page_returns_false_when_cdp_not_ready(monkeypatch):
    monkeypatch.setattr(cdp, "is_cdp_ready", lambda port: False)
    assert cdp.open_login_page(9222) is False
