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

log = logging.getLogger("service")

HOST = os.environ.get("COLLECTOR_HOST", "127.0.0.1")
PORT = int(os.environ.get("COLLECTOR_PORT", "8787"))
TASKS: dict[str, dict] = {}
LATEST_ID: str | None = None
STATE_LOCK = threading.Lock()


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

    def do_POST(self) -> None:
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
