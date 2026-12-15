# -*- coding: utf-8 -*-
"""JEV QuantProof FastAPI 服务入口。

启动：python -m quantproof.app
端口 4810（loopback），避开所有受保护 JCC 端口。零真实交易、零真实收款。
零新依赖：请求体用 JSON（CSV 为纯文本），不依赖 python-multipart。
"""
import io
import csv
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Header, Depends
from fastapi.responses import HTMLResponse, JSONResponse, FileResponse
from pydantic import BaseModel, Field
import uvicorn

from . import config, analysis, store, report as rpt, pdf, security

app = FastAPI(title="JEV QuantProof", version="0.1.0")


@app.on_event("startup")
def _startup():
    store.init_db()


def _require_auth(request: Request, x_api_token: str | None = Header(default=None)):
    """鉴权依赖：API_TOKEN 设置后，写接口与敏感读接口强制校验。"""
    ok, reason = security.auth_check(x_api_token)
    if not ok:
        raise HTTPException(401, reason)
    return x_api_token


def _rate_limit(request: Request, x_api_token: str | None = Header(default=None)):
    """限流依赖：写接口滑动窗口限流。"""
    ckey = security.client_identity(request)
    ok, reason = security.rate_limit_check(ckey, request.url.path)
    if not ok:
        raise HTTPException(429, reason)
    return ckey


class CheckReq(BaseModel):
    content: str
    filename: str = "upload.csv"


class QuickCheckReq(BaseModel):
    content: str
    filename: str = "upload.csv"
    strategy: str = "TrendFollow"


class AnalyzeReq(BaseModel):
    strategy: str = "TrendFollow"
    oos_ratio: float = Field(0.28, ge=0.05, le=0.5)
    source: str = "demo"           # demo | upload
    content: str = ""              # CSV 文本（source=upload 时必填）
    filename: str = "upload.csv"


class ReportReq(BaseModel):
    order_id: str
    strategy: str = "TrendFollow"
    lang: str = "zh"               # zh | en
    source: str = "demo"
    content: str = ""
    filename: str = "upload.csv"


class OrderReq(BaseModel):
    email: str
    plan: str = "starter"


@app.get("/api/health")
def health():
    return {
        "service": "JEV QuantProof",
        "version": "0.1.0",
        "engine": analysis.engine_health(),
        "chrome": pdf.chrome_path(),
        "red_line": {"real_money": config.REAL_MONEY,
                     "real_exchange_orders": config.REAL_EXCHANGE_ORDERS},
        "security": security.export_security_status(),
        "status": "OK",
    }


@app.get("/api/strategies")
def strategies():
    try:
        return {"ok": True, "strategies": analysis.list_strategies()}
    except Exception as e:
        raise HTTPException(500, f"STRATEGY_LIST_FAILED: {str(e)[:200]}")


@app.get("/api/pricing")
def pricing():
    return {"ok": True, "prices_usd": config.PRICES_USD,
            "note": "试运营报价；收款账户绑定需主理人授权，当前不接真实付款"}


def _parse_bars_csv(text: str) -> list:
    # 大小/结构校验（fail-closed，超限 BLOCKED）
    ok, reason = security.validate_content(text)
    if not ok:
        raise ValueError(reason)
    reader = csv.DictReader(io.StringIO(text))
    required = {"t", "o", "h", "l", "c", "v"}
    if not reader.fieldnames or not required.issubset(set(reader.fieldnames)):
        raise ValueError("CSV_HEADER_MISSING: need t,o,h,l,c,v")
    bars = []
    for row in reader:
        try:
            bar = {k: float(row[k]) if k != "t" else int(float(row[k]))
                   for k in ("t", "o", "h", "l", "c", "v")}
        except (ValueError, TypeError, KeyError):
            raise ValueError("CSV_INVALID_VALUE: non-numeric cell")
        # 拒绝 NaN/inf（float("nan") 会通过 float() 但不该进入引擎）
        import math
        for k in ("o", "h", "l", "c", "v"):
            if not math.isfinite(bar[k]):
                raise ValueError(f"CSV_NON_FINITE_VALUE: {k}")
        bars.append(bar)
    ok2, reason2 = security.validate_bars_finite(bars)
    if not ok2:
        raise ValueError(reason2)
    return bars


def _resolve_data(req) -> tuple:
    """根据 source 返回 (bars, meta, fng)。demo=内置真实历史；upload=客户 CSV。"""
    if req.source == "demo":
        bars, meta = analysis.load_demo_bars()
        return bars, meta, analysis.load_demo_fng()
    if req.source == "upload":
        if not req.content.strip():
            raise HTTPException(400, "CSV_CONTENT_REQUIRED")
        # 文件名校验（拒绝路径穿越）
        fn_ok, fn_reason = security.validate_filename(req.filename)
        if not fn_ok:
            raise HTTPException(400, fn_reason)
        try:
            bars = _parse_bars_csv(req.content)
        except Exception as e:
            raise HTTPException(400, f"PARSE_FAILED: {str(e)[:200]}")
        return bars, {"symbol": req.filename, "interval": "uploaded",
                      "source": "customer_upload"}, []
    raise HTTPException(400, "INVALID_SOURCE")


@app.post("/api/check")
def check_data(req: CheckReq, _auth=Depends(_require_auth), _rl=Depends(_rate_limit)):
    """数据完整性检查：只校验，不产生任何盈利结论。"""
    fn_ok, fn_reason = security.validate_filename(req.filename)
    if not fn_ok:
        return {"ok": False, "reason": "PARSE_FAILED", "detail": fn_reason}
    try:
        bars = _parse_bars_csv(req.content)
    except Exception as e:
        return {"ok": False, "reason": "PARSE_FAILED", "detail": str(e)[:300]}
    return {"ok": True, "filename": req.filename, "integrity": analysis.integrity_check(bars)}


def _upgrade_info() -> dict:
    """免费摘要的升级说明：只引用真实定价，不承诺收益。"""
    return {
        "title": "解锁完整验证 / Unlock full verification",
        "not_in_free_summary": [
            "完整 CSCV-PBO / DSR 过拟合审计",
            "参数敏感性与滑点压力全表",
            "Monte Carlo 回撤分布",
            "完整 PDF 报告与可复现指纹",
        ],
        "prices_usd": dict(config.PRICES_USD),
        "note": "试运营报价；支付入口准备态，创建订单不扣款、不自动确认付款。",
    }


def _number(value):
    """把引擎数值原样转成 float；缺失保持 None，绝不填 0。"""
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _risk_assessment(status: str, reason: str, integrity: dict, summary: dict) -> dict:
    """基于真实数字的规则提示；不用模型臆测，不构成投资建议。"""
    if status != "OK":
        return {"level": "BLOCKED", "codes": ["ENGINE_BLOCKED"],
                "detail": f"status={status}; reason={reason or 'UNKNOWN'}",
                "disclaimer": config.DISCLAIMER}
    codes = []
    details = []
    if integrity and not integrity.get("ok"):
        codes.append("INTEGRITY_FAILED")
        details.append(f"数据完整性异常 {integrity.get('n_issues')} 项")
    oos_net = summary.get("oos_net")
    if oos_net is None:
        codes.append("OOS_NET_UNKNOWN")
        details.append("样本外净收益 UNKNOWN，不据此下结论")
    elif oos_net <= 0:
        codes.append("WARNING_OVERFIT_RISK")
        details.append("OOS 净收益 <= 0，存在过拟合/无优势风险")
    n_trades = summary.get("n_trades")
    if n_trades is not None and n_trades < 30:
        codes.append("LOW_SAMPLE")
        details.append(f"交易数 {n_trades} < 30，统计样本不足")
    excess = summary.get("excess")
    if excess is not None and excess <= 0:
        codes.append("NO_EXCESS_VS_BENCHMARK")
        details.append("相对买入持有超额 <= 0")
    if not codes:
        codes.append("NO_AUTOMATIC_RED_FLAG")
        details.append("规则检查未触发红旗，但不代表策略有效")
    return {"level": "WARNING" if any(c.startswith(("WARNING", "LOW", "NO_", "INTEGRITY", "OOS_"))
                                     for c in codes) else "INFO",
            "codes": codes, "detail": "；".join(details),
            "disclaimer": config.DISCLAIMER}


def _quickcheck_error(reason: str, detail: str, filename: str) -> dict:
    empty = {"n_bars": None, "n_trades": None, "oos_net": None,
             "max_drawdown": None, "excess": None}
    return {"ok": False, "status": "BLOCKED", "reason": reason, "detail": detail,
            "filename": filename, "integrity": None, "summary": empty,
            "risk_assessment": _risk_assessment("BLOCKED", reason, None, empty),
            "upgrade": _upgrade_info()}


@app.post("/api/quickcheck")
def quickcheck(req: QuickCheckReq, _auth=Depends(_require_auth), _rl=Depends(_rate_limit)):
    """免费体检：真实跑冻结引擎，只返回摘要指标；完整审计留给付费。"""
    if not req.content.strip():
        return _quickcheck_error("CSV_CONTENT_REQUIRED", "CSV 内容为空 / empty CSV", req.filename)
    try:
        bars = _parse_bars_csv(req.content)
    except Exception as e:
        return _quickcheck_error("PARSE_FAILED", str(e)[:300], req.filename)

    integrity = analysis.integrity_check(bars)
    try:
        result = analysis.analyze(bars, [], strategy_key=req.strategy)
    except Exception as e:
        result = {"status": "BLOCKED", "reason": "ANALYSIS_FAILED", "detail": str(e)[:300]}

    status = result.get("status")
    reason = result.get("reason")
    oos = result.get("oos") if isinstance(result.get("oos"), dict) else {}
    summary = {
        "n_bars": result.get("n_bars") if status == "OK" else integrity.get("n"),
        "n_trades": result.get("n_trades") if status == "OK" else None,
        "oos_net": _number((oos or {}).get("net")) if status == "OK" else None,
        "max_drawdown": _number(result.get("max_drawdown")) if status == "OK" else None,
        "excess": _number(result.get("excess")) if status == "OK" else None,
    }
    return {
        "ok": status == "OK",
        "status": status,
        "reason": reason,
        "detail": result.get("detail"),
        "filename": req.filename,
        "strategy": req.strategy,
        "integrity": integrity,
        "summary": summary,
        "risk_assessment": _risk_assessment(status, reason, integrity, summary),
        "upgrade": _upgrade_info(),
    }


@app.post("/api/analyze")
def analyze(req: AnalyzeReq, _auth=Depends(_require_auth), _rl=Depends(_rate_limit)):
    """核心分析：返回真实引擎输出与完整性结果；缺数据 BLOCKED/UNKNOWN，不编造。"""
    bars, meta, fng = _resolve_data(req)
    integrity = analysis.integrity_check(bars)
    result = analysis.analyze(bars, fng, strategy_key=req.strategy, oos_ratio=req.oos_ratio)
    return {"meta": meta, "integrity": integrity, "result": result}


@app.post("/api/report")
def generate_report(req: ReportReq, _auth=Depends(_require_auth), _rl=Depends(_rate_limit)):
    """生成报告：真实分析 → HTML → PDF → 落库。未付款不阻断（人工复核模式）。"""
    # 订单归属校验：order_id 必须存在且格式合法
    if not security.secure_order_id(req.order_id):
        raise HTTPException(400, "INVALID_ORDER_ID")
    order = store.get_order(req.order_id)
    if not order:
        raise HTTPException(404, "ORDER_NOT_FOUND")
    bars, meta, fng = _resolve_data(req)
    result = analysis.analyze(bars, fng, strategy_key=req.strategy)
    if result.get("status") != "OK":
        return JSONResponse({"ok": False, "status": result.get("status"),
                             "reason": result.get("reason")}, status_code=422)

    html = rpt.render_report_html(result, meta, order, lang=req.lang)
    rec = store.save_report(req.order_id, req.strategy, meta.get("symbol", "?"), len(bars), result)
    out = config.REPORT_DIR / f"{rec['report_id']}.pdf"
    pdfres = pdf.html_to_pdf(html, out)
    if pdfres["ok"]:
        store.attach_pdf(rec["report_id"], str(out))
    return {
        "ok": pdfres["ok"],
        "report_id": rec["report_id"],
        "order_id": req.order_id,
        "pdf": pdfres,
        "status": "OK" if pdfres["ok"] else "PDF_BLOCKED",
        "engine": result.get("engine_health", {}).get("status"),
    }


@app.get("/api/report/{report_id}/pdf")
def download_pdf(report_id: str, _auth=Depends(_require_auth)):
    if not security.secure_order_id(report_id):
        raise HTTPException(400, "INVALID_REPORT_ID")
    rec = store.get_report(report_id)
    if not rec or not rec.get("pdf_path") or not Path(rec["pdf_path"]).exists():
        raise HTTPException(404, "PDF_NOT_FOUND")
    # 越权防护：报告必须归属一个存在的订单（无主报告拒绝下载）
    if not rec.get("order_id") or not store.get_order(rec["order_id"]):
        raise HTTPException(404, "REPORT_ORDER_MISSING")
    return FileResponse(rec["pdf_path"], media_type="application/pdf",
                        filename=f"{report_id}.pdf")


@app.post("/api/order")
def create_order(req: OrderReq, _auth=Depends(_require_auth), _rl=Depends(_rate_limit)):
    try:
        order = store.create_order(req.email, req.plan)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "order": order,
            "payment": {"status": "NOT_CONNECTED",
                        "note": "支付入口准备态：收款账户/链接需主理人授权绑定，系统不自动确认付款"}}


@app.get("/api/order/{order_id}/status")
def order_status(order_id: str, _auth=Depends(_require_auth)):
    """只读订单进度：UNPAID→awaiting_payment；PAID_MANUAL→paid_manual；有报告PDF→report_ready/delivered。"""
    if not security.secure_order_id(order_id):
        raise HTTPException(404, "ORDER_NOT_FOUND")
    order = store.get_order(order_id)
    if not order:
        raise HTTPException(404, "ORDER_NOT_FOUND")
    reports = [r for r in store.list_reports() if r.get("order_id") == order_id]
    ready = [r for r in reports if r.get("pdf_path") and Path(r["pdf_path"]).exists()]
    if ready:
        stage = "report_ready"
    elif order.get("payment_status") == "PAID_MANUAL":
        stage = "paid_manual"
    else:
        stage = "awaiting_payment"
    payload = dict(order)
    payload["status_stage"] = stage
    payload["delivery"] = {
        "report_ready": bool(ready),
        "delivered": bool(ready),
        "report_id": ready[0]["report_id"] if ready else None,
        "pdf_available": bool(ready),
        "pdf_download_url": (f"/api/report/{ready[0]['report_id']}/pdf" if ready else None),
    }
    payload["payment_note"] = "人工确认模式；本端点只读，不触发收款或状态修改"
    return payload


@app.get("/api/orders")
def list_orders(_auth=Depends(_require_auth)):
    return {"ok": True, "orders": store.list_orders(), "ledger": store.ledger_summary()}


@app.get("/api/reports")
def list_reports(_auth=Depends(_require_auth)):
    return {"ok": True, "reports": store.list_reports()}


@app.delete("/api/order/{order_id}")
def delete_order(order_id: str, _auth=Depends(_require_auth)):
    """删除订单及关联报告（客户数据删除机制，仅主理人授权调用）。"""
    if not security.secure_order_id(order_id):
        raise HTTPException(400, "INVALID_ORDER_ID")
    try:
        result = store.delete_order(order_id)
    except ValueError as e:
        raise HTTPException(404, str(e))
    return {"ok": True, **result}


@app.get("/", response_class=HTMLResponse)
def landing():
    return HTMLResponse((config.TEMPLATE_DIR / "landing.html").read_text(encoding="utf-8"))


@app.get("/sales/SAMPLE_REPORT.pdf")
def sample_report():
    """公开样例报告：仅此单文件可读，不暴露 sales 目录其他资料。"""
    path = config.ROOT / "sales" / "SAMPLE_REPORT.pdf"
    if not path.exists():
        raise HTTPException(404, "SAMPLE_REPORT_NOT_FOUND")
    return FileResponse(path, media_type="application/pdf", filename="SAMPLE_REPORT.pdf")


@app.get("/docs-use", response_class=HTMLResponse)
def usage():
    return HTMLResponse((config.TEMPLATE_DIR / "usage.html").read_text(encoding="utf-8"))


@app.get("/privacy", response_class=HTMLResponse)
def privacy():
    return HTMLResponse((config.TEMPLATE_DIR / "privacy.html").read_text(encoding="utf-8"))


@app.get("/terms", response_class=HTMLResponse)
def terms():
    return HTMLResponse((config.TEMPLATE_DIR / "terms.html").read_text(encoding="utf-8"))


def main():
    uvicorn.run(app, host=config.API_HOST, port=config.API_PORT, log_level="info")


if __name__ == "__main__":
    main()
