"""调 api ingest 接口写入（不直连数据库，写路径保持在 TS/drizzle 层）。

API_BASE 始终是桌面内/本机回环的 API（不是外网），所有请求显式 ``trust_env=False``：
不读取 HTTP(S)_PROXY/NO_PROXY 环境。除了省掉无意义的代理判断，也避免宿主环境里格式
异常的 NO_PROXY（如含 IPv6 字面量 ``[::1]``）把 httpx 直接炸成 ``InvalidURL: Invalid port``，
导致「采集执行失败」却与真实网络无关。外网采集（猎聘）不受影响，仍走系统代理。
"""

import logging
import os

import httpx

log = logging.getLogger("ingest")

API_BASE = os.environ.get("API_BASE", "http://127.0.0.1:3001")


def ingest_jobs(jobs: list[dict]) -> dict:
    """分批入库（api 单批上限 500），返回合计计数。"""
    total = {"inserted": 0, "skipped": 0, "updated": 0}
    for i in range(0, len(jobs), 400):
        batch = jobs[i : i + 400]
        if not batch:
            break
        try:
            resp = httpx.post(f"{API_BASE}/api/jobs/ingest", json={"jobs": batch}, timeout=60, trust_env=False)
            resp.raise_for_status()
        except httpx.HTTPStatusError as error:
            try:
                code = error.response.json().get("code", "UNKNOWN")
            except (ValueError, AttributeError):
                code = "UNKNOWN"
            log.error("ingest API 失败 status=%s code=%s", error.response.status_code, code)
            raise
        result = resp.json()
        for k in total:
            total[k] += result.get(k, 0)
    if jobs:
        log.info(
            "ingest: inserted=%d skipped=%d updated=%d",
            total["inserted"],
            total["skipped"],
            total["updated"],
        )
    return total


def fetch_preferences() -> dict | None:
    """读偏好；api 端异常时返回 None（采集照常跑，只是不做偏好筛选，且报告里会有标记）。

    桌面首启/后端刚重启时 preferences 可能还不可用，历史实现在这里抛异常会让整轮
    采集直接失败并只显示「采集执行失败」，用户完全无从判断。
    返回 None 而不是 {}：空字典和「用户没填任何偏好」长得一样，会让一次读失败的采集
    静默绕过全部偏好筛选，所以要能区分。
    """
    try:
        resp = httpx.get(f"{API_BASE}/api/preferences", timeout=15, trust_env=False)
        resp.raise_for_status()
        return resp.json()
    except (httpx.HTTPError, ValueError) as error:
        log.warning("读取偏好失败，按空偏好继续采集（报告会标记 preferencesAvailable=false）：%s", error)
        return None


def fetch_existing_job_urls() -> set[str]:
    """已在库且已有 JD 的岗位 source_url 集合：这些岗位不再抓详情（守住详情请求总量）。
    description 为空的已入库岗位放行重抓详情，经 ingest 的 update 语义补回 JD。"""
    resp = httpx.get(f"{API_BASE}/api/jobs", timeout=30, trust_env=False)
    resp.raise_for_status()
    return {
        j["sourceUrl"]
        for j in resp.json()
        if j.get("sourceUrl") and j.get("description")
    }


def request_scoring() -> dict:
    response = httpx.post(f"{API_BASE}/internal/score", json={"async": True}, timeout=30, trust_env=False)
    if response.status_code == 409:
        # 已有评分在跑时 /internal/score 返回 409 + {mode:"busy"}；这是正常状态而非错误，
        # 交给 service.execute 标记 scoring.status=busy，不能 raise_for_status 成失败。
        try:
            data = response.json()
        except ValueError:
            data = None
        if isinstance(data, dict) and data.get("mode") == "busy":
            return data
    response.raise_for_status()
    return response.json()
