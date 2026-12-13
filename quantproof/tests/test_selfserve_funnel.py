# -*- coding: utf-8 -*-
"""自助式变现漏斗测试：免费体检、订单状态机、样例报告。

真实调用冻结引擎与真实 SQLite 临时库；不 mock 数字，不污染真实账本。
"""
import io
import csv
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from quantproof import analysis, config, store


def _demo_csv(n=800):
    bars, _ = analysis.load_demo_bars()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["t", "o", "h", "l", "c", "v"])
    for b in bars[:n]:
        w.writerow([b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]])
    return bars[:n], buf.getvalue()


def test_quickcheck_demo_csv_ok_matches_engine():
    from fastapi.testclient import TestClient
    from quantproof.app import app

    bars, text = _demo_csv()
    expected = analysis.analyze(bars, [], strategy_key="TrendFollow")
    assert expected["status"] == "OK"

    client = TestClient(app)
    resp = client.post("/api/quickcheck", json={
        "content": text, "filename": "demo.csv", "strategy": "TrendFollow"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "OK"
    assert body["ok"] is True
    assert body["integrity"]["ok"] is True
    s = body["summary"]
    assert set(s) == {"n_bars", "n_trades", "oos_net", "max_drawdown", "excess"}
    assert s["n_bars"] == expected["n_bars"]
    assert s["n_trades"] == expected["n_trades"]
    assert s["oos_net"] == expected["oos"]["net"]
    assert s["max_drawdown"] == expected["max_drawdown"]
    assert s["excess"] == expected["excess"]
    assert body["upgrade"]["prices_usd"] == config.PRICES_USD
    assert "参数敏感性" in " ".join(body["upgrade"]["not_in_free_summary"])
    assert "monte_carlo" not in s and "pdf" not in s


@pytest.mark.parametrize("content", [
    "",
    "a,b\n1,2\n",
    "t,o,h,l,c,v\n1,2,3,4,5,6\n2,2,3,4,5,6\n",
])
def test_quickcheck_bad_csv_is_honest_blocked(content):
    from fastapi.testclient import TestClient
    from quantproof.app import app

    resp = TestClient(app).post("/api/quickcheck", json={"content": content})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "BLOCKED"
    assert body["ok"] is False
    assert body["reason"] in ("CSV_CONTENT_REQUIRED", "PARSE_FAILED", "INSUFFICIENT_BARS")
    #  BLOCKED 时不给任何绩效数字；n_bars 只表示实际收到的行数，不是绩效结论。
    assert body["summary"]["oos_net"] is None
    assert body["summary"]["n_trades"] is None
    assert body["summary"]["max_drawdown"] is None
    assert body["summary"]["excess"] is None
    assert body["risk_assessment"]["level"] == "BLOCKED"


def test_order_status_stages(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from quantproof.app import app

    monkeypatch.setattr(config, "DB_PATH", tmp_path / "qa_selfserve.sqlite3")
    store.init_db()
    client = TestClient(app)

    created = client.post("/api/order", json={
        "email": "qa+funnel@example.com", "plan": "starter"})
    assert created.status_code == 200, created.text
    oid = created.json()["order"]["order_id"]

    unpaid = client.get(f"/api/order/{oid}/status")
    assert unpaid.status_code == 200, unpaid.text
    assert unpaid.json()["status_stage"] == "awaiting_payment"
    assert unpaid.json()["delivery"]["delivered"] is False

    store.mark_payment(oid, "manual_qa", "TMP-REF-ONLY")
    paid = client.get(f"/api/order/{oid}/status")
    assert paid.json()["status_stage"] == "paid_manual"
    assert paid.json()["delivery"]["pdf_available"] is False

    fake_pdf = tmp_path / "proof.pdf"
    fake_pdf.write_bytes(b"%PDF-1.4\n%%EOF\n")
    rec = store.save_report(oid, "TrendFollow", "DEMO", 800,
                            {"status": "OK"}, pdf_path=str(fake_pdf))
    ready = client.get(f"/api/order/{oid}/status")
    assert ready.json()["status_stage"] == "report_ready"
    assert ready.json()["delivery"]["delivered"] is True
    assert ready.json()["delivery"]["report_id"] == rec["report_id"]
    assert ready.json()["delivery"]["pdf_download_url"].endswith(rec["report_id"] + "/pdf")

    missing = client.get("/api/order/QP-NOT-EXIST/status")
    assert missing.status_code == 404


def test_sample_pdf_and_landing_link():
    from fastapi.testclient import TestClient
    from quantproof.app import app

    sample = ROOT / "sales" / "SAMPLE_REPORT.pdf"
    assert sample.exists()
    raw = sample.read_bytes()
    assert len(raw) > 1000
    assert raw[:5] == b"%PDF-"

    client = TestClient(app)
    dl = client.get("/sales/SAMPLE_REPORT.pdf")
    assert dl.status_code == 200
    assert dl.content[:5] == b"%PDF-"

    landing = client.get("/")
    assert "/api/quickcheck" in landing.text
    assert "/sales/SAMPLE_REPORT.pdf" in landing.text
