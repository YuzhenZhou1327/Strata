"""BOSS 直聘 CDP 抓取（vendored / adapted from eatmoreduck/boss-zhipin-scraper）。

归属与许可
----------
- 上游仓库：https://github.com/eatmoreduck/boss-zhipin-scraper （MIT License，
  Copyright (c) 2026 eatmoreduck）；原始许可证见同目录 ``LICENSE``，改编说明见 ``README.md``。
- 本文件改编自上游 ``scripts/boss_cdp_raw.py``（v2.4.0，2026-12 拉取）与
  ``data/city_codes.json``（已内嵌到 ``city_codes.py``）。

保留的上游机制
--------------
- ``CDPSession``：通过 ``127.0.0.1:<cdp_port>/json/version`` 拿到 ws 地址直连 raw CDP。
- ``NetworkJoblistCapture``：**被动旁听**页面自身发出的 ``/wapi/zpgeek/search/joblist.json``
  响应，不注入 XHR（上游 #53：注入请求会被 BOSS 风控识别为 code 37）。
- 页面导航 + 人类化滚动/鼠标移动/随机停顿触发无限滚动；翻页间隔 12–22s，详情间隔 10–25s。
- 首个真实搜索响应用 ``classify_login_probe_response`` 判定登录/风控门（code 31/37/安全验证）。
- 详情页每个详情新建 CDP session/target，等待 5–10s 渲染后从 DOM 提取 ``职位描述`` 并校验
  （<120 字 / 登录墙 / 风控页均不写入截断数据）。
- 城市解析：内嵌城市码表（``city_codes.py``，374 城）优先，接受中文城市名或 9 位城市码。

相对上游的适配改动（Strata）
----------------------------
1. 去掉 CLI、``--check``、``--stop-chrome``、``run_setup_chrome`` 的自动杀进程逻辑；
   **本模块不会 terminate/kill 任何浏览器进程**（只读进程命令行用于 profile 归属核对）。
2. profile 目录、结果目录、CDP 端口均改为运行时可配置：
   ``STRATA_BOSS_PROFILE_DIR``（默认 ``~/.strata/boss-profile``）、
   ``STRATA_BOSS_RESULT_DIR``（默认系统临时目录下 ``strata-boss-result``）、
   ``STRATA_BOSS_CDP_PORT``（默认 9222）。不写 ``~/.boss-zhipin-scraper``；import 无副作用。
3. 列表/详情抓取改为结构化接口 ``search_jobs`` / ``fetch_details``，并抛出可分类异常
   （``BossLoginError`` / ``BossCDPError`` / ``BossSearchError``），供适配层映射
   success / empty / partial / failed / needs_login。
4. 详情页登录墙 → 停止并保留已抓详情（``loginExpired``）；风控/验证页（302/访问频繁/安全校验）
   → 停止（``rateLimited``）；JD 缺失/校验失败 → 跳过并继续（对应岗位按空 JD 走 match）。
5. 最后一个详情后不再 sleep（保留详情之间的 10–25s 节奏）。
6. ``map_api_job`` 追加 ``job_experience`` / ``job_degree`` / ``posted_at``：
   BOSS joblist 接口当前**无发布时间字段**，``extract_posted_at`` 仅在响应确实携带
   发布时间/刷新时间字段时映射 ISO 日期，否则返回 None（不编造）——因此 BOSS 来源的
   120 天时效过滤实际不生效，见 README。
"""

import base64
import hashlib
import json
import logging
import ntpath
import os
import platform
import random
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
from urllib.request import Request, urlopen

from .city_codes import CITY_CODE_TO_NAME, CITY_NAME_TO_CODE

log = logging.getLogger("boss_cdp")

# 依赖懒加载：import 本模块不要求 requests / websocket-client 已安装（PyInstaller/测试友好）。
requests = None
websocket = None
CDP_TRANSIENT_EXCEPTIONS = (TimeoutError,)

# ============================================================
# 全局常量 / 运行时配置
# ============================================================

DEFAULT_CDP_PORT = 9222
CDP_PORT_ENV_VAR = "STRATA_BOSS_CDP_PORT"
PROFILE_DIR_ENV_VAR = "STRATA_BOSS_PROFILE_DIR"
RESULT_DIR_ENV_VAR = "STRATA_BOSS_RESULT_DIR"

# 上游默认写到 ~/.boss-zhipin-scraper；Strata 改为用户目录下专用 profile + 系统临时结果目录。
DEFAULT_PROFILE_SUBPATH = (".strata", "boss-profile")
DEFAULT_RESULT_DIR_NAME = "strata-boss-result"

API_JOB_LIST_PATH = "/wapi/zpgeek/search/joblist.json"
SEARCH_PAGE_URL = "https://www.zhipin.com/web/geek/job"
DETAIL_URL_TEMPLATE = "https://www.zhipin.com/job_detail/{}.html"
BOSS_LOGIN_URL = "https://www.zhipin.com/web/user/"
COMPANY_URL_TEMPLATE = "https://www.zhipin.com/gongsi/{}.html"

MAX_PAGES = 20          # 单次最大页数（上游 #94：上限放宽，默认页数仍为 3）
MAX_API_REQUESTS = 500  # 单次最大 API 请求数（防失控护栏）

LOGIN_PROBE_QUERY = "Java"
LOGIN_PROBE_CITY = "101020100"
LOGIN_PROBE_TARGETS = (
    ("Java", "101020100"),
    ("AI Agent", "101010100"),
    ("产品经理", "101280600"),
)
LOGIN_PROBE_MAX_INTERVAL = 15
LOGIN_PROBE_MAX_TRANSIENT_ERRORS = 2
# 被动捕获页面自身首次搜索响应的等待上限：导航 + SPA 发请求通常 <8s，留足余量
PROBE_CAPTURE_TIMEOUT = 25
LOGIN_RESTRICTED_CODES = {31, 37}
# BOSS 风控码会随平台策略变化，码表追不上时按 message 关键字兜底识别风控/限流，
# 避免把「已登录但被风控」误判为不可恢复错误。
LOGIN_RESTRICTED_MESSAGE_KEYWORDS = (
    "环境存在异常",
    "访问频繁",
    "操作太频繁",
    "安全校验",
    "滑块",
    "验证",
)
DEFAULT_LOGIN_TIMEOUT = 270

# 详情页提取与校验（上游原值）
DETAIL_LOGIN_MARKER = "登录查看完整内容"
DETAIL_DESCRIPTION_MARKER = "职位描述"
DETAIL_COMPETITIVENESS_MARKER = "竞争力分析"
DETAIL_SAFETY_MARKER = "BOSS 安全提示"
MIN_DETAIL_TEXT_LENGTH = 120

# 详情页登录/限流页识别：只在 JD 提取失败后判断（正常 JD 里出现「验证码」「安全验证」等词
# 是职位内容本身，不能误判为风控）。URL 标记优先于文本标记。
DETAIL_LOGIN_URL_MARKERS = ("/web/user", "/passport", "login.html")
DETAIL_RISK_URL_MARKERS = ("security-check", "verify-slider", "captcha", "/verify", "safe-check", "risk-check")
DETAIL_RISK_TEXT_KEYWORDS = (
    "访问频繁",
    "操作太频繁",
    "操作频繁",
    "环境存在异常",
    "安全校验",
    "安全验证",
    "滑块验证",
    "请完成验证",
    "验证码",
    "请稍后再试",
    "异常访问",
)

# 兼容上游命名：默认结果目录在 import 时不落盘、不创建目录；仅用于文档/旧调用方参考。
DEFAULT_RESULT_DIR = os.path.join(tempfile.gettempdir(), DEFAULT_RESULT_DIR_NAME)

# 全局请求计数器（单次搜索/详情抓取调用内复位）
_request_counter = 0
_local_city_map_cache = None

# BOSS 时间字段按中国时区转 ISO 日期（epoch 毫秒/秒）。
_BOSS_TZ = timezone(timedelta(hours=8))
_POSTED_AT_KEYS = (
    "lastModifyTime",
    "publishTime",
    "jobTime",
    "updateTime",
    "refreshTime",
    "postedAt",
    "posted_at",
)


# ============================================================
# 异常类型（适配层按类型归类）
# ============================================================
class BossError(RuntimeError):
    """BOSS 抓取期望内错误的基类（不向 collector run_collection 外抛）。"""


class BossCDPError(BossError):
    """CDP 端点不可用 / 连接或传输失败 / 缺少运行依赖。"""


class BossSearchError(BossError):
    """单次搜索请求失败（首响应捕获超时、响应异常、请求上限等）。"""


class BossLoginError(BossError):
    """未登录 / 登录墙 / 风控（code 31/37、安全验证）。detail 为可读中文原因。"""

    def __init__(self, detail: str = "", result: "LoginProbeResult | None" = None):
        self.detail = str(detail or "").strip() or "未检测到可用登录态"
        self.result = result
        super().__init__(self.detail)


# 上游名称别名：旧代码/测试用 LoginGateError 捕获同一类错误。
LoginGateError = BossLoginError


class CityResolutionError(ValueError):
    """无法把输入解析为有效 BOSS 城市（中文名或 9 位城市码）。"""


class LoginGateErrorCompat(Exception):
    """保留上游名字（仅作说明；实际抛出 ``BossLoginError``）。"""


# ============================================================
# 运行时依赖
# ============================================================
def require_runtime_dependencies(*names):
    """懒加载 requests / websocket-client；缺失时记录日志并返回 False。"""
    global requests, websocket, CDP_TRANSIENT_EXCEPTIONS

    missing = []
    if "requests" in names and requests is None:
        try:
            import requests as requests_module

            requests = requests_module
        except ImportError:
            missing.append("requests")
    if "websocket" in names and websocket is None:
        try:
            import websocket as websocket_module

            websocket = websocket_module
        except ImportError:
            missing.append("websocket-client")
    if missing:
        log.error("缺少依赖: %s（请安装：uv add %s）", " ".join(missing), " ".join(missing))
        return False
    if websocket is not None:
        ws_exc = getattr(websocket, "WebSocketException", None)
        CDP_TRANSIENT_EXCEPTIONS = (TimeoutError, ws_exc) if ws_exc is not None else (TimeoutError,)
    return True


# ============================================================
# 路径 / 端口配置（import 无副作用：只在调用时读 env / 创建目录）
# ============================================================
def resolve_profile_dir(profile_dir=None):
    """专用浏览器 profile 目录：显式参数 > STRATA_BOSS_PROFILE_DIR > ~/.strata/boss-profile。"""
    if profile_dir is not None and str(profile_dir).strip():
        return os.path.abspath(os.path.expandvars(os.path.expanduser(str(profile_dir).strip())))
    env = (os.environ.get(PROFILE_DIR_ENV_VAR) or "").strip()
    if env:
        return os.path.abspath(os.path.expandvars(os.path.expanduser(env)))
    return os.path.abspath(os.path.expanduser(os.path.join("~", *DEFAULT_PROFILE_SUBPATH)))


def resolve_result_dir(result_dir=None):
    """中间结果目录：显式参数 > STRATA_BOSS_RESULT_DIR > 系统临时目录/strata-boss-result。"""
    if result_dir is not None and str(result_dir).strip():
        return os.path.abspath(os.path.expandvars(os.path.expanduser(str(result_dir).strip())))
    env = (os.environ.get(RESULT_DIR_ENV_VAR) or "").strip()
    if env:
        return os.path.abspath(os.path.expandvars(os.path.expanduser(env)))
    return os.path.join(tempfile.gettempdir(), DEFAULT_RESULT_DIR_NAME)


def resolve_cdp_port(cdp_port=None):
    """CDP 端口：显式参数 > STRATA_BOSS_CDP_PORT > 9222。"""
    if cdp_port is not None and str(cdp_port).strip() != "":
        try:
            value = int(cdp_port)
            if value > 0:
                return value
        except (TypeError, ValueError):
            pass
    env = (os.environ.get(CDP_PORT_ENV_VAR) or "").strip()
    if env:
        try:
            value = int(env)
            if value > 0:
                return value
        except ValueError:
            log.warning("环境变量 %s=%r 不是有效端口，忽略", CDP_PORT_ENV_VAR, env)
    return DEFAULT_CDP_PORT


def boss_profile_exists(profile_dir=None):
    """专用 profile 是否已存在（用于 run：从未 setup/登录过时不自动弹浏览器）。"""
    return os.path.isdir(resolve_profile_dir(profile_dir))


def _default_result_path(kind):
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return os.path.join(resolve_result_dir(), f"boss_{kind}_{stamp}_{os.getpid()}.json")


# ============================================================
# 城市解析（内嵌 374 城；中文名 ↔ 9 位码）
# ============================================================
def load_local_city_map():
    """返回内嵌静态码表 (name_to_code, code_to_name)；兼容上游函数名。"""
    return CITY_NAME_TO_CODE, CITY_CODE_TO_NAME


def resolve_city(city_input):
    """把「中文城市名 / 9 位城市码」解析为 (规范城市名, 9 位城市码)。

    查询链：内嵌 374 城码表 → 9 位裸码原样透传（未知 9 位码按 code 同时作 name），
    其他输入抛 ``CityResolutionError``。不做任何网络请求（上游的在线城市接口降级不引入）。
    """
    value = str(city_input or "").strip()
    if not value:
        raise CityResolutionError("城市不能为空：请传入受支持的中文城市名或 9 位城市码")
    if value in CITY_NAME_TO_CODE:
        return value, CITY_NAME_TO_CODE[value]
    if value in CITY_CODE_TO_NAME:
        return CITY_CODE_TO_NAME[value], value
    if re.fullmatch(r"\d{9}", value):
        return value, value
    raise CityResolutionError(
        f"无法解析 BOSS 城市「{value}」：请传入受支持的中文城市名或 9 位城市码"
    )


def build_search_url(keyword, city_code, page, filters=None):
    """搜索页 URL（页面自身会据此发出 joblist 请求，我们只旁听）。"""
    params = {"query": keyword, "city": city_code, "page": page}
    for key, code in (filters or {}).items():
        if code:
            params[key] = code
    return f"{SEARCH_PAGE_URL}?{urlencode(params)}"


def build_detail_url(job):
    """构造详情导航 URL（附加 lid / securityId，但不改 job 的稳定 job_link）。"""
    link = job.get("job_link", "")
    if not link:
        return ""
    parsed = urlparse(link)
    params = parse_qsl(parsed.query, keep_blank_values=True)
    existing_keys = {key for key, _ in params}
    for query_key, job_key in (("lid", "lid"), ("securityId", "security_id")):
        value = job.get(job_key) or job.get(query_key) or ""
        if value and query_key not in existing_keys:
            params.append((query_key, value))
            existing_keys.add(query_key)
    return urlunparse(parsed._replace(query=urlencode(params)))


# ============================================================
# 发布时间字段（可选映射；当前 joblist 无该字段时返回 None）
# ============================================================
def _to_iso_date(value):
    """把 epoch 秒/毫秒（数字或纯数字字符串）或日期字符串转 ``YYYY-MM-DD``；无法识别返回 None。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        ts = float(value)
        if ts > 1e12:
            ts /= 1000.0
        if ts <= 0:
            return None
        try:
            return datetime.fromtimestamp(ts, tz=_BOSS_TZ).date().isoformat()
        except (OverflowError, OSError, ValueError):
            return None
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if re.fullmatch(r"\d{10}", text):
        return _to_iso_date(int(text))
    if re.fullmatch(r"\d{13}", text):
        return _to_iso_date(int(text))
    match = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", text)
    if not match:
        match = re.match(r"^(\d{4})年(\d{1,2})月(\d{1,2})日", text)
    if match:
        try:
            return date(int(match.group(1)), int(match.group(2)), int(match.group(3))).isoformat()
        except ValueError:
            return None
    return None


def extract_posted_at(raw):
    """从列表 API 原始条目提取发布时间/刷新时间；无字段或格式不识别返回 None（不编造）。

    BOSS ``/wapi/zpgeek/search/joblist.json`` 当前不返回发布时间（只有 bossOnline 等在线状态），
    因此实际结果通常是 None；若未来/某些接口带上 ``lastModifyTime`` / ``publishTime`` /
    ``refreshTime`` 等字段，这里会映射为 ISO 日期（中国时区）。
    """
    if not isinstance(raw, dict):
        return None
    for key in _POSTED_AT_KEYS:
        if key not in raw:
            continue
        converted = _to_iso_date(raw.get(key))
        if converted:
            return converted
    return None


# ============================================================
# 浏览器定位与 profile 归属（只读探测；绝不 kill 浏览器）
# ============================================================
def normalize_browser_choice(browser):
    """把配置的 browser 归一成 ``auto`` / ``edge`` / ``chrome``；非法返回 None。"""
    if browser is None:
        return "auto"
    value = str(browser).strip().lower()
    if value in ("", "auto"):
        return "auto"
    if value in ("edge", "msedge", "microsoft edge", "microsoft-edge"):
        return "edge"
    if value in ("chrome", "google chrome", "google-chrome", "chromium"):
        return "chrome"
    return None


def browser_label(kind):
    if kind == "edge":
        return "Microsoft Edge"
    if kind == "chrome":
        return "Chrome"
    return "浏览器"


def browser_executable_candidates(browser):
    """候选可执行文件路径（上游路径探测 + shutil.which 兜底）；按优先级去重。"""
    system = platform.system()
    candidates = []
    if system == "Windows":
        local = os.environ.get("LOCALAPPDATA")
        for env_name in ("LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432"):
            base = local if env_name == "LOCALAPPDATA" else os.environ.get(env_name)
            if not base:
                continue
            if env_name == "LOCALAPPDATA":
                if browser == "edge":
                    candidates.append(ntpath.join(base, "Microsoft", "Edge", "Application", "msedge.exe"))
                else:
                    candidates.append(ntpath.join(base, "Google", "Chrome", "Application", "chrome.exe"))
                continue
            if browser == "edge":
                candidates.append(ntpath.join(base, "Microsoft", "Edge", "Application", "msedge.exe"))
            else:
                candidates.append(ntpath.join(base, "Google", "Chrome", "Application", "chrome.exe"))
        # 某些机器 PROGRAMFILES(X86) 缺失/被改写；显式补标准路径（用户机器 Edge 在此）。
        if browser == "edge":
            candidates.append(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
            candidates.append(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe")
        else:
            candidates.append(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
            candidates.append(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe")
        which_names = ("msedge", "msedge.exe") if browser == "edge" else ("chrome", "chrome.exe")
        for name in which_names:
            found = shutil.which(name)
            if found:
                candidates.append(found)
    elif system == "Darwin":
        if browser == "edge":
            candidates.append("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")
            names = ("microsoft-edge",)
        else:
            candidates.append("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
            candidates.append("/Applications/Chromium.app/Contents/MacOS/Chromium")
            names = ("google-chrome", "chromium", "chromium-browser")
        for name in names:
            found = shutil.which(name)
            if found:
                candidates.append(found)
    else:
        if browser == "edge":
            names = ("microsoft-edge", "microsoft-edge-stable", "msedge")
            candidates.extend(f"/usr/bin/{name}" for name in names)
        else:
            names = ("google-chrome", "google-chrome-stable", "chromium-browser", "chromium", "chrome")
            candidates.extend(f"/usr/bin/{name}" for name in names)
            candidates.append("/snap/bin/chromium")
        for name in names:
            found = shutil.which(name)
            if found:
                candidates.append(found)
    deduped = []
    seen = set()
    for candidate in candidates:
        if candidate and candidate not in seen:
            seen.add(candidate)
            deduped.append(candidate)
    return deduped


def find_browser_executable(browser):
    """返回已安装的浏览器可执行文件路径；找不到返回 None。"""
    for candidate in browser_executable_candidates(browser):
        if os.path.isfile(candidate):
            return candidate
    return None


def browser_auto_order():
    """auto 模式的探测顺序：Windows 优先 Edge（用户机器已装 Edge），其他平台优先 Chrome。"""
    if platform.system() == "Windows":
        return ("edge", "chrome")
    return ("chrome", "edge")


def resolve_browser(browser="auto"):
    """解析浏览器选择，返回 ``(kind, executable)``。

    - 显式 ``edge``/``chrome``：返回该类型与已安装路径（未安装时 executable=None）；
    - ``auto``：按平台优先级取第一个检测到已安装的浏览器；都没有返回 ``(None, None)``。
    """
    requested = normalize_browser_choice(browser)
    if requested is None:
        return None, None
    if requested in ("edge", "chrome"):
        return requested, find_browser_executable(requested)
    for kind in browser_auto_order():
        executable = find_browser_executable(kind)
        if executable:
            return kind, executable
    return None, None


def get_default_profile_dir(browser="chrome"):
    """主浏览器（日常使用）的默认 profile 目录；仅用于检测/可选复制登录态，不修改它。"""
    if browser not in ("chrome", "edge"):
        raise ValueError(f"不支持的浏览器: {browser}")
    system = platform.system()
    if system == "Darwin":
        if browser == "edge":
            return os.path.expanduser("~/Library/Application Support/Microsoft Edge")
        return os.path.expanduser("~/Library/Application Support/Google/Chrome")
    if system == "Windows":
        base = os.environ.get("LOCALAPPDATA")
        if not base:
            base = ntpath.join(os.path.expanduser("~"), "AppData", "Local")
        if browser == "edge":
            return ntpath.join(base, "Microsoft", "Edge", "User Data")
        return ntpath.join(base, "Google", "Chrome", "User Data")
    if browser == "edge":
        return os.path.expanduser("~/.config/microsoft-edge")
    return os.path.expanduser("~/.config/google-chrome")


def build_launch_command(executable, cdp_port, profile_dir):
    """专用浏览器启动命令：独立 profile + CDP 端口 + 可见窗口（非 headless）。

    ``--remote-allow-origins`` 只放行本机采集器 websocket-client 默认会发送的 Origin
    （取决于 /json/version 返回的 ws URL 主机名：127.0.0.1 / localhost / [::1]），
    不用 ``*``：专用 profile 含 BOSS 登录 Cookie，避免任意网页 Origin 可连调试端口。
    """
    port = int(cdp_port)
    allowed_origins = ",".join(
        (
            f"http://127.0.0.1:{port}",
            f"http://localhost:{port}",
            f"http://[::1]:{port}",
        )
    )
    return [
        executable,
        f"--remote-debugging-port={port}",
        f"--user-data-dir={profile_dir}",
        "--no-first-run",
        "--no-default-browser-check",
        f"--remote-allow-origins={allowed_origins}",
    ]


def launch_browser(command):
    """detached 启动浏览器，不接管 stdout/stderr；返回 Popen。"""
    kwargs = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if platform.system() == "Windows":
        creationflags = 0
        creationflags |= getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        creationflags |= getattr(subprocess, "DETACHED_PROCESS", 0)
        if creationflags:
            kwargs["creationflags"] = creationflags
    else:
        kwargs["start_new_session"] = True
    return subprocess.Popen(command, **kwargs)


def is_supported_browser_command(command, browser=None):
    """命令行是否属于受支持的 Chromium 浏览器（且匹配指定类型）。"""
    lower = (command or "").lower()
    chrome_tokens = ("google chrome", "google-chrome", "chromium", "chrome.exe")
    edge_tokens = ("microsoft edge", "microsoft-edge", "msedge.exe")
    if browser == "chrome":
        return any(token in lower for token in chrome_tokens)
    if browser == "edge":
        return any(token in lower for token in edge_tokens)
    return any(token in lower for token in chrome_tokens + edge_tokens)


def normalize_profile_path(path):
    clean = (path or "").strip("\"'")
    if not clean:
        return ""
    if platform.system() == "Windows":
        return ntpath.normcase(ntpath.normpath(os.path.expandvars(os.path.expanduser(clean))))
    return os.path.realpath(os.path.expanduser(clean))


def path_is_same_profile(path_a, path_b):
    first, second = normalize_profile_path(path_a), normalize_profile_path(path_b)
    return bool(first) and first == second


def extract_user_data_dir(command):
    match = re.search(r"--user-data-dir=(\"[^\"]+\"|'[^']+'|\S+)", command or "")
    if not match:
        return None
    return match.group(1).strip("\"'")


def query_browser_processes(browser=None):
    """只读枚举 Chrome/Edge 进程命令行。

    返回 ``[(pid, command), ...]``；``[]`` 表示确认没有对应浏览器在运行；
    ``None`` 表示查询失败（无法判断，调用方需保守处理）。绝不结束任何进程。
    """
    system = platform.system()
    if system == "Windows":
        # 服务器端 WQL 过滤（-Filter）：只返回 chrome/msedge 进程；不枚举全部进程，避免超时。
        ps_script = (
            "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | "
            "Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"
        )
        try:
            result = subprocess.run(
                ["powershell", "-NoProfile", "-Command", ps_script],
                capture_output=True,
                text=True,
                timeout=8,
            )
        except Exception:
            return None
        if result.returncode != 0:
            return None
        stdout = (result.stdout or "").strip()
        if not stdout:
            return []
        try:
            data = json.loads(stdout)
        except (json.JSONDecodeError, ValueError):
            return None
        if isinstance(data, dict):
            data = [data]
        if not isinstance(data, list):
            return None
        processes = []
        for item in data:
            if not isinstance(item, dict):
                continue
            command = item.get("CommandLine") or ""
            if not is_supported_browser_command(command, browser):
                continue
            try:
                pid = int(item.get("ProcessId"))
            except (TypeError, ValueError):
                continue
            processes.append((pid, command))
        return processes

    try:
        result = subprocess.run(
            ["ps", "-axo", "pid=,command="], capture_output=True, text=True, timeout=8
        )
    except Exception:
        return None
    if result.returncode != 0:
        return None
    processes = []
    for line in (result.stdout or "").splitlines():
        if not is_supported_browser_command(line, browser):
            continue
        try:
            pid_text, command = line.strip().split(None, 1)
            pid = int(pid_text)
        except ValueError:
            continue
        processes.append((pid, command))
    return processes


def iter_browser_process_commands(browser=None):
    """兼容上游名称：查询失败时返回 []（调用方若需区分请用 ``query_browser_processes``）。"""
    return query_browser_processes(browser) or []


def browser_commands_for_cdp_port(cdp_port):
    """返回带 ``--remote-debugging-port=<port>`` 的浏览器进程命令行。"""
    port_arg = f"--remote-debugging-port={int(cdp_port)}"
    return [command for _pid, command in iter_browser_process_commands() if port_arg in command]


def main_browser_running(browser, dedicated_profile_dir=None):
    """主浏览器（默认 profile / 非专用 profile）是否在运行。

    返回 True / False / None（None = 进程查询失败，无法确认）。专用 profile 的进程不计入主浏览器。
    """
    processes = query_browser_processes(browser)
    if processes is None:
        return None
    for _pid, command in processes:
        user_data = extract_user_data_dir(command)
        if user_data and dedicated_profile_dir and path_is_same_profile(user_data, dedicated_profile_dir):
            continue
        return True
    return False


# ============================================================
# 登录态文件复制（隐私收紧：只复制 BOSS 相关域名 Cookie + Local State）
# ============================================================
# 仅保留 BOSS 直聘相关域名的 Cookie；其余站点 cookie 行在复制后立即从 SQLite 中删除。
BOSS_COOKIE_DOMAIN_SUFFIXES = ("zhipin.com", "zhipin.cn", "weizhipin.com", "bosszhipin.com")
_COOKIE_DB_RELPATHS = (
    os.path.join("Default", "Network", "Cookies"),
    os.path.join("Default", "Cookies"),
)
_COOKIE_SIDECAR_SUFFIXES = ("-wal", "-shm", "-journal")


def is_boss_cookie_host(host_key):
    """Cookie host 是否属于 BOSS 直聘相关域名（zhipin.com 及其子域等）。"""
    host = str(host_key or "").strip().lower().lstrip(".")
    if not host:
        return False
    return any(host == suffix or host.endswith("." + suffix) for suffix in BOSS_COOKIE_DOMAIN_SUFFIXES)


def find_cookie_db(profile_dir):
    """返回 profile 下 Cookie SQLite 数据库相对路径（优先 Default/Network/Cookies）；没有返回 None。"""
    for rel_path in _COOKIE_DB_RELPATHS:
        if os.path.isfile(os.path.join(profile_dir, rel_path)):
            return rel_path
    return None


def _read_cookie_hosts(db_path):
    """只读列出 cookies 表 host_key；数据库损坏/不是 cookie DB 时抛 sqlite3.Error。"""
    uri = Path(db_path).resolve().as_uri() + "?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    try:
        rows = connection.execute("SELECT host_key FROM cookies").fetchall()
    finally:
        connection.close()
    return [str(row[0] or "") for row in rows]


def profile_has_boss_login(profile_dir):
    """专用 profile 是否已有 BOSS 登录态 Cookie。

    保守策略：Cookie 库存在但无法读取（损坏/被占用/结构未知）时按「已有登录态」处理，
    避免复制覆盖掉专用窗口里用户已有的登录；只有确认没有任何 BOSS 相关 Cookie 才允许复制。
    """
    rel_path = find_cookie_db(profile_dir)
    if not rel_path:
        return False
    try:
        hosts = _read_cookie_hosts(os.path.join(profile_dir, rel_path))
    except (sqlite3.Error, OSError, ValueError):
        return True
    return any(is_boss_cookie_host(host) for host in hosts)


def dedicated_profile_running(profile_dir):
    """专用 profile 的浏览器是否正在运行；True/False，无法查询进程时返回 None。"""
    processes = query_browser_processes()
    if processes is None:
        return None
    for _pid, command in processes:
        user_data = extract_user_data_dir(command)
        if user_data and path_is_same_profile(user_data, profile_dir):
            return True
    return False


def _sidecar_paths(path):
    return [path] + [path + suffix for suffix in _COOKIE_SIDECAR_SUFFIXES]


def _cleanup_staging(staging_dir):
    try:
        if os.path.isdir(staging_dir):
            shutil.rmtree(staging_dir)
    except OSError:
        pass


def copy_boss_login_state(source_profile, profile_dir):
    """把主浏览器默认 profile 的 BOSS 登录态安全复制进专用 profile（仅 zhipin 相关 Cookie）。

    流程：
    1. 定位主浏览器 Cookie 库（Default/Network/Cookies 优先）与 Local State；
    2. 复制到专用 profile 下的临时 staging 目录（含 WAL/SHM/Journal 旁路文件，避免漏掉 WAL 中
       刚写入的 Cookie）；
    3. 用 stdlib sqlite3 打开 staging 库，删除所有非 BOSS 域名（zhipin.com / zhipin.cn /
       weizhipin.com / bosszhipin.com 及其子域）的 cookie 行，校验剩余行全部为 BOSS 域名；
    4. ``PRAGMA wal_checkpoint(TRUNCATE)`` + ``VACUUM`` 压缩重建，删除 staging 的 -wal/-shm/
       -journal（不把其他站点 cookie 的旧页/日志带进专用 profile）；
    5. 全部成功后才替换到专用 profile；任何一步失败（无主浏览器 Cookie、复制失败、SQLite
       过滤失败、没有 BOSS Cookie）都清理 staging、不写目标，返回 copied=False。

    返回 ``{"copied": bool, "skipped": bool, "reason": str, "cookies": int}``。
    注意：只复制 zhipin 相关域名 Cookie 行 + Local State（解密所需）；绝不整库复制，
    不复制密码/历史/书签。
    """
    outcome = {"copied": False, "skipped": True, "reason": "", "cookies": 0}
    target_dir = resolve_profile_dir(profile_dir)
    source_profile = os.path.abspath(os.path.expanduser(str(source_profile or "")))
    rel_path = find_cookie_db(source_profile)
    if not rel_path:
        outcome["reason"] = "未找到主浏览器登录态 Cookie 文件"
        return outcome
    source_cookie = os.path.join(source_profile, rel_path)
    source_local_state = os.path.join(source_profile, "Local State")
    if not os.path.isfile(source_local_state):
        outcome["reason"] = "未找到主浏览器 Local State（Cookie 解密所需）"
        return outcome

    staging_dir = os.path.join(target_dir, f".login-copy-staging-{os.getpid()}")
    staging_cookie = os.path.join(staging_dir, rel_path)
    staging_local_state = os.path.join(staging_dir, "Local State")
    try:
        if os.path.exists(staging_dir):
            shutil.rmtree(staging_dir)
        os.makedirs(os.path.dirname(staging_cookie) or ".", exist_ok=True)
        # 复制 Cookie 库与同目录 sidecar，保证 WAL 中刚写入的 BOSS Cookie 也能被读到。
        for source_path in _sidecar_paths(source_cookie):
            if os.path.exists(source_path):
                shutil.copy2(source_path, staging_cookie + source_path[len(source_cookie):])
        shutil.copy2(source_local_state, staging_local_state)
    except OSError as error:
        _cleanup_staging(staging_dir)
        outcome["reason"] = f"复制登录态文件失败（{type(error).__name__}）"
        return outcome

    copied_ok = False
    try:
        connection = sqlite3.connect(staging_cookie)
        try:
            rows = connection.execute("SELECT rowid, host_key FROM cookies").fetchall()
            keep = [rowid for rowid, host_key in rows if is_boss_cookie_host(host_key)]
            drop = [(rowid,) for rowid, host_key in rows if not is_boss_cookie_host(host_key)]
            if not keep:
                outcome["reason"] = "主浏览器里没有 BOSS 相关域名的登录态 Cookie"
            else:
                if drop:
                    connection.executemany("DELETE FROM cookies WHERE rowid = ?", drop)
                connection.commit()
                # 重建数据库，避免被删除的其他站点 cookie 残留在空闲页/WAL 中。
                connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                connection.execute("VACUUM")
                connection.commit()
                remaining = [
                    str(row[0] or "")
                    for row in connection.execute("SELECT host_key FROM cookies").fetchall()
                ]
                if any(not is_boss_cookie_host(host) for host in remaining):
                    outcome["reason"] = "Cookie 过滤校验失败（仍存在非 BOSS 域名）"
                elif not remaining:
                    outcome["reason"] = "主浏览器里没有 BOSS 相关域名的登录态 Cookie"
                else:
                    outcome["cookies"] = len(remaining)
                    copied_ok = True
        finally:
            connection.close()
    except sqlite3.Error as error:
        outcome["reason"] = f"Cookie 数据库过滤失败（{type(error).__name__}）"
    finally:
        # 无论成功失败都先清掉 staging 的 WAL/SHM/Journal（不能带进专用 profile）。
        for suffix in _COOKIE_SIDECAR_SUFFIXES:
            try:
                os.remove(staging_cookie + suffix)
            except OSError:
                pass

    if not copied_ok:
        _cleanup_staging(staging_dir)
        return outcome

    dest_cookie = os.path.join(target_dir, rel_path)
    dest_local_state = os.path.join(target_dir, "Local State")
    try:
        os.makedirs(os.path.dirname(dest_cookie) or ".", exist_ok=True)
        for suffix in _COOKIE_SIDECAR_SUFFIXES:
            try:
                os.remove(dest_cookie + suffix)
            except OSError:
                pass
        os.replace(staging_cookie, dest_cookie)
        os.replace(staging_local_state, dest_local_state)
    except OSError as error:
        outcome["reason"] = f"写入专用 profile 失败（{type(error).__name__}）"
        _cleanup_staging(staging_dir)
        return outcome
    _cleanup_staging(staging_dir)

    outcome.update({"copied": True, "skipped": False, "reason": ""})
    return outcome


def prepare_cdp_profile(copy_login_state=False, reset=False, source_profile=None, cdp_data_dir=None):
    """准备专用 CDP profile 目录（沿用上游目录结构；不再整库复制登录态）。

    ``copy_login_state`` 仅为兼容上游签名保留且不生效：登录态复制由
    ``maybe_copy_login_state`` / ``copy_boss_login_state`` 做 zhipin 域名过滤后安全完成。
    """
    cdp_data_dir = resolve_profile_dir(cdp_data_dir)
    cdp_default = os.path.join(cdp_data_dir, "Default")
    if reset and os.path.exists(cdp_data_dir):
        shutil.rmtree(cdp_data_dir)
    os.makedirs(cdp_default, exist_ok=True)
    return {
        "path": cdp_data_dir,
        "copied": 0,
        "reset": reset,
        "copy_login_state": False,
    }


def maybe_copy_login_state(browser="auto", profile_dir=None, copy_login_state=True):
    """setup 用：在安全前提下尝试把主浏览器 BOSS 登录态带入专用 profile。

    仅当以下条件全部满足才尝试复制：
    - ``copy_login_state`` 为真；
    - 主浏览器（对应默认 profile）未运行（运行中/无法确认 → 不复制）；
    - 专用 profile 尚无 BOSS 登录态（已有 → 不覆盖）、专用浏览器未在运行；
    - 主浏览器存在 zhipin 相关 Cookie 且 SQLite 过滤成功（只保留 zhipin 相关域名行）。
    返回 ``{"copied": bool, "note": str}``；``copied=True`` 仅表示成功复制并过滤（只含 zhipin 行）。
    """
    outcome = {"copied": False, "note": ""}
    if not copy_login_state:
        return outcome
    requested = normalize_browser_choice(browser) or "auto"
    kind, executable = resolve_browser(requested)
    if kind is None or not executable:
        return outcome  # 浏览器都找不到：ensure_boss_browser 会给出清晰错误
    label = browser_label(kind)
    profile_dir = resolve_profile_dir(profile_dir)

    # 先看专用 profile 是否已有登录态：已有则既不需要复制、也不应提示用户“手动登录”
    # （主浏览器是否运行与已有登录态无关；setup 成功时只复用即可）。
    if profile_has_boss_login(profile_dir):
        outcome["note"] = "专用 profile 已有 BOSS 登录态，未覆盖；可直接复用。"
        outcome["existing"] = True
        return outcome

    main_running = main_browser_running(kind, dedicated_profile_dir=profile_dir)
    if main_running is True:
        outcome["note"] = (
            f"检测到主 {label} 正在运行，未复制登录态（避免占用/锁定中的 Cookies）；"
            "请在专用浏览器窗口中手动登录 zhipin.com。"
        )
        return outcome
    if main_running is None:
        outcome["note"] = (
            "无法确认主浏览器是否在运行，为安全起见未复制登录态；"
            "请在专用浏览器窗口中手动登录 zhipin.com。"
        )
        return outcome

    dedicated_running = dedicated_profile_running(profile_dir)
    if dedicated_running is not False:
        outcome["note"] = (
            f"专用 {label} 浏览器正在运行或状态无法确认，未覆盖登录态；"
            "请直接在专用浏览器窗口中登录 zhipin.com。"
        )
        return outcome

    info = copy_boss_login_state(get_default_profile_dir(kind), profile_dir)
    if info["copied"]:
        outcome["copied"] = True
        outcome["note"] = (
            f"已尝试复用主 {label} 的 BOSS 登录态（仅复制 zhipin 相关域名 Cookies + Local State "
            "到专用 profile）；若未生效，请在专用浏览器窗口中登录 zhipin.com。"
        )
    else:
        reason = info.get("reason") or "未找到主浏览器登录态文件"
        outcome["note"] = (
            f"未复制主 {label} 登录态（{reason}）；请在专用浏览器窗口中手动登录 zhipin.com。"
        )
    return outcome


# ============================================================
# CDP 连接（上游实现 + 事件缓冲）
# ============================================================
class CDPSession:
    def __init__(self, cdp_port=DEFAULT_CDP_PORT):
        if not require_runtime_dependencies("requests", "websocket"):
            raise RuntimeError("缺少 CDP 运行依赖")
        self.cdp_port = int(cdp_port)
        resp = requests.get(f"http://127.0.0.1:{self.cdp_port}/json/version", timeout=10)
        ws_url = resp.json()["webSocketDebuggerUrl"]
        self.ws = websocket.create_connection(ws_url, timeout=60)
        self.mid = 0
        # CDP 事件缓冲：send() 等待命令响应期间到达的事件通知都会存这里，
        # 供 Network 域被动捕获使用（见 NetworkJoblistCapture）。
        self.events = []

    def send(self, method, params=None, sid=None, timeout=30):
        """发送 CDP 命令并等待匹配 id 的响应；期间到达的事件入 ``self.events`` 缓冲。"""
        self.mid += 1
        msg = {"id": self.mid, "method": method, "params": params or {}}
        if sid:
            msg["sessionId"] = sid
        self.ws.send(json.dumps(msg))

        start_time = time.time()
        max_retries = 1000
        for attempt in range(max_retries):
            elapsed = time.time() - start_time
            if elapsed > timeout:
                raise TimeoutError(
                    f"CDP send({method}) 超时 ({timeout}s), 已跳过 {attempt} 条不匹配消息"
                )
            try:
                raw = self.ws.recv()
            except websocket.WebSocketTimeoutException:
                raise TimeoutError(f"CDP WebSocket recv 超时, method={method}")
            try:
                response = json.loads(raw)
            except (json.JSONDecodeError, ValueError):
                log.debug("跳过非 JSON 消息: %s", str(raw)[:100])
                continue
            if response.get("id") == self.mid:
                return response
            event_name = response.get("method", "unknown")
            log.debug("缓冲事件消息 (id=%s, event=%s)", response.get("id"), event_name)
            self.events.append(response)
        raise TimeoutError(f"CDP send({method}) 在 {max_retries} 条消息内未找到匹配响应")

    def drain_events(self, duration):
        """在 duration 秒内持续接收并缓冲 CDP 事件；等待页面自身请求完成，不发送命令。"""
        deadline = time.time() + duration
        try:
            while True:
                remaining = deadline - time.time()
                if remaining <= 0:
                    return
                self.ws.settimeout(min(0.5, remaining))
                try:
                    raw = self.ws.recv()
                except websocket.WebSocketTimeoutException:
                    continue
                try:
                    response = json.loads(raw)
                except (json.JSONDecodeError, ValueError):
                    continue
                if "method" in response:
                    self.events.append(response)
        finally:
            self.ws.settimeout(60)

    def eval_js(self, js, sid):
        response = self.send("Runtime.evaluate", {"expression": js, "returnByValue": True}, sid)
        return response.get("result", {}).get("result", {}).get("value", None)

    def close(self):
        self.ws.close()


BACKGROUND_VISIBILITY_SCRIPT = (
    "Object.defineProperty(document, 'hidden', {get: () => false});"
    "Object.defineProperty(document, 'visibilityState', {get: () => 'visible'});"
    "Object.defineProperty(document, 'webkitHidden', {get: () => false});"
    "Object.defineProperty(document, 'webkitVisibilityState', {get: () => 'visible'});"
)


def create_page_session(cdp, background=True):
    """创建并 attach 一个 about:blank target（默认后台，不抢用户前台焦点）。

    后台页会被视为 hidden，BOSS 详情页渲染/无限滚动会被挡住；这里在注册可见性覆盖脚本
    之前先打开焦点仿真。交互式登录流程（wait_for_login / open_login_page）传 background=False
    以在前台新标签显示。
    """
    target = cdp.send("Target.createTarget", {"url": "about:blank", "background": background})
    target_id = target["result"]["targetId"]
    attached = cdp.send("Target.attachToTarget", {"targetId": target_id, "flatten": True})
    session_id = attached["result"]["sessionId"]
    if background:
        try:
            cdp.send("Emulation.setFocusEmulationEnabled", {"enabled": True}, session_id)
        except (websocket.WebSocketException, TimeoutError):
            log.debug("setFocusEmulationEnabled 失败，回退仅 JS 可见性覆盖", exc_info=True)
        cdp.send(
            "Page.addScriptToEvaluateOnNewDocument",
            {"source": BACKGROUND_VISIBILITY_SCRIPT},
            session_id,
        )
    return target_id, session_id


# ============================================================
# 被动捕获页面自身的列表 API 响应（Network 域旁听，不发额外请求）
# ============================================================
class NetworkJoblistCapture:
    """监听并捕获页面自身发出的 joblist API 响应。

    依赖 ``CDPSession.events`` 事件缓冲：send() 执行其它命令期间到达的 Network 事件已自动入缓冲，
    wait_next_response() 再补充等待窗口。
    """

    def __init__(self, cdp, sid):
        self.cdp = cdp
        self.sid = sid
        self._consumed = set()  # 已返回给调用方的 requestId

    def enable(self):
        self.cdp.send("Network.enable", {}, self.sid)

    def _next_completed(self):
        requests = {}
        finished = set()
        for event in self.cdp.events:
            method = event.get("method", "")
            params = event.get("params", {})
            if method == "Network.requestWillBeSent":
                if self._is_joblist_url(params.get("request", {}).get("url", "")):
                    requests[params.get("requestId")] = True
            elif method == "Network.loadingFinished":
                finished.add(params.get("requestId"))
        for request_id in requests:
            if request_id in finished and request_id not in self._consumed:
                return request_id
        return None

    @staticmethod
    def _is_joblist_url(url):
        return API_JOB_LIST_PATH in url

    def wait_next_response(self, timeout, trigger=None, poll=0.5):
        """等待下一个未消费的 joblist 响应并解析 JSON；超时未捕获返回 None。"""
        if trigger is not None:
            trigger()
        deadline = time.time() + timeout
        while time.time() < deadline:
            request_id = self._next_completed()
            if request_id is None:
                self.cdp.drain_events(min(poll, deadline - time.time()))
                continue
            self._consumed.add(request_id)
            body = self._fetch_body(request_id)
            if body is None:
                continue
            try:
                return json.loads(body)
            except (json.JSONDecodeError, ValueError) as error:
                log.warning("joblist 响应不是有效 JSON: %s", error)
        return None

    def _fetch_body(self, request_id):
        try:
            result = self.cdp.send("Network.getResponseBody", {"requestId": request_id}, self.sid)
        except (websocket.WebSocketException, TimeoutError) as error:
            log.debug("读取响应体失败 request=%s: %s", request_id, error)
            return None
        body = result.get("result", {}).get("body", "")
        if result.get("result", {}).get("base64Encoded"):
            try:
                body = base64.b64decode(body).decode("utf-8", errors="replace")
            except (ValueError, TypeError) as error:
                log.debug("响应体 base64 解码失败: %s", error)
                return None
        return body


# ============================================================
# 列表 API 映射（保留上游字段 + job_experience/job_degree/posted_at）
# ============================================================
def map_api_job(raw):
    """把 joblist.json 原始条目映射为统一 job 字典（上游字段 + 经验/学历/发布时间）。"""
    if not isinstance(raw, dict):
        return None

    encrypt_job_id = str(raw.get("encryptJobId") or "")
    encrypt_brand_id = str(raw.get("encryptBrandId") or "")
    return {
        "title": raw.get("jobName") or "",
        "salary": raw.get("salaryDesc") or "",
        "salary_source": "api" if raw.get("salaryDesc") else "api_empty",
        "location": "\u00b7".join(
            [
                raw.get("cityName") or "",
                raw.get("areaDistrict") or "",
                raw.get("businessDistrict") or "",
            ]
        ),
        "tags": " | ".join(
            t
            for t in (raw.get("jobExperience") or "", raw.get("jobDegree") or "")
            if t and t != "不限"
        ),
        "boss_name": raw.get("brandName") or "",
        "boss_title": raw.get("bossTitle") or "",
        "boss_active_status": map_list_boss_active_status(raw),
        "company_scale": raw.get("brandScaleName") or "",
        "company_stage": raw.get("brandStageName") or "",
        "company_industry": raw.get("brandIndustry") or "",
        "job_labels": " | ".join(raw.get("jobLabels") or []),
        "skills": " | ".join(raw.get("skills") or []),
        "security_id": raw.get("securityId") or "",
        "lid": raw.get("lid") or "",
        "encrypt_job_id": encrypt_job_id,
        "encrypt_boss_id": str(raw.get("encryptBossId") or ""),
        "encrypt_brand_id": encrypt_brand_id,
        "job_link": (
            DETAIL_URL_TEMPLATE.format(encrypt_job_id) if encrypt_job_id else ""
        ),
        "company_link": (
            COMPANY_URL_TEMPLATE.format(encrypt_brand_id) if encrypt_brand_id else ""
        ),
        "welfare": " | ".join(raw.get("welfareList") or []),
        # Strata 适配追加字段：原始经验/学历（上游 tags 会丢掉「不限」）与可选发布时间。
        "job_experience": raw.get("jobExperience") or "",
        "job_degree": raw.get("jobDegree") or "",
        "posted_at": extract_posted_at(raw),
    }


def map_api_jobs(data):
    """从捕获的 joblist 响应 JSON 提取映射后的职位列表。"""
    if not isinstance(data, dict):
        return []
    job_list = (data.get("zpData") or {}).get("jobList")
    if not isinstance(job_list, list):
        return []
    return [job for job in (map_api_job(item) for item in job_list) if job]


# ============================================================
# 登录探测（上游状态分类 + 被动探测）
# ============================================================
class LoginProbeStatus(Enum):
    """一次登录探测请求的结果。"""

    AVAILABLE = "available"
    UNAUTHENTICATED = "unauthenticated"
    RESTRICTED = "restricted"
    EMPTY = "empty"
    RESPONSE_ERROR = "response_error"


@dataclass(frozen=True)
class LoginProbeResult:
    """结构化登录探测结果（保留原始失败上下文）。"""

    status: LoginProbeStatus
    code: int | None = None
    message: str = ""
    retryable: bool = False


def classify_login_probe_response(data, http_status=200):
    """分类 BOSS 搜索响应：已登录（明文薪资）/ 未登录 / 风控限制 / 空 / 异常。"""
    if http_status == 401:
        return LoginProbeResult(LoginProbeStatus.UNAUTHENTICATED, message="HTTP 401")
    if http_status in (403, 429):
        return LoginProbeResult(LoginProbeStatus.RESTRICTED, message=f"HTTP {http_status}")
    if http_status != 200:
        return LoginProbeResult(
            LoginProbeStatus.RESPONSE_ERROR,
            message=f"HTTP {http_status}",
            retryable=http_status == 0 or http_status >= 500,
        )
    if not isinstance(data, dict):
        return LoginProbeResult(
            LoginProbeStatus.RESPONSE_ERROR,
            message="响应不是 JSON 对象",
            retryable=True,
        )

    raw_code = data.get("code")
    try:
        code = int(raw_code) if raw_code is not None else None
    except (TypeError, ValueError):
        code = None
    message = str(data.get("message") or data.get("msg") or "")

    if code in LOGIN_RESTRICTED_CODES:
        return LoginProbeResult(LoginProbeStatus.RESTRICTED, code=code, message=message)
    if code != 0:
        # code 不在已知风控码集合里时，再按 message 关键字兜底判定是否风控。
        if any(keyword in message for keyword in LOGIN_RESTRICTED_MESSAGE_KEYWORDS):
            return LoginProbeResult(LoginProbeStatus.RESTRICTED, code=code, message=message)
        return LoginProbeResult(LoginProbeStatus.RESPONSE_ERROR, code=code, message=message)

    zp_data = data.get("zpData")
    if not isinstance(zp_data, dict):
        return LoginProbeResult(
            LoginProbeStatus.RESPONSE_ERROR,
            code=code,
            message="响应缺少 zpData",
            retryable=True,
        )
    job_list = zp_data.get("jobList")
    if not isinstance(job_list, list):
        return LoginProbeResult(
            LoginProbeStatus.RESPONSE_ERROR,
            code=code,
            message="响应缺少 jobList",
            retryable=True,
        )
    if not job_list:
        return LoginProbeResult(LoginProbeStatus.EMPTY, code=code)
    if any(
        (job.get("salaryDesc") or "").strip()
        for job in job_list
        if isinstance(job, dict)
    ):
        return LoginProbeResult(LoginProbeStatus.AVAILABLE, code=code)
    return LoginProbeResult(LoginProbeStatus.UNAUTHENTICATED, code=code)


def is_logged_in_search_response(data):
    """仅当 BOSS 返回带明文薪资的岗位时才视为已登录。"""
    return classify_login_probe_response(data).status is LoginProbeStatus.AVAILABLE


def _probe_context(result):
    context = []
    if result.code is not None:
        context.append(f"code {result.code}")
    if result.message:
        context.append(result.message)
    return "，".join(context)


def describe_login_probe_result(result):
    """非 available 状态的可读说明（上游兼容）。"""
    suffix = f"（{_probe_context(result)}）" if _probe_context(result) else ""
    if result.status is LoginProbeStatus.UNAUTHENTICATED:
        return f"未检测到可用登录态{suffix}"
    if result.status is LoginProbeStatus.RESTRICTED:
        return f"BOSS 接口返回限制状态{suffix}"
    if result.status is LoginProbeStatus.EMPTY:
        return "探测样本没有职位，暂时无法确认登录态"
    return f"登录探测响应异常{suffix}"


def _login_probe_detail(result):
    """needs_login 场景的 detail（无嵌套括号，便于拼进统一中文文案）。"""
    context = _probe_context(result)
    if result.status is LoginProbeStatus.UNAUTHENTICATED:
        base = "未检测到可用登录态"
    elif result.status is LoginProbeStatus.RESTRICTED:
        base = "BOSS 接口返回限制状态"
    elif result.status is LoginProbeStatus.EMPTY:
        base = "探测样本没有职位，暂时无法确认登录态"
    else:
        base = "登录探测响应异常"
    return f"{base}：{context}" if context else base


def _search_response_error_detail(result):
    context = _probe_context(result)
    return "BOSS 搜索接口响应异常" + (f"：{context}" if context else "")


def probe_login_state(
    cdp,
    sid,
    query=LOGIN_PROBE_QUERY,
    city_code=LOGIN_PROBE_CITY,
    timeout=PROBE_CAPTURE_TIMEOUT,
):
    """导航搜索页并被动捕获页面自身的首次 joblist 响应，返回结构化登录态。"""
    capture = NetworkJoblistCapture(cdp, sid)
    capture.enable()

    def navigate():
        url = build_search_url(query, city_code, 1, {})
        cdp.send("Page.navigate", {"url": url}, sid)

    incr_request()
    data = capture.wait_next_response(timeout=timeout, trigger=navigate)
    if data is None:
        return LoginProbeResult(
            LoginProbeStatus.RESPONSE_ERROR,
            message="未捕获到页面自身的搜索响应",
            retryable=True,
        )
    return classify_login_probe_response(data)


def check_login_state(cdp_port=None):
    """通过 CDP 检测 BOSS 登录态（返回 LoginProbeResult；意外异常也归为 RESPONSE_ERROR）。"""
    port = resolve_cdp_port(cdp_port)
    cdp = None
    target_id = None
    try:
        cdp = CDPSession(port)
        target_id, sid = create_page_session(cdp)
        return probe_login_state(cdp, sid)
    except (
        getattr(requests, "RequestException", OSError) if requests is not None else OSError,
        KeyError,
        json.JSONDecodeError,
        TimeoutError,
        RuntimeError,
    ) as error:
        log.error("登录状态检测失败: %s", error)
        return LoginProbeResult(LoginProbeStatus.RESPONSE_ERROR, message=str(error))
    except Exception as error:  # websocket 等传输异常统一归类（期望内不抛）
        log.error("登录状态检测失败: %s", error)
        return LoginProbeResult(LoginProbeStatus.RESPONSE_ERROR, message=str(error))
    finally:
        if cdp is not None:
            if target_id is not None:
                try:
                    cdp.send("Target.closeTarget", {"targetId": target_id})
                except Exception:
                    log.debug("关闭登录探测 target 失败", exc_info=True)
            try:
                cdp.close()
            except Exception:
                log.debug("关闭登录探测 CDP 连接失败", exc_info=True)


def wait_for_login(cdp_port=None, timeout=DEFAULT_LOGIN_TIMEOUT, interval=3):
    """打开 BOSS 登录页并等待直到检测到明文薪资（上游轮询逻辑）；返回 bool。

    备注：调用方（setup_boss_login）负责整体墙钟时限，本函数只按传入 timeout 等待。
    """
    port = resolve_cdp_port(cdp_port)
    cdp = CDPSession(port)
    target_id, sid = create_page_session(cdp, background=False)
    cdp.send("Page.navigate", {"url": BOSS_LOGIN_URL}, sid)

    deadline = time.time() + max(0.0, float(timeout))
    logged_in = False
    attempt = 0
    transient_errors = 0
    print(f"等待 BOSS 登录完成（最长 {int(timeout)}s）", end="", flush=True)
    try:
        while time.time() <= deadline:
            query, city_code = LOGIN_PROBE_TARGETS[attempt % len(LOGIN_PROBE_TARGETS)]
            try:
                result = probe_login_state(cdp, sid, query=query, city_code=city_code)
            except CDP_TRANSIENT_EXCEPTIONS as error:
                # CDP 传输层瞬态异常（事件洪流冲掉响应、连接打嗝）按可重试错误处理。
                result = LoginProbeResult(
                    LoginProbeStatus.RESPONSE_ERROR,
                    message=f"CDP 传输层异常: {error}",
                    retryable=True,
                )
            except RuntimeError as error:
                print(f"\n❌ {error}")
                return False

            if result.status is LoginProbeStatus.AVAILABLE:
                logged_in = True
                print("\n✅ 已检测到 BOSS 登录态，且接口返回明文薪资")
                return True
            if result.status is LoginProbeStatus.RESTRICTED:
                print(f"\n❌ {describe_login_probe_result(result)}，已停止登录探测")
                print("   当前问题不是尚未登录；请先在专用浏览器中完成验证或稍后再试")
                return False
            if result.status is LoginProbeStatus.RESPONSE_ERROR:
                if not result.retryable:
                    print(f"\n❌ {describe_login_probe_result(result)}，已停止登录探测")
                    return False
                transient_errors += 1
                if transient_errors > LOGIN_PROBE_MAX_TRANSIENT_ERRORS:
                    print(f"\n❌ {describe_login_probe_result(result)}，连续异常次数过多")
                    return False
            else:
                transient_errors = 0

            print(".", end="", flush=True)
            remaining = deadline - time.time()
            if remaining <= 0:
                break
            delay = min(interval * (2 ** attempt), LOGIN_PROBE_MAX_INTERVAL, remaining)
            time.sleep(delay)
            attempt += 1
        print("\n❌ 等待登录超时")
        print("   专用浏览器会继续保持打开；登录后可重新运行采集")
        return False
    finally:
        if logged_in:
            try:
                cdp.send("Target.closeTarget", {"targetId": target_id})
            except Exception:
                log.debug("关闭登录页 target 失败", exc_info=True)
        try:
            cdp.close()
        except Exception:
            log.debug("关闭登录等待 CDP 连接失败", exc_info=True)


def login_failure_detail(cdp_port=None):
    """best-effort 探测一次登录态并返回可读中文 detail（供 setup 超时/失败时说明）。"""
    port = resolve_cdp_port(cdp_port)
    try:
        result = check_login_state(port)
    except Exception as error:  # check_login_state 本身已兜底，这里再防一层
        return f"登录探测失败：{error}"
    return _login_probe_detail(result)


def open_login_page(cdp_port=None):
    """尽力把前台新标签导航到 BOSS 登录页（不影响已有页面/数据）；失败返回 False，不抛异常。"""
    port = resolve_cdp_port(cdp_port)
    cdp = None
    try:
        if not is_cdp_ready(port):
            return False
        cdp = CDPSession(port)
        _target_id, sid = create_page_session(cdp, background=False)
        cdp.send("Page.navigate", {"url": BOSS_LOGIN_URL}, sid)
        log.info("已把 BOSS 专用浏览器前台页面导航到登录页: %s", BOSS_LOGIN_URL)
        return True
    except Exception as error:
        log.warning("打开 BOSS 登录页失败（忽略，不阻塞采集）：%s", error)
        return False
    finally:
        if cdp is not None:
            try:
                cdp.close()
            except Exception:
                log.debug("关闭登录页 CDP 连接失败", exc_info=True)


# ============================================================
# 详情页提取与校验（上游逻辑）
# ============================================================
class DetailExtractionError(ValueError):
    """渲染后的页面没有可用职位描述。"""


class DetailLoginRequiredError(DetailExtractionError):
    """详情页被登录墙截断（登录态过期/未登录）。"""


class DetailRateLimitedError(DetailExtractionError):
    """详情页被重定向到风控/验证页或提示访问频繁（限流）。"""


EXTRACT_DETAIL_JS = """
(function(){
    var pageText = document.body ? document.body.innerText : '';
    var tags = [];
    var benefitWords = ['五险','补充医疗','定期体检','带薪年假','年终奖','零食','餐补',
        '节日福利','加班补助','股票期权','员工旅游','交通补助','通讯补贴','团建',
        '生日福利','免费班车','全勤奖','包吃','弹性工作','下午茶','租房补贴',
        '体检','健身','文化','充电假','司龄假','红包','能量补贴','社团','三薪',
        '绩效','底薪','保底','活动基金','学习基金','节日礼品','无障碍'];
    var noiseWords = ['BOSS直聘','boss','BOSS','来自BOSS直聘','金','金币'];
    function isBenefit(t) {
        if (t === '...' || t.length > 15 || t.length < 2) return true;
        for (var i = 0; i < benefitWords.length; i++) {
            if (t.includes(benefitWords[i])) return true;
        }
        for (var i = 0; i < noiseWords.length; i++) {
            if (t === noiseWords[i] || t.includes(noiseWords[i])) return true;
        }
        return false;
    }
    document.querySelectorAll('.job-tags .tag-all span, .job-keyword-list span').forEach(function(s){
        var t = s.innerText.trim();
        if(t && !isBenefit(t)) tags.push(t);
    });
    var jd = '';
    var sections = document.querySelectorAll('.job-detail-section, .job-sec');
    for (var i = 0; i < sections.length; i++) {
        var text = (sections[i].innerText || '').trim();
        if (text.indexOf('职位描述') !== -1 && text.length > jd.length) {
            jd = text;
        }
    }
    return JSON.stringify({
        jd: jd,
        page_text: pageText.substring(0, 12000),
        tags: tags,
        url: location.href
    });
})()
"""


def _normalize_detail_whitespace(text):
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").splitlines()]
    normalized = "\n".join(lines).strip()
    normalized = re.sub(r"\n{3,}", "\n\n", normalized)
    return re.sub(r"[ \t]{2,}", " ", normalized)


def _looks_like_navigation_page(text):
    return (
        DETAIL_DESCRIPTION_MARKER not in text
        and "无障碍专区" in text
        and "首页" in text
        and "职位" in text
        and "公司" in text
    )


def _is_boss_activity_line(text):
    """True for recruiter activity labels like「在线」「今日活跃」。"""
    return text == "在线" or text.endswith("活跃")


def map_list_boss_active_status(job):
    """Map list-API job fields to ``boss_active_status``（优先 activeTimeDesc，否则 bossOnline→在线）。"""
    if not isinstance(job, dict):
        return ""
    desc = str(job.get("activeTimeDesc") or "").strip()
    if desc:
        return desc
    if job.get("bossOnline"):
        return "在线"
    return ""


def resolve_boss_active_status(list_status="", detail_status=""):
    """Prefer detail activity text; fall back to list mapping result."""
    detail = str(detail_status or "").strip()
    if detail:
        return detail
    return str(list_status or "").strip()


def _recruiter_footer_info(lines):
    """定位招聘者卡片页脚与活跃状态；返回 (footer_start, boss_active_status)。"""
    stripped_lines = [line.strip() for line in lines]
    end = len(stripped_lines)
    while end and not stripped_lines[end - 1]:
        end -= 1

    def card_info(card_end):
        while card_end and not stripped_lines[card_end - 1]:
            card_end -= 1
        if card_end < 4 or stripped_lines[card_end - 2] != "·":
            return None, ""
        activity_or_name = stripped_lines[card_end - 4]
        has_activity_line = _is_boss_activity_line(activity_or_name)
        if has_activity_line:
            start = card_end - 5
            status = activity_or_name
        else:
            start = card_end - 4
            status = ""
        if start < 0:
            return None, ""
        return start, status

    for marker in (DETAIL_COMPETITIVENESS_MARKER, DETAIL_SAFETY_MARKER):
        try:
            marker_index = stripped_lines.index(marker)
        except ValueError:
            continue
        start, status = card_info(marker_index)
        if start is not None:
            return start, status
    return card_info(end)


def _recruiter_footer_start(lines):
    start, _status = _recruiter_footer_info(lines)
    return start


def extract_detail_fields(extracted, min_length=MIN_DETAIL_TEXT_LENGTH):
    """校验并返回 ``{"jd": str, "boss_active_status": str}``；不合格抛 DetailExtractionError。"""
    if not isinstance(extracted, dict):
        raise DetailExtractionError("detail extractor returned non-dict")

    raw_jd = str(extracted.get("jd") or "")
    page_text = str(extracted.get("page_text") or "")
    diagnostic_text = "\n".join((raw_jd, page_text))

    if DETAIL_LOGIN_MARKER in diagnostic_text:
        raise DetailLoginRequiredError(
            "detail page is truncated at the login wall; refresh the BOSS login session"
        )
    if _looks_like_navigation_page(diagnostic_text):
        raise DetailExtractionError("detail page rendered navigation chrome without a JD")

    text = raw_jd
    if not text and DETAIL_DESCRIPTION_MARKER in page_text:
        text = page_text
    if DETAIL_DESCRIPTION_MARKER in text:
        text = text.split(DETAIL_DESCRIPTION_MARKER, 1)[1]

    lines = text.replace("\r\n", "\n").splitlines()
    footer_start, boss_active_status = _recruiter_footer_info(lines)
    if footer_start is not None:
        lines = lines[:footer_start]
    else:
        for index, line in enumerate(lines):
            if line.strip() == DETAIL_SAFETY_MARKER:
                lines = lines[:index]
                break

    jd = _normalize_detail_whitespace("\n".join(lines))
    if len(jd) < min_length:
        raise DetailExtractionError(
            f"job description too short after validation: {len(jd)} < {min_length}"
        )
    return {"jd": jd, "boss_active_status": boss_active_status}


def extract_job_description(extracted, min_length=MIN_DETAIL_TEXT_LENGTH):
    """Return validated JD text without BOSS page chrome."""
    return extract_detail_fields(extracted, min_length=min_length)["jd"]


def build_detail_record(job, extracted):
    """上游详情记录结构（保留兼容；适配层只用 job_link + jd）。"""
    link = job.get("job_link", "")
    boss_active_status = resolve_boss_active_status(
        list_status=job.get("boss_active_status", ""),
        detail_status=extracted.get("boss_active_status", ""),
    )
    return {
        "job_id": job.get("job_id", ""),
        "title": job.get("title", ""),
        "company": job.get("boss_name", ""),
        "salary": job.get("salary", ""),
        "salary_source": job.get("salary_source", ""),
        "location": job.get("location", ""),
        "boss_active_status": boss_active_status,
        "tags_list": job.get("tags", ""),
        "job_link": link,
        "link": link,
        "skill_tags": extracted.get("tags", []),
        "jd": extracted.get("jd", ""),
    }


# ============================================================
# 请求计数护栏 / 原子写 / 调度节拍
# ============================================================
def reset_request_counter():
    global _request_counter
    _request_counter = 0


def incr_request():
    """递增全局请求计数，达到上限时抛出 RuntimeError（防失控护栏）。"""
    global _request_counter
    _request_counter += 1
    if _request_counter > MAX_API_REQUESTS:
        raise RuntimeError(f"已达到单次最大请求数 {MAX_API_REQUESTS}，停止抓取")
    if _request_counter >= MAX_API_REQUESTS * 0.8:
        log.warning("请求次数接近上限: %s/%s", _request_counter, MAX_API_REQUESTS)


def _atomic_write_json(path, payload):
    """先写临时文件再原子替换，避免进程中断留下半截 JSON。"""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp_path = f"{path}.tmp{os.getpid()}"
    try:
        with open(tmp_path, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def human_scroll(cdp, sid, to_bottom=False):
    """列表页人类化滚动：随机次数/距离/停顿，偶尔回滚；to_bottom=True 时最后滚到底触发加载。"""
    total_scrolls = random.randint(3, 6)
    for _ in range(total_scrolls):
        if random.random() < 0.15:
            delta = -random.randint(50, 150)
        else:
            delta = random.randint(150, 500)
        cdp.eval_js(f"window.scrollBy(0,{delta})", sid)
        if random.random() < 0.3:
            time.sleep(random.uniform(2.0, 4.0))
        else:
            time.sleep(random.uniform(0.5, 1.5))
    if to_bottom:
        cdp.eval_js("window.scrollTo(0, document.body.scrollHeight); void 0;", sid)


def human_scroll_detail(cdp, sid):
    """详情页人类化滚动（上游节拍：3–7 次，200–600px，偶尔回看）。"""
    scroll_count = random.randint(3, 7)
    for _ in range(scroll_count):
        if random.random() < 0.12:
            delta = -random.randint(80, 200)
        else:
            delta = random.randint(200, 600)
        cdp.eval_js(f"window.scrollBy(0,{delta})", sid)
        if random.random() < 0.35:
            time.sleep(random.uniform(2.0, 5.0))
        else:
            time.sleep(random.uniform(0.8, 1.8))


def human_mouse_jitter(cdp, sid):
    """偶尔移动鼠标位置，模拟人在页面上活动。"""
    if random.random() < 0.4:
        x = random.randint(100, 800)
        y = random.randint(100, 600)
        cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y}, sid)


# ============================================================
# 列表抓取（薄封装：保留上游被动捕获 / 滚动 / 限速 / 登录门，返回结构化错误）
# ============================================================
def search_jobs(keyword, city, max_pages=3, cdp_port=None, output_path=None):
    """搜索一个关键词 + 城市，返回映射后的岗位列表（上游 map_api_job 形状 + Strata 追加字段）。

    机制与上游 ``scrape_list`` 一致：打开搜索页 → 被动旁听页面自身 joblist 响应 → 滚动加载翻页
    （12–22s 间隔）→ 首响应登录/风控门。不同点：
    - 不打印/不写 diff 基准；仅当给定 ``output_path``（默认写系统临时结果目录）时落快照；
    - 首响应捕获失败抛 ``BossSearchError``（上游会静默当空结果）；登录/风控抛 ``BossLoginError``；
      CDP 端点不可用/传输异常抛 ``BossCDPError``；
    - 翻页中途捕获失败/响应异常：保留已抓页并停止（不丢弃已抓到数据）；翻页时遇到登录/风控门
      仍抛 ``BossLoginError``（由上层归 needs_login）。
    """
    port = resolve_cdp_port(cdp_port)
    if not require_runtime_dependencies("requests", "websocket"):
        raise BossCDPError("缺少 CDP 运行依赖（requests / websocket-client）")
    try:
        city_name, city_code = resolve_city(city)
    except CityResolutionError as error:
        raise BossSearchError(str(error)) from error
    try:
        max_pages = int(max_pages)
    except (TypeError, ValueError):
        max_pages = 3
    max_pages = max(1, min(max_pages, MAX_PAGES))
    reset_request_counter()

    try:
        cdp = CDPSession(port)
    except Exception as error:
        raise BossCDPError(f"无法连接 BOSS 专用浏览器 CDP 端口 {port}：{error}") from error

    all_jobs = []
    seen = set()
    target_id = None
    page_warnings = []
    try:
        target_id, sid = create_page_session(cdp)
        capture = NetworkJoblistCapture(cdp, sid)
        capture.enable()
        for page in range(1, max_pages + 1):
            if page == 1:
                url = build_search_url(keyword, city_code, page, {})

                def trigger_navigate():
                    cdp.send("Page.navigate", {"url": url}, sid)
                    time.sleep(random.uniform(2, 4))

                data = capture.wait_next_response(timeout=PROBE_CAPTURE_TIMEOUT, trigger=trigger_navigate)
                incr_request()
                if data is None:
                    raise BossSearchError("未捕获到 BOSS 搜索页自身的职位响应（可能被重定向到验证/登录页）")
                gate = classify_login_probe_response(data)
                if gate.status in (LoginProbeStatus.UNAUTHENTICATED, LoginProbeStatus.RESTRICTED):
                    raise BossLoginError(_login_probe_detail(gate), gate)
                if gate.status is LoginProbeStatus.RESPONSE_ERROR:
                    raise BossSearchError(_search_response_error_detail(gate))
            else:
                human_scroll(cdp, sid, to_bottom=True)
                data = capture.wait_next_response(timeout=20)
                incr_request()
                if data is None:
                    page_warnings.append(
                        f"第 {page} 页未捕获到职位响应，保留已抓到的 {len(all_jobs)} 条"
                    )
                    break
                gate = classify_login_probe_response(data)
                if gate.status in (LoginProbeStatus.UNAUTHENTICATED, LoginProbeStatus.RESTRICTED):
                    raise BossLoginError(_login_probe_detail(gate), gate)
                if gate.status is LoginProbeStatus.RESPONSE_ERROR:
                    page_warnings.append(
                        f"第 {page} 页响应异常（{_search_response_error_detail(gate)}），保留已抓到的 {len(all_jobs)} 条"
                    )
                    break

            jobs = map_api_jobs(data) if isinstance(data, dict) else []
            reached_end = isinstance(data, dict) and (data.get("zpData") or {}).get("hasMore") is False
            for job in jobs:
                key = job.get("job_link") or job.get("title") or ""
                if not key or key in seen:
                    continue
                seen.add(key)
                job["job_id"] = hashlib.md5(key.encode("utf-8")).hexdigest()[:16]
                all_jobs.append(job)
            log.info(
                "BOSS 搜索「%s」/ %s 第 %d 页：本页 %d 条，累计 %d 条",
                keyword,
                city_name,
                page,
                len(jobs),
                len(all_jobs),
            )
            if not jobs or reached_end:
                break
            if page < max_pages:
                gap = random.uniform(12, 22)
                log.info("BOSS 翻页等待 %.0fs（关键词「%s」，城市 %s）...", gap, keyword, city_name)
                time.sleep(gap)
    except (BossLoginError, BossSearchError, BossCDPError):
        raise
    except CDP_TRANSIENT_EXCEPTIONS as error:
        raise BossCDPError(f"CDP 传输异常，BOSS 搜索中止：{error}") from error
    except RuntimeError as error:
        raise BossSearchError(f"BOSS 搜索中止：{error}") from error
    finally:
        if target_id is not None:
            try:
                cdp.send("Target.closeTarget", {"targetId": target_id})
            except Exception:
                log.debug("关闭 BOSS 搜索页 target 失败", exc_info=True)
        try:
            cdp.close()
        except Exception:
            log.debug("关闭 BOSS 搜索 CDP 连接失败", exc_info=True)

    if page_warnings:
        log.warning("；".join(page_warnings))
    if output_path is None:
        output_path = _default_result_path("jobs")
    if output_path:
        try:
            _atomic_write_json(
                output_path,
                {
                    "keyword": keyword,
                    "city": city_name,
                    "total": len(all_jobs),
                    "scraped_at": datetime.now().isoformat(timespec="seconds"),
                    "jobs": all_jobs,
                },
            )
        except OSError as error:
            log.warning("写 BOSS 搜索快照失败（忽略）：%s", error)
    return all_jobs


# ============================================================
# 详情抓取（薄封装：保留每详情新 CDP session / 渲染等待 / 滚动 / 间隔；限流与登录墙分类）
# ============================================================
def _detail_stop_reason(extracted):
    """在 JD 提取失败后识别登录墙/限流验证页；返回 ``("login"|"rate_limit"|None, detail)``。"""
    if not isinstance(extracted, dict):
        return None, ""
    page_text = str(extracted.get("page_text") or "")
    jd = str(extracted.get("jd") or "")
    url = str(extracted.get("url") or "")
    diagnostic = f"{jd}\n{page_text}"
    low_url = url.lower()
    if DETAIL_LOGIN_MARKER in diagnostic or any(marker in low_url for marker in DETAIL_LOGIN_URL_MARKERS):
        return "login", "抓取详情时登录态已过期：页面被登录墙截断或重定向到登录页"
    if any(marker in low_url for marker in DETAIL_RISK_URL_MARKERS):
        return "rate_limit", "详情页触发限流：被重定向到安全验证/风控页"
    if any(keyword in page_text for keyword in DETAIL_RISK_TEXT_KEYWORDS):
        return "rate_limit", "详情页触发限流：页面提示访问频繁/需要安全验证"
    return None, ""


def _empty_detail_summary():
    return {
        "details": [],
        "attempted": 0,
        "failed": 0,
        "cdpFailures": 0,
        "loginExpired": False,
        "rateLimited": False,
        "error": None,
        "errors": [],
    }


def fetch_details(jobs, max_details=None, cdp_port=None, output_path=None):
    """抓取岗位详情 JD（上游 scrape_details 的结构化薄封装），返回摘要字典：

    ``{"details": [...], "attempted": int, "failed": int, "cdpFailures": int,
       "loginExpired": bool, "rateLimited": bool, "error": str|None, "errors": [...]}``

    - ``details``：上游 ``build_detail_record`` 记录（含 ``job_link`` / ``jd`` / ``skill_tags`` 等），
      按传入顺序；失败/被跳过的岗位不出现（上层用空 JD 走 match）。
    - ``attempted``：实际尝试的详情页数量（受 ``max_details`` 截断；上层据此填 detailUsed）。
    - ``failed``：JD 缺失/校验失败被跳过的数量（上游行为：跳过并继续，不视为错误）。
    - ``cdpFailures``：CDP/连接异常导致没拿到详情的数量（计入请求失败，partial/failed 规则）。
    - ``loginExpired``：详情页登录墙截断 → 停止后续详情并保留已抓详情（上层归 needs_login）。
    - ``rateLimited``：详情页 302/风控验证/访问频繁 → 停止后续详情（上层置 rateLimited + partial）。
    - 每个详情新开 CDP session/target（保持上游每详情独立会话），加载后等 5–10s、滚动/鼠标活动，
      再提取；详情之间间隔 10–25s，**最后一个详情后不再等待**。
    - 只写临时目录（``output_path`` 或 STRATA_BOSS_RESULT_DIR/系统临时目录），不写 repo/用户目录。
    """
    port = resolve_cdp_port(cdp_port)
    summary = _empty_detail_summary()
    targets = list(jobs or [])
    if max_details is not None:
        try:
            cap = int(max_details)
        except (TypeError, ValueError):
            cap = 0
        if cap <= 0:
            return summary
        targets = targets[:cap]
    if not targets:
        return summary
    if not require_runtime_dependencies("requests", "websocket"):
        summary["cdpFailures"] = len(targets)
        summary["error"] = "缺少 CDP 运行依赖（requests / websocket-client）"
        summary["errors"].append(summary["error"])
        return summary

    if output_path is None:
        output_path = _default_result_path("details")
    write_path = str(output_path) if output_path else ""
    if write_path:
        try:
            os.makedirs(os.path.dirname(write_path) or ".", exist_ok=True)
        except OSError as error:
            log.warning("无法创建 BOSS 详情临时目录（改为不落盘）：%s", error)
            write_path = ""

    results = []
    seen_links = set()
    reset_request_counter()
    total_attemptable = len(targets)

    for index, job in enumerate(targets):
        if not isinstance(job, dict):
            summary["failed"] += 1
            continue
        link = str(job.get("job_link") or "")
        if not link:
            summary["failed"] += 1
            continue
        if link in seen_links:
            continue
        seen_links.add(link)
        summary["attempted"] += 1
        title = str(job.get("title") or "")
        company = str(job.get("boss_name") or "")

        ws = None
        target_id = None
        succeeded = False
        try:
            ws = CDPSession(port)
            target_id, sid = create_page_session(ws)
            detail_url = build_detail_url(job)
            log.info("BOSS 详情 [%d/%d] %s - %s", index + 1, total_attemptable, company, title)
            ws.send("Page.navigate", {"url": detail_url}, sid)
            time.sleep(random.uniform(5, 10))
            human_scroll_detail(ws, sid)
            human_mouse_jitter(ws, sid)
            try:
                incr_request()
            except RuntimeError as error:
                summary["error"] = f"详情抓取中止：{error}"
                summary["errors"].append(summary["error"])
                summary["failed"] += 1
                break

            val = ws.eval_js(EXTRACT_DETAIL_JS, sid)
            try:
                extracted = json.loads(val) if isinstance(val, str) else {"jd": "", "tags": []}
            except (json.JSONDecodeError, ValueError, TypeError):
                extracted = {"jd": "", "tags": []}
            if not isinstance(extracted, dict):
                extracted = {"jd": "", "tags": []}

            # 先判断登录墙/限流页（只在提取失败时才会命中；正常 JD 文本出现验证类词不误判）。
            stop_kind, stop_detail = _detail_stop_reason(extracted)
            if stop_kind is not None:
                try:
                    extract_detail_fields(extracted)  # 若实际有合法 JD，则以 JD 为准
                except DetailExtractionError:
                    if stop_kind == "login":
                        summary["loginExpired"] = True
                        summary["error"] = stop_detail
                        summary["errors"].append(stop_detail)
                        log.warning("BOSS 详情登录态过期，停止后续详情：%s", stop_detail)
                        break
                    summary["rateLimited"] = True
                    summary["error"] = stop_detail
                    summary["errors"].append(stop_detail)
                    log.warning("BOSS 详情触发限流，停止后续详情：%s", stop_detail)
                    break

            try:
                fields = extract_detail_fields(extracted)
                extracted["jd"] = fields["jd"]
                extracted["boss_active_status"] = resolve_boss_active_status(
                    list_status=job.get("boss_active_status", ""),
                    detail_status=fields["boss_active_status"],
                )
            except DetailLoginRequiredError as error:
                summary["loginExpired"] = True
                summary["error"] = "抓取详情时登录态已过期：页面被登录墙截断"
                summary["errors"].append(summary["error"])
                log.warning("BOSS 详情登录态过期（%s）：%s", title, error)
                break
            except DetailExtractionError as error:
                # 上游行为：JD 缺失/校验失败 → 跳过并继续；对应岗位由上层用空 JD 走 match。
                summary["failed"] += 1
                log.warning("跳过无效 BOSS 详情页 %s：%s", link, error)
                continue

            record = build_detail_record(job, extracted)
            record["job_id"] = job.get("job_id") or record.get("job_id") or ""
            results.append(record)
            succeeded = True
            log.info("BOSS 详情 JD: %d 字（%s）", len(extracted.get("jd", "")), title)
            if write_path:
                try:
                    _atomic_write_json(write_path, results)
                except OSError as error:
                    log.warning("写 BOSS 详情临时快照失败（忽略）：%s", error)
        except (BossLoginError, BossSearchError, BossCDPError):
            raise
        except Exception as error:
            # CDP/连接/超时等异常：记为 cdpFailures，继续下一个详情（不再 sleep）。
            summary["cdpFailures"] += 1
            message = f"详情抓取 CDP 异常（{title or link}）：{type(error).__name__}: {error}"
            summary["errors"].append(message)
            if not summary["error"]:
                summary["error"] = message
            log.warning(message)
            succeeded = False
            continue
        finally:
            if ws is not None:
                if target_id is not None:
                    try:
                        ws.send("Target.closeTarget", {"targetId": target_id})
                    except Exception:
                        log.debug("关闭 BOSS 详情 target 失败", exc_info=True)
                try:
                    ws.close()
                except Exception:
                    log.debug("关闭 BOSS 详情 CDP 连接失败", exc_info=True)

        if succeeded:
            # 详情间隔 10–25s；最后一个待抓详情后不再 sleep（上游尾部 23s 空等已去掉）。
            has_more = any(
                str(next_job.get("job_link") or "")
                and str(next_job.get("job_link")) not in seen_links
                for next_job in targets[index + 1 :]
                if isinstance(next_job, dict)
            )
            if has_more:
                gap = random.uniform(10, 25)
                log.info("BOSS 详情间隔等待 %.0fs...", gap)
                time.sleep(gap)

    summary["details"] = results
    if write_path:
        try:
            _atomic_write_json(write_path, results)
        except OSError as error:
            log.warning("写 BOSS 详情临时快照失败（忽略）：%s", error)
    return summary


# ============================================================
# CDP 就绪等待 / 浏览器确保（run 与 setup 共用；只复用或启动，不 kill）
# ============================================================
def is_cdp_ready(cdp_port):
    """CDP 端口是否已就绪（GET /json/version 200）。"""
    if not require_runtime_dependencies("requests"):
        return False
    try:
        resp = requests.get(f"http://127.0.0.1:{int(cdp_port)}/json/version", timeout=2)
        return resp.status_code == 200
    except Exception:
        return False


def cdp_browser_kind(cdp_port):
    """从 /json/version 的 Browser 字段识别正在提供 CDP 的浏览器：edge / chrome / None。"""
    if not require_runtime_dependencies("requests"):
        return None
    try:
        resp = requests.get(f"http://127.0.0.1:{int(cdp_port)}/json/version", timeout=2)
        if resp.status_code != 200:
            return None
        data = resp.json()
        browser = str((data or {}).get("Browser") or "").lower()
        if "edg/" in browser or "edge" in browser or "edg" in browser:
            return "edge"
        if "chrome" in browser or "chromium" in browser:
            return "chrome"
        return None
    except Exception:
        return None


def wait_for_cdp(cdp_port, timeout=30):
    """轮询等待 CDP 就绪，最多 timeout 秒；就绪返回 True。"""
    deadline = time.time() + max(0.0, float(timeout))
    while True:
        if is_cdp_ready(cdp_port):
            log.info("CDP 已就绪 (端口 %s)", cdp_port)
            return True
        remaining = deadline - time.time()
        if remaining <= 0:
            log.warning("等待 CDP 就绪超时 (%ss, 端口 %s)", timeout, cdp_port)
            return False
        time.sleep(min(0.5, remaining))


def _cdp_owner_problem(cdp_port, profile_dir, requested, serving):
    """核对 CDP 端口是否由本专用 profile/期望浏览器提供；冲突时返回中文错误，不关闭任何进程。"""
    if requested in ("edge", "chrome") and serving and serving != requested:
        return (
            f"CDP 端口 {cdp_port} 正由 {browser_label(serving)} 提供，而非 {browser_label(requested)}；"
            "为避免干扰你正在使用的浏览器，不会自动关闭它；请关闭占用该端口的浏览器后重试，或改用其他 cdp_port。"
        )
    commands = browser_commands_for_cdp_port(cdp_port)
    if commands:
        dirs = [d for d in (extract_user_data_dir(command) for command in commands) if d]
        if not dirs or not any(path_is_same_profile(d, profile_dir) for d in dirs):
            return (
                f"CDP 端口 {cdp_port} 已被其他浏览器 profile 占用（期望专用 profile：{profile_dir}）。"
                "为避免干扰你正在使用的浏览器，不会自动关闭它；请关闭占用该端口的浏览器后重试，或改用其他 cdp_port。"
            )
    else:
        # 取不到进程命令行（权限/查询失败）时无法核对 profile；端口已就绪则直接复用，避免误伤专用窗口。
        log.warning("未能读取 CDP 端口 %s 的浏览器进程命令行，跳过专用 profile 核对（端口已就绪，直接复用）", cdp_port)
    return None


def ensure_boss_browser(
    browser="auto",
    cdp_port=None,
    profile_dir=None,
    wait_timeout=30,
    strict_owner=True,
):
    """确保专用浏览器在 CDP 端口运行：已在运行则复用，未运行则启动并等待 CDP 就绪（不等待登录）。

    返回 ``{"ok", "cdpReady", "launched", "browser", "profileDir", "message"}``。
    - 复用已就绪实例时 ``strict_owner=True`` 会核对浏览器类型与专用 profile 归属，冲突只报错、
      绝不关闭/结束已有浏览器；
    - 未就绪时解析浏览器（auto：Windows 优先 Edge；否则优先 Chrome）→ 准备专用 profile →
      detached 启动可见窗口 → 最长 ``wait_timeout`` 秒等 CDP 就绪；
    - 期望内失败（无浏览器/启动失败/CDP 超时/端口被占）返回 ok=False + 中文 message，不抛异常。
    """
    port = resolve_cdp_port(cdp_port)
    profile_dir = resolve_profile_dir(profile_dir)
    requested = normalize_browser_choice(browser)
    outcome = {
        "ok": False,
        "cdpReady": False,
        "launched": False,
        "browser": None,
        "profileDir": profile_dir,
        "message": "",
    }
    if requested is None:
        outcome["message"] = f"不支持的浏览器选项：{browser!r}（可选 auto / edge / chrome）"
        return outcome

    if is_cdp_ready(port):
        serving = cdp_browser_kind(port)
        if strict_owner:
            problem = _cdp_owner_problem(port, profile_dir, requested, serving)
            if problem:
                outcome.update(
                    {
                        "cdpReady": True,
                        "browser": serving or (requested if requested in ("edge", "chrome") else None),
                        "message": problem,
                    }
                )
                return outcome
        kind = serving or (requested if requested in ("edge", "chrome") else None)
        if kind is None:
            kind, _executable = resolve_browser(requested)
        outcome.update(
            {
                "ok": True,
                "cdpReady": True,
                "browser": kind,
                "message": f"复用已运行的 BOSS 专用浏览器（CDP 端口 {port}）",
            }
        )
        return outcome

    try:
        wait_timeout = max(0, int(wait_timeout))
    except (TypeError, ValueError):
        wait_timeout = 30
    kind, executable = resolve_browser(requested)
    if kind is None:
        outcome["message"] = "未找到可用的 Chrome 或 Microsoft Edge 浏览器，请先安装 Chrome/Edge 后重试。"
        return outcome
    outcome["browser"] = kind
    if not executable:
        outcome["message"] = (
            f"未找到 {browser_label(kind)} 可执行文件，请先安装 {browser_label(kind)} 后重试。"
        )
        return outcome
    try:
        prepare_cdp_profile(copy_login_state=False, cdp_data_dir=profile_dir)
    except OSError as error:
        outcome["message"] = f"无法创建 BOSS 专用 profile 目录（{profile_dir}）：{error}"
        return outcome
    command = build_launch_command(executable, port, profile_dir)
    try:
        launch_browser(command)
    except OSError as error:
        outcome["message"] = f"启动 {browser_label(kind)} 失败：{error}"
        return outcome
    outcome["launched"] = True
    if wait_timeout <= 0:
        outcome["message"] = (
            f"已启动 {browser_label(kind)}，但剩余等待时间为 0，CDP 端口 {port} 尚未就绪。"
        )
        return outcome
    if not wait_for_cdp(port, timeout=wait_timeout):
        outcome["message"] = (
            f"已启动 {browser_label(kind)}，但 CDP 端口 {port} 在 {wait_timeout} 秒内未就绪；"
            "端口可能被占用，或已有使用同一专用 profile 的浏览器窗口在运行，请关闭后重试。"
        )
        return outcome
    outcome.update(
        {
            "ok": True,
            "cdpReady": True,
            "launched": True,
            "message": f"已启动 {browser_label(kind)} 专用浏览器（CDP 端口 {port}）",
        }
    )
    return outcome


__all__ = [
    "BossError",
    "BossCDPError",
    "BossSearchError",
    "BossLoginError",
    "CityResolutionError",
    "CDPSession",
    "DetailExtractionError",
    "DetailLoginRequiredError",
    "DetailRateLimitedError",
    "NetworkJoblistCapture",
    "LoginProbeResult",
    "LoginProbeStatus",
    "browser_label",
    "build_detail_record",
    "build_detail_url",
    "build_launch_command",
    "build_search_url",
    "cdp_browser_kind",
    "check_login_state",
    "classify_login_probe_response",
    "copy_boss_login_state",
    "create_page_session",
    "describe_login_probe_result",
    "ensure_boss_browser",
    "extract_detail_fields",
    "extract_job_description",
    "extract_posted_at",
    "fetch_details",
    "find_browser_executable",
    "get_default_profile_dir",
    "is_cdp_ready",
    "launch_browser",
    "login_failure_detail",
    "dedicated_profile_running",
    "is_boss_cookie_host",
    "main_browser_running",
    "map_api_job",
    "map_api_jobs",
    "maybe_copy_login_state",
    "normalize_browser_choice",
    "open_login_page",
    "prepare_cdp_profile",
    "profile_has_boss_login",
    "resolve_browser",
    "resolve_cdp_port",
    "resolve_city",
    "resolve_profile_dir",
    "resolve_result_dir",
    "search_jobs",
    "wait_for_cdp",
    "wait_for_login",
]
