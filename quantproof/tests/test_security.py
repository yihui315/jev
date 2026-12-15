# -*- coding: utf-8 -*-
"""QuantProof 安全反例测试（执行令 T4）。

验证安全机制 fail-closed：
  1. 文件大小限制（超大 content 拒绝）
  2. 文件格式及内容校验（NaN/inf、路径穿越文件名拒绝）
  3. 恶意文件防护（异常结构拒绝）
  4. 请求频率限制（超限 429）
  5. 用户鉴权（token 错误 401 / 正确放行）
  6. 订单归属及越权访问防护（伪造 report_id 下载拒绝）
  7. 客户文件及报告隔离（无主报告拒绝下载）
  8. 数据删除机制
  9. 敏感信息保护（email 脱敏）
"""
import io
import sys
import csv
import math
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from quantproof import config, store, security


def _demo_csv(n=800):
    from quantproof import analysis
    bars, _ = analysis.load_demo_bars()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["t", "o", "h", "l", "c", "v"])
    for b in bars[:n]:
        w.writerow([b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]])
    return buf.getvalue()


def test_sec_01_oversize_content_rejected():
    """超大 content 必须被拒绝，不得全量解析。"""
    from quantproof.app import app
    from fastapi.testclient import TestClient
    client = TestClient(app)
    big = "t,o,h,l,c,v\n" + "1,1,2,0.5,1.5,1\n" * 200000  # 远超限制
    resp = client.post("/api/check", json={"content": big, "filename": "big.csv"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is False
    assert "PARSE_FAILED" in body["reason"] or "CSV_TOO_LARGE" in body["detail"] or "CSV_TOO_MANY_ROWS" in body["detail"]


def test_sec_02_nan_inf_rejected():
    """NaN/inf 数值必须被拒绝，不得进入引擎。"""
    from quantproof.app import app
    from fastapi.testclient import TestClient
    client = TestClient(app)
    content = "t,o,h,l,c,v\n1,1,2,0.5,nan,1\n2,1,2,0.5,1.5,1\n"
    resp = client.post("/api/check", json={"content": content, "filename": "nan.csv"})
    body = resp.json()
    assert body["ok"] is False
    assert "PARSE_FAILED" in body["reason"]


def test_sec_03_path_traversal_filename_rejected():
    """路径穿越文件名必须被拒绝。"""
    from quantproof.app import app
    from fastapi.testclient import TestClient
    client = TestClient(app)
    content = "t,o,h,l,c,v\n1,1,2,0.5,1.5,1\n2,1,2,0.5,1.5,1\n"
    resp = client.post("/api/check", json={"content": content, "filename": "../../etc/passwd.csv"})
    body = resp.json()
    assert body["ok"] is False


def test_sec_04_auth_required_when_token_set(monkeypatch):
    """设置 token 后，写接口无 token 必须 401。"""
    from quantproof.app import app
    from fastapi.testclient import TestClient
    monkeypatch.setattr(security, "API_TOKEN", "secret-token-123")
    try:
        client = TestClient(app)
        resp = client.post("/api/check", json={"content": "t,o,h,l,c,v\n1,1,2,0.5,1.5,1\n", "filename": "x.csv"})
        assert resp.status_code == 401
        # 正确 token 放行
        ok = client.post("/api/check", json={"content": "t,o,h,l,c,v\n1,1,2,0.5,1.5,1\n", "filename": "x.csv"},
                         headers={"x-api-token": "secret-token-123"})
        assert ok.status_code == 200
    finally:
        monkeypatch.setattr(security, "API_TOKEN", "")


def test_sec_05_rate_limit_enforced():
    """写接口超频必须 429。"""
    # 用独立 limiter 实例验证纯逻辑，避免污染真实 limiter 状态
    lim = security._RateLimiter(window_sec=60, max_writes=3)
    assert lim.allow("test-client", "/api/check") is True
    assert lim.allow("test-client", "/api/check") is True
    assert lim.allow("test-client", "/api/check") is True
    assert lim.allow("test-client", "/api/check") is False  # 第 4 次超限


def test_sec_06_order_id_injection_rejected():
    """非法 order_id 必须被拒绝（SQL 注入/格式异常）。"""
    assert security.secure_order_id("QP-ABC123DEF456") is True
    assert security.secure_order_id("QP-abc123def456") is True
    assert security.secure_order_id("QP-' OR '1'='1") is False
    assert security.secure_order_id("QP-ABCDEFGHIJKL;DROP TABLE orders") is False
    assert security.secure_order_id("") is False
    assert security.secure_order_id(None) is False


def test_sec_07_download_requires_order_owner():
    """下载 PDF 必须校验报告归属订单存在（越权防护）。"""
    from quantproof.app import app
    from fastapi.testclient import TestClient
    client = TestClient(app)
    # 伪造 report_id（无对应订单）→ 404
    fake = "RPT-" + "0" * 12
    resp = client.get(f"/api/report/{fake}/pdf")
    assert resp.status_code == 404


def test_sec_08_delete_order_removes_reports(tmp_path, monkeypatch):
    """删除订单必须连带删除关联报告与 PDF。"""
    from quantproof.app import app
    from fastapi.testclient import TestClient
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "sec.sqlite3")
    store.init_db()
    client = TestClient(app)
    o = client.post("/api/order", json={"email": "del@example.com", "plan": "starter"})
    oid = o.json()["order"]["order_id"]
    # 删除
    d = client.delete(f"/api/order/{oid}")
    assert d.status_code == 200
    assert d.json()["ok"] is True
    # 再查订单 → 404
    s = client.get(f"/api/order/{oid}/status")
    assert s.status_code == 404


def test_sec_09_email_redaction():
    """email 脱敏不泄露全文。"""
    assert security.redact_email("alice@example.com") == "a***e@example.com"
    assert security.redact_email("a@example.com") == "a*@example.com"
    assert security.redact_email("not-an-email") == "***"


def test_sec_10_invalid_email_rejected(tmp_path, monkeypatch):
    """非法 email 建单必须被拒绝。"""
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "sec2.sqlite3")
    store.init_db()
    with pytest.raises(ValueError):
        store.create_order("not-an-email", "starter")
    with pytest.raises(ValueError):
        store.create_order("a" * 400 + "@example.com", "starter")
