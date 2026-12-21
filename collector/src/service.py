"""空闲时等待任务的内部采集服务；不提供任意命令或外部调度能力。"""
import json
import logging
import os
import threading
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .__main__ import run_collection
from .config import ConfigError, validate_config
from .ingest import request_scoring
from .sources.boss import setup_boss_login

log = logging.getLogger("service")

HOST = os.environ.get("COLLECTOR_HOST", "127.0.0.1")
PORT = int(os.environ.get("COLLECTOR_PORT", "8787"))
TASKS: dict[str, dict] = {}
LATEST_ID: str | None = None
STATE_LOCK = threading.Lock()
# 独立于 STATE_LOCK：/boss/setup 会阻塞等待用户在浏览器里登录（默认最长 270s，请求可设 30~600s），
# 期间不能挡住 /runs/latest 等查询；只给登录窗口本身互斥，并在等待期间拒绝启动新采集（见 start_task）。
SETUP_LOCK = threading.Lock()
BOSS_SETUP_RUNNING_ERROR = "采集任务运行中，请等待本轮采集结束后再打开 BOSS 登录窗口"
BOSS_SETUP_BUSY_ERROR = "已有 BOSS 登录窗口正在打开，请稍候"
BOSS_SETUP_IN_PROGRESS_ERROR = "正在等待 BOSS 登录，请登录完成后再开始采集"


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def snapshot(task: dict) -> dict:
    return json.loads(json.dumps(task))


def execute(task_id: str, config: dict | None) -> None:
    try:
        report = run_collection(config)
        collection_status = report.pop("status")
        scoring = {"status": "skipped" if collection_status == "all_disabled" else "started"}
        if collection_status != "all_disabled":
            try:
                result = request_scoring()
                if result.get("mode") == "busy":
                    scoring = {"status": "busy"}
                elif result.get("started") == 0:
                    # AI 未启用（FEATURE_DISABLED）或没有待评分岗位：接口 200 但没有任务启动，
                    # 不能标 started，否则前端会一直显示「评分仍在进行」。
                    scoring = {"status": "skipped"}
            except Exception:
                scoring = {"status": "failed", "error": "评分未能启动，岗位已入库"}
        status = collection_status
        if scoring["status"] == "failed" and status == "completed":
            status = "completed_with_errors"
        with STATE_LOCK:
            TASKS[task_id].update(report, collectionStatus=collection_status, scoring=scoring, status=status, completedAt=now(), error=None)
    except ConfigError as error:
        log.exception("采集配置无效")
        with STATE_LOCK:
            TASKS[task_id].update(status="config_error", completedAt=now(), error=str(error), sources=[], scoring={"status": "skipped"})
    except Exception as error:  # noqa: BLE001 - 任务线程必须吞掉异常并落盘可读原因
        # 以前只写死一句「请查看采集服务日志」且不打印 traceback，线上无从排查；
        # 现在 traceback 进日志、具体原因进 task.error（前端直接展示）。
        log.exception("采集执行异常")
        detail = f"{type(error).__name__}: {error}"[:300]
        with STATE_LOCK:
            TASKS[task_id].update(
                status="failed",
                completedAt=now(),
                error=f"采集执行失败（{detail}）。可在 设置 → 采集配置 降低范围后重试。",
                sources=[],
                scoring={"status": "skipped"},
            )


def start_task(config: dict | None) -> tuple[dict, int]:
    global LATEST_ID
    with STATE_LOCK:
        if SETUP_LOCK.locked():
            # BOSS 登录窗口等待期间（最长 270s）禁止启动新一轮采集，避免与登录窗口抢浏览器。
            return {"error": BOSS_SETUP_IN_PROGRESS_ERROR, "code": "BOSS_SETUP_IN_PROGRESS"}, 409
        if LATEST_ID and TASKS[LATEST_ID]["status"] == "running":
            return snapshot(TASKS[LATEST_ID]), 409
        task_id = str(uuid.uuid4())
        task = {"id": task_id, "status": "running", "startedAt": now(), "completedAt": None, "sources": [], "scoring": {"status": "pending"}, "error": None}
        TASKS[task_id] = task
        LATEST_ID = task_id
        while len(TASKS) > 20:
            TASKS.pop(next(iter(TASKS)))
        threading.Thread(target=execute, args=(task_id, config), daemon=True).start()
        return snapshot(task), 202


def find_task(task_id: str) -> dict | None:
    with STATE_LOCK:
        task = TASKS.get(task_id)
        return snapshot(task) if task else None


class Handler(BaseHTTPRequestHandler):
    def send_json(self, value: dict, status: int = 200) -> None:
        payload = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:
        if self.path == "/health":
            self.send_json({"ok": True})
            return
        if self.path == "/runs/latest":
            task = find_task(LATEST_ID) if LATEST_ID else None
            self.send_json(task or {"error": "尚无采集任务"}, 200 if task else 404)
            return
        if self.path.startswith("/runs/"):
            task = find_task(self.path.removeprefix("/runs/"))
            self.send_json(task or {"error": "任务不存在"}, 200 if task else 404)
            return
        self.send_json({"error": "Not found"}, 404)

    def _boss_setup_error(self, message: str, status: int = 400) -> None:
        self.send_json({"ok": False, "error": message}, status)

    def _handle_boss_setup(self) -> None:
        """POST /boss/setup：打开本机浏览器等待用户登录 BOSS 直聘。

        只支持定长 Content-Length JSON；请求在独立线程里阻塞等待登录完成或超时。
        预期内失败（ok=false）仍返回 200，让前端展示 message；只有未预期异常才 500。
        """
        transfer_encoding = self.headers.get("Transfer-Encoding") or ""
        if "chunked" in transfer_encoding.lower():
            self._boss_setup_error("不支持分块传输请求体，请提供 Content-Length")
            return
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length not in (None, "") else 0
        except (TypeError, ValueError):
            self._boss_setup_error("Content-Length 必须是整数")
            return
        if length < 0:
            self._boss_setup_error("Content-Length 不能为负数")
            return
        body: dict = {}
        if length > 0:
            try:
                parsed = json.loads(self.rfile.read(length))
            except (ValueError, UnicodeDecodeError):
                self._boss_setup_error("请求体不是有效 JSON")
                return
            if not isinstance(parsed, dict):
                self._boss_setup_error("请求体必须为 JSON 对象")
                return
            body = parsed

        browser = body.get("browser", "auto")
        if browser not in ("auto", "edge", "chrome"):
            self._boss_setup_error("browser 必须是 auto、edge 或 chrome")
            return
        timeout_sec = body.get("timeoutSec", 270)
        if isinstance(timeout_sec, bool) or not isinstance(timeout_sec, int) or not 30 <= timeout_sec <= 600:
            self._boss_setup_error("timeoutSec 必须是 30~600 的整数")
            return
        copy_login_state = body.get("copyLoginState", True)
        if not isinstance(copy_login_state, bool):
            self._boss_setup_error("copyLoginState 必须是 true 或 false")
            return

        # 只在判断「是否有采集在跑」时短暂持有 STATE_LOCK；打开登录窗口的阻塞等待不占它，
        # 否则登录期间 /runs 启停与 /runs/latest 查询都会被一起卡住。
        # SETUP_LOCK 用于两件事：拒绝并发打开第二个登录窗口；等待登录期间拒绝 POST /runs
        #（见 start_task），避免采集与登录窗口抢同一个浏览器/profile。
        if not SETUP_LOCK.acquire(blocking=False):
            self._boss_setup_error(BOSS_SETUP_BUSY_ERROR, 409)
            return
        try:
            with STATE_LOCK:
                latest = TASKS.get(LATEST_ID) if LATEST_ID else None
                running = bool(latest and latest.get("status") == "running")
            if running:
                payload: dict = {"ok": False, "error": BOSS_SETUP_RUNNING_ERROR}
                status = 409
            else:
                try:
                    result = setup_boss_login(
                        browser=browser, timeout=timeout_sec, copy_login_state=copy_login_state
                    )
                    if not isinstance(result, dict):
                        raise TypeError("setup_boss_login 返回值不是对象")
                    payload, status = result, 200
                except Exception as error:  # noqa: BLE001 - HTTP 线程必须把异常转成可读响应，不能弄崩服务
                    log.exception("打开 BOSS 登录窗口失败")
                    detail = f"{type(error).__name__}: {error}"[:300]
                    payload = {"ok": False, "error": f"打开 BOSS 登录窗口失败：{detail}"}
                    status = 500
        finally:
            SETUP_LOCK.release()
        # 先释放锁再写响应：客户端收到 200/500 时 SETUP_LOCK 一定已可用，/runs 也可立即恢复。
        self.send_json(payload, status)

    def do_POST(self) -> None:
        if self.path == "/boss/setup":
            self._handle_boss_setup()
            return
        if self.path != "/runs":
            self.send_json({"error": "Not found"}, 404)
            return
        # 可选运行时配置：桌面版由 api 注入（设置中心存储），缺省回退配置文件
        config: dict | None = None
        transfer_encoding = self.headers.get("Transfer-Encoding") or ""
        if "chunked" in transfer_encoding.lower():
            # 只支持带 Content-Length 的定长请求体；不解析 chunked，避免静默当成空 body
            self.send_json(
                {"error": "采集配置无效：不支持分块传输请求体，请提供 Content-Length", "code": "COLLECTOR_CONFIG_INVALID"},
                400,
            )
            return
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length) if raw_length not in (None, "") else 0
        except (TypeError, ValueError):
            self.send_json({"error": "采集配置无效：Content-Length 必须是整数", "code": "COLLECTOR_CONFIG_INVALID"}, 400)
            return
        if length < 0:
            self.send_json({"error": "采集配置无效：Content-Length 不能为负数", "code": "COLLECTOR_CONFIG_INVALID"}, 400)
            return
        if length > 0:
            try:
                body = json.loads(self.rfile.read(length))
            except (ValueError, UnicodeDecodeError):
                self.send_json({"error": "采集配置无效：请求体不是有效 JSON", "code": "COLLECTOR_CONFIG_INVALID"}, 400)
                return
            if not isinstance(body, dict) or not isinstance(body.get("config"), dict):
                self.send_json({"error": "采集配置无效：请求体必须为 {\"config\": {...}}", "code": "COLLECTOR_CONFIG_INVALID"}, 400)
                return
            config = body["config"]
            try:
                config = validate_config(config)
            except ConfigError as error:
                self.send_json({"error": f"采集配置无效：{error}", "code": "COLLECTOR_CONFIG_INVALID"}, 400)
                return
        task, status = start_task(config)
        self.send_json(task, status)

    def log_message(self, format: str, *args: object) -> None:
        print(f"[collector-service] {format % args}", flush=True)


def main() -> None:
    print(f"[collector-service] listening on {HOST}:{PORT}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
