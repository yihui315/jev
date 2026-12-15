# -*- coding: utf-8 -*-
"""订单与报告管理：SQLite（stdlib）。所有记录真实落盘，不虚构订单。"""
import sqlite3
import uuid
import json
import re
from datetime import datetime, timezone

from . import config


_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _conn():
    conn = sqlite3.connect(str(config.DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> dict:
    conn = _conn()
    try:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS orders (
            order_id TEXT PRIMARY KEY,
            customer_email TEXT NOT NULL,
            plan TEXT NOT NULL,
            amount_usd REAL NOT NULL,
            currency TEXT NOT NULL DEFAULT 'USD',
            payment_status TEXT NOT NULL DEFAULT 'UNPAID',
            payment_provider TEXT,
            payment_ref TEXT,
            created_at TEXT NOT NULL,
            note TEXT
        );
        CREATE TABLE IF NOT EXISTS reports (
            report_id TEXT PRIMARY KEY,
            order_id TEXT,
            strategy TEXT NOT NULL,
            symbol TEXT,
            n_bars INTEGER,
            created_at TEXT NOT NULL,
            result_json TEXT NOT NULL,
            pdf_path TEXT,
            UNIQUE(report_id)
        );
        CREATE INDEX IF NOT EXISTS idx_reports_order ON reports(order_id);
        """)
        conn.commit()
        return {"ok": True, "db": str(config.DB_PATH)}
    finally:
        conn.close()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def create_order(email: str, plan: str) -> dict:
    if plan not in config.PRICES_USD and plan != "monitoring_monthly":
        # monitoring_monthly 也在 PRICES_USD 中；统一校验
        raise ValueError("INVALID_PLAN")
    email = (email or "").strip().lower()
    if not _EMAIL_RE.match(email) or len(email) > 320:
        raise ValueError("INVALID_EMAIL")
    order_id = "QP-" + uuid.uuid4().hex[:12].upper()
    amount = config.PRICES_USD[plan]
    conn = _conn()
    try:
        conn.execute(
            "INSERT INTO orders(order_id,customer_email,plan,amount_usd,payment_status,created_at,note) "
            "VALUES(?,?,?,?,?,?,?)",
            (order_id, email, plan, float(amount), "UNPAID", _now(),
             "试运营报价；收款账户绑定需主理人授权，当前不接真实付款"),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM orders WHERE order_id=?", (order_id,)).fetchone()
        return dict(row)
    finally:
        conn.close()


def get_order(order_id: str) -> dict | None:
    conn = _conn()
    try:
        row = conn.execute("SELECT * FROM orders WHERE order_id=?", (order_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def list_orders() -> list:
    conn = _conn()
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM orders ORDER BY created_at DESC").fetchall()]
    finally:
        conn.close()


def mark_payment(order_id: str, provider: str, ref: str) -> dict:
    """仅在主理人授权后由人工调用；本系统不自动确认任何付款。"""
    conn = _conn()
    try:
        cur = conn.execute(
            "UPDATE orders SET payment_status='PAID_MANUAL', payment_provider=?, payment_ref=? "
            "WHERE order_id=?",
            (provider, ref, order_id),
        )
        conn.commit()
        if cur.rowcount == 0:
            raise ValueError("ORDER_NOT_FOUND")
        return get_order(order_id)
    finally:
        conn.close()


def save_report(order_id: str, strategy: str, symbol: str, n_bars: int,
                result: dict, pdf_path: str = None) -> dict:
    report_id = "RPT-" + uuid.uuid4().hex[:12].upper()
    conn = _conn()
    try:
        conn.execute(
            "INSERT INTO reports(report_id,order_id,strategy,symbol,n_bars,created_at,result_json,pdf_path) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (report_id, order_id, strategy, symbol, n_bars, _now(),
             json.dumps(result, ensure_ascii=False, default=str), pdf_path),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM reports WHERE report_id=?", (report_id,)).fetchone()
        return dict(row)
    finally:
        conn.close()


def attach_pdf(report_id: str, pdf_path: str) -> dict:
    conn = _conn()
    try:
        conn.execute("UPDATE reports SET pdf_path=? WHERE report_id=?", (pdf_path, report_id))
        conn.commit()
        row = conn.execute("SELECT * FROM reports WHERE report_id=?", (report_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_report(report_id: str) -> dict | None:
    conn = _conn()
    try:
        row = conn.execute("SELECT * FROM reports WHERE report_id=?", (report_id,)).fetchone()
        if not row:
            return None
        d = dict(row)
        d["result"] = json.loads(d["result_json"])
        return d
    finally:
        conn.close()


def list_reports() -> list:
    conn = _conn()
    try:
        return [dict(r) for r in conn.execute(
            "SELECT report_id,order_id,strategy,symbol,n_bars,created_at,pdf_path "
            "FROM reports ORDER BY created_at DESC").fetchall()]
    finally:
        conn.close()


def ledger_summary() -> dict:
    """经营数据：真实订单/收入统计。UNPAID 不计入收入。"""
    conn = _conn()
    try:
        rows = conn.execute("SELECT plan,amount_usd,payment_status FROM orders").fetchall()
        total_orders = len(rows)
        paid = [r for r in rows if r["payment_status"] == "PAID_MANUAL"]
        revenue = sum(float(r["amount_usd"]) for r in paid)
        return {
            "total_orders": total_orders,
            "paid_orders": len(paid),
            "gross_revenue_usd": round(revenue, 2),
            "revenue_note": "仅统计 payment_status=PAID_MANUAL 的人工确认订单；未确认不计收入",
            "by_plan": {p: sum(1 for r in rows if r["plan"] == p) for p in config.PRICES_USD},
        }
    finally:
        conn.close()


def delete_order(order_id: str) -> dict:
    """删除订单及其关联报告（客户数据删除机制）。

    仅主理人授权后调用（保留独立授权）；本系统不自动删除。
    同时清理磁盘上的 PDF 文件。返回删除详情。
    """
    import os
    conn = _conn()
    try:
        order = conn.execute("SELECT * FROM orders WHERE order_id=?", (order_id,)).fetchone()
        if not order:
            raise ValueError("ORDER_NOT_FOUND")
        # 先收集关联报告的 PDF 路径，再删记录，最后删文件
        reports = conn.execute("SELECT report_id, pdf_path FROM reports WHERE order_id=?", (order_id,)).fetchall()
        pdf_paths = [r["pdf_path"] for r in reports if r["pdf_path"]]
        deleted_reports = len(reports)
        conn.execute("DELETE FROM reports WHERE order_id=?", (order_id,))
        conn.execute("DELETE FROM orders WHERE order_id=?", (order_id,))
        conn.commit()
        # 清理磁盘 PDF（失败不阻断，但记录）
        deleted_pdfs = 0
        for p in pdf_paths:
            try:
                if p and os.path.exists(p):
                    os.remove(p)
                    deleted_pdfs += 1
            except OSError:
                pass
        return {"ok": True, "order_id": order_id, "deleted_reports": deleted_reports,
                "deleted_pdfs": deleted_pdfs}
    finally:
        conn.close()
