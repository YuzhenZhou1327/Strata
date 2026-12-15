"""一次性采集的结构化报告与 CLI 输出。"""

import logging

log = logging.getLogger("report")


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
        lines.append(f"{source['name']}：{source['status']}，命中 {source.get('extracted', 0)}" + (f"，{source['error']}" if source.get("error") else ""))
    lines.append("==============================")
    for line in lines:
        log.info(line)
