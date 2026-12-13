# -*- coding: utf-8 -*-
"""生成公开样例报告：只用内置真实历史副本 + 冻结引擎真实输出，零新依赖。

运行：D:/jev/.venv/Scripts/python.exe -m quantproof.build_sample_report
输出：sales/SAMPLE_REPORT.pdf
"""
import json
import hashlib
from pathlib import Path

from quantproof import analysis, report as rpt, pdf, config


SAMPLE_BANNER = (
    "<div style='border:2px solid #991b1b;background:#fef2f2;color:#991b1b;"
    "padding:10px 14px;margin-bottom:16px;font-weight:600'>"
    "样本报告 / SAMPLE REPORT — 使用内置真实历史数据副本生成，非客户数据、非订单交付；"
    "仅展示验证能力，不构成投资建议。/ Demo data only, not investment advice."
    "</div>"
)


def build() -> dict:
    bars, meta = analysis.load_demo_bars()
    fng = analysis.load_demo_fng()
    result = analysis.analyze(bars, fng, strategy_key="TrendFollow")
    if result.get("status") != "OK":
        return {"ok": False, "status": result.get("status"), "reason": result.get("reason")}

    sample_meta = dict(meta)
    sample_meta["symbol"] = f"DEMO SAMPLE / 样本 — {meta.get('symbol', 'BTCUSDT')}"
    sample_meta["interval"] = f"{meta.get('interval', '4h')} · 内置真实历史副本 / embedded demo history"
    sample_order = {"order_id": "SAMPLE-NO-ORDER / 样例非订单"}

    html = rpt.render_report_html(result, sample_meta, sample_order, lang="zh")
    if "<body>" in html:
        html = html.replace("<body>", "<body>" + SAMPLE_BANNER, 1)

    out = config.ROOT / "sales" / "SAMPLE_REPORT.pdf"
    out.parent.mkdir(parents=True, exist_ok=True)
    res = pdf.html_to_pdf(html, out)
    if not res.get("ok"):
        return {"ok": False, "status": "PDF_BLOCKED", "pdf": res}

    raw = out.read_bytes()
    return {
        "ok": True,
        "path": str(out),
        "size_bytes": len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "pdf_header": raw[:5].decode("latin-1", errors="replace"),
        "result_sha256": result.get("determinism_sha256"),
        "engine_sha256": (result.get("engine_health") or {}).get("engine_sha256_actual"),
    }


if __name__ == "__main__":
    print(json.dumps(build(), ensure_ascii=False, indent=2))
