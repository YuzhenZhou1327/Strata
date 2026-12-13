"""一次性采集的结构化报告与 CLI 输出。"""

import logging

log = logging.getLogger("report")


def print_report(report: dict) -> None:
    lines = [
        "",
        "========== 采集报告 ==========",
        f"状态：{report['status']}",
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
