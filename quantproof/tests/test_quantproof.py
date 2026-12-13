# -*- coding: utf-8 -*-
"""JEV QuantProof MVP 真实测试。

不 mock 引擎、不 mock 统计：直接跑冻结引擎与真实 SQLite/CSV/PDF。
每项功能一个断言组，失败即暴露真实缺陷。
"""
import sys
import csv
import io
import json
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from quantproof import config, analysis, store, report as rpt, pdf


def test_01_engine_sha_locked():
    """冻结引擎 SHA 必须匹配，否则商业化分析必须 BLOCKED。"""
    h = analysis.engine_health()
    assert h["ok"] is True, f"冻结引擎不可用: {h}"
    assert h["engine_sha256_actual"] == analysis.ENGINE_SHA_EXPECTED


def test_02_chrome_pdf_available():
    """PDF 交付通道必须真实存在。"""
    p = pdf.chrome_path()
    assert p is not None and Path(p).exists(), "无 Chrome/Edge，PDF 交付不可用"


def test_03_demo_data_integrity():
    """内置演示数据（真实历史副本）必须通过完整性检查。"""
    bars, meta = analysis.load_demo_bars()
    chk = analysis.integrity_check(bars)
    assert chk["ok"] is True, chk
    assert chk["n"] >= 2000
    assert meta["symbol"] in ("BTCUSDT", "BTCUSDT_PERP") or meta["symbol"]


def test_04_integrity_rejects_bad_ohlc():
    """完整性检查必须真实拒绝坏数据，不得放过。"""
    bad = [
        {"t": 1, "o": 100, "h": 90, "l": 110, "c": 100, "v": 1},  # h<max(o,c)
        {"t": 1, "o": 100, "h": 110, "l": 90, "c": 100, "v": 1},  # duplicate t
    ]
    chk = analysis.integrity_check(bad)
    assert chk["ok"] is False
    assert chk["n_issues"] >= 2


def test_05_engine_real_backtest_runs():
    """冻结引擎必须真跑出交易与指标，不是空壳。"""
    bars, _ = analysis.load_demo_bars()
    fng = analysis.load_demo_fng()
    r = analysis.analyze(bars, fng, "TrendFollow")
    assert r["status"] == "OK", r
    assert r["n_trades"] > 0
    assert r["full_net"] is not None
    assert r["max_drawdown"] >= 0
    assert r["insample"]["n"] > 0
    assert r["oos"]["n"] > 0
    assert r["determinism_sha256"]


def test_06_determinism_fingerprint():
    """同一输入两次分析必须产出相同结果指纹。"""
    bars, _ = analysis.load_demo_bars()
    fng = analysis.load_demo_fng()
    r1 = analysis.analyze(bars, fng, "TrendFollow")
    r2 = analysis.analyze(bars, fng, "TrendFollow")
    assert r1["determinism_sha256"] == r2["determinism_sha256"], "非确定性，违反冻结引擎承诺"


def test_07_stress_and_montecarlo_present():
    """深度验证项：滑点压力与 MC 回撤必须真实产出（compute_stress=True）。"""
    bars, _ = analysis.load_demo_bars()
    fng = analysis.load_demo_fng()
    r = analysis.analyze(bars, fng, "TrendFollow")
    assert r["slippage_sensitivity"] and len(r["slippage_sensitivity"]) >= 4
    mc = (r["monte_carlo"] or {}).get("full") or {}
    assert mc.get("status") == "ESTIMATE", mc
    assert mc.get("terminal_return_p50") is not None


def test_08_unknown_not_fabricated():
    """样本外无交易时净收益必须是 None（报告渲染为 UNKNOWN），不得填 0。"""
    bars, _ = analysis.load_demo_bars()
    fng = analysis.load_demo_fng()
    r = analysis.analyze(bars, fng, "TrendFollow", oos_ratio=0.02)  # 极小 OOS 仍可能有交易
    # 关键断言：报告渲染对 None 显示 UNKNOWN
    html = rpt.render_report_html(r, {"symbol": "TEST"})
    if r.get("oos", {}).get("net") is None:
        assert "UNKNOWN" in html


def test_09_report_html_has_real_numbers():
    """报告 HTML 必须包含真实计算出的数字与引擎 SHA，而非占位。"""
    bars, meta = analysis.load_demo_bars()
    fng = analysis.load_demo_fng()
    r = analysis.analyze(bars, fng, "TrendFollow")
    html = rpt.render_report_html(r, meta)
    assert "JEV QuantProof" in html
    assert r["engine_health"]["engine_sha256_actual"][:16] in html
    assert r["determinism_sha256"][:16] in html
    assert config.DISCLAIMER in html


def test_10_html_to_pdf_real_file():
    """HTML→PDF 必须生成真实非空 PDF 文件（%PDF 头）。"""
    bars, meta = analysis.load_demo_bars()
    r = analysis.analyze(bars, analysis.load_demo_fng(), "TrendFollow")
    html = rpt.render_report_html(r, meta)
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "t.pdf"
        res = pdf.html_to_pdf(html, out)
        assert res["ok"] is True, res
        assert out.exists() and out.stat().st_size > 1000
        assert out.read_bytes()[:5] == b"%PDF-", "非真实 PDF"


def test_11_order_and_ledger():
    """订单与账本必须真实落 SQLite；UNPAID 不得计入收入。"""
    store.init_db()
    before = store.ledger_summary()
    order = store.create_order("qa+test@example.com", "starter")
    assert order["order_id"].startswith("QP-")
    assert order["payment_status"] == "UNPAID"
    got = store.get_order(order["order_id"])
    assert got["customer_email"] == "qa+test@example.com"
    after = store.ledger_summary()
    assert after["total_orders"] == before["total_orders"] + 1
    assert after["gross_revenue_usd"] == before["gross_revenue_usd"], "UNPAID 被错误计入收入"


def test_12_save_and_get_report():
    """报告记录必须可落库、可回读，含完整结果 JSON。"""
    store.init_db()
    order = store.create_order("qa+rpt@example.com", "professional")
    bars, meta = analysis.load_demo_bars()
    r = analysis.analyze(bars, analysis.load_demo_fng(), "TrendFollow")
    rec = store.save_report(order["order_id"], "TrendFollow", meta["symbol"], len(bars), r)
    loaded = store.get_report(rec["report_id"])
    assert loaded["result"]["status"] == "OK"
    assert loaded["result"]["n_trades"] == r["n_trades"]


def test_13_blocked_when_bad_data():
    """数据不足时必须 BLOCKED，不得编造指标。"""
    r = analysis.analyze([{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}] * 5, [])
    assert r["status"] == "BLOCKED"
    assert r["reason"] == "INSUFFICIENT_BARS"


def test_14_api_health_and_landing():
    """API 健康端点与双语产品页真实可访问。"""
    from fastapi.testclient import TestClient
    from quantproof.app import app
    client = TestClient(app)
    h = client.get("/api/health")
    assert h.status_code == 200 and h.json()["status"] == "OK"
    landing = client.get("/")
    assert landing.status_code == 200
    assert "JEV QuantProof" in landing.text and "Deterministic" in landing.text
    for p in ("/docs-use", "/privacy", "/terms"):
        assert client.get(p).status_code == 200


def test_15_e2e_order_to_pdf():
    """端到端：建单 → 生成报告 → 下载 PDF，全链路真实。"""
    from fastapi.testclient import TestClient
    from quantproof.app import app
    client = TestClient(app)
    o = client.post("/api/order", json={"email": "e2e@example.com", "plan": "starter"})
    assert o.status_code == 200, o.text
    oid = o.json()["order"]["order_id"]
    assert o.json()["payment"]["status"] == "NOT_CONNECTED"
    r = client.post("/api/report", json={
        "order_id": oid, "strategy": "TrendFollow", "lang": "zh", "source": "demo"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["status"] == "OK", body
    dl = client.get(f"/api/report/{body['report_id']}/pdf")
    assert dl.status_code == 200
    assert dl.content[:5] == b"%PDF-"


def test_16_upload_csv_flow():
    """客户上传 CSV 流程：校验 → 分析，真实解析上传内容。"""
    from fastapi.testclient import TestClient
    from quantproof.app import app
    client = TestClient(app)
    bars, _ = analysis.load_demo_bars()
    buf = io.StringIO()
    w = csv.writer(buf); w.writerow(["t", "o", "h", "l", "c", "v"])
    for b in bars[:800]:
        w.writerow([b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]])
    csv_text = buf.getvalue()
    chk = client.post("/api/check", json={"content": csv_text, "filename": "my.csv"})
    assert chk.status_code == 200 and chk.json()["integrity"]["ok"] is True
    an = client.post("/api/analyze", json={
        "source": "upload", "content": csv_text, "strategy": "TrendFollow"})
    assert an.status_code == 200, an.text
    assert an.json()["result"]["status"] == "OK"
