"""一次性采集的结构化报告与 CLI 输出。"""

import logging

log = logging.getLogger("report")


SOURCE_STATUS_LABELS = {
    "success": "成功",
    "empty": "无新增",
    "partial": "部分失败",
    "failed": "失败",
    "needs_login": "需要登录",
    "disabled": "已关闭",
}


def format_source(source: dict) -> str:
    """单个来源一行：名称/类型/状态/命中/新增/错误，needs_login 给出可操作提示。"""
    name = source.get("name") or "未知来源"
    kind = source.get("kind") or "-"
    status = source.get("status") or "unknown"
    if status == "needs_login":
        status_text = "需要登录（请在 设置 → 采集配置 中打开 BOSS 登录窗口后重试）"
    else:
        status_text = f"{SOURCE_STATUS_LABELS.get(status, status)}（{status}）" if status in SOURCE_STATUS_LABELS else status
    parts = [f"{name}（{kind}）：{status_text}", f"命中 {source.get('extracted', 0)}"]
    if "inserted" in source:
        parts.append(f"新增 {source.get('inserted', 0)}")
    if source.get("error"):
        parts.append(f"错误：{source['error']}")
    return "；".join(parts)


def print_report(report: dict) -> None:
    search = report.get("search") or {}
    lines = [
        "",
        "========== 采集报告 ==========",
        f"状态：{report['status']}",
        f"搜索：关键词 {'、'.join(search.get('keywords') or [])}"
        f"（{'内置默认词' if search.get('keywordFallback') else '来自偏好'}） × 城市 {'、'.join(search.get('cityNames') or [])}"
        f"（{'来自偏好目标城市' if search.get('citySource') == 'preferences' else '来自采集配置兜底'}）",
        f"候选：{report.get('searched', 0)} 条；已采集过跳过：{report.get('alreadyKnown', 0)} 条"
        + ("" if report.get("preferencesAvailable", True) else "；⚠ 未能读取偏好，本轮未做偏好筛选"),
        f"入库：新增 {report['inserted']} / 重复跳过 {report['skipped']} / 补回 JD {report['updated']}",
        f"过滤丢弃：{report['filtered']}（{report['filterReasons']}）",
        f"详情页配额用量：{report['detailUsed']}/{report['detailCap']}",
        f"临时限流：{'是' if report['rateLimited'] else '否'}",
    ]
    for source in report["sources"]:
        lines.append(format_source(source))
    lines.append("==============================")
    for line in lines:
        log.info(line)
