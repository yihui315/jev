# -*- coding: utf-8 -*-
"""报告生成：把真实分析结果渲染为 HTML（再由 pdf.py 转 PDF）。

红线：数字只来自 engine 输出；None/缺失统一渲染 UNKNOWN，绝不填 0 或编造。
"""
import html
from datetime import datetime, timezone

from . import config

U = config.UNKNOWN


def _pct(x):
    if x is None:
        return U
    try:
        return f"{float(x) * 100:.2f}%"
    except (ValueError, TypeError):
        return U


def _num(x, nd=4):
    if x is None:
        return U
    try:
        return f"{float(x):.{nd}f}"
    except (ValueError, TypeError):
        return U


def _stat_block(title: str, s: dict) -> str:
    if not s:
        return f"<section><h3>{html.escape(title)}</h3><p>{U}</p></section>"
    rows = [
        ("交易数", _num(s.get("n"), 0)),
        ("胜率", _pct(s.get("win_rate"))),
        ("胜率 95% CI", (f"{_pct((s.get('win_rate_ci95') or {}).get('lower'))} ~ "
                        f"{_pct((s.get('win_rate_ci95') or {}).get('upper'))}")
                        if s.get("win_rate_ci95") else U),
        ("盈亏比 Profit Factor", _num(s.get("profit_factor"))),
        ("单笔期望", _pct(s.get("expectancy"))),
        ("单笔 Sharpe", _num(s.get("sharpe_per_trade"))),
        ("单笔 Sortino", _num(s.get("sortino_per_trade"))),
        ("净收益", _pct(s.get("net"))),
    ]
    tr = "".join(f"<tr><th>{html.escape(k)}</th><td>{html.escape(str(v))}</td></tr>" for k, v in rows)
    return f"<section><h3>{html.escape(title)}</h3><table>{tr}</table></section>"


def render_report_html(result: dict, meta: dict, order: dict = None, lang: str = "zh") -> str:
    if result.get("status") != "OK":
        return (f"<html><body><h1>JEV QuantProof</h1>"
                f"<h2>报告不可用 / REPORT UNAVAILABLE</h2>"
                f"<p>status={html.escape(str(result.get('status')))} "
                f"reason={html.escape(str(result.get('reason')))}</p>"
                f"<p>{html.escape(config.DISCLAIMER)}</p></body></html>")

    mc = result.get("monte_carlo") or {}
    mc_full = mc.get("full") or {}
    mc_oos = mc.get("oos") or {}
    slip = result.get("slippage_sensitivity") or []
    slip_rows = "".join(
        f"<tr><th>+{s.get('extra_slippage_bps_per_side')} bps/边</th>"
        f"<td>{_pct(s.get('net_return'))}</td></tr>" for s in slip
    ) or f"<tr><td colspan='2'>{U}</td></tr>"

    zh = lang != "en"
    title = "JEV QuantProof 策略验证报告" if zh else "JEV QuantProof Strategy Verification Report"
    subtitle = "确定性回测 · OOS · 成本压力 · 风险" if zh else "Deterministic Backtest · OOS · Cost Stress · Risk"
    disclaimer = config.DISCLAIMER if zh else (
        "This report is a deterministic verification of historical data only, not investment advice. Future returns are UNKNOWN.")

    labels = {
        "order": "订单编号" if zh else "Order ID",
        "strategy": "策略" if zh else "Strategy",
        "symbol": "标的" if zh else "Symbol",
        "bars": "K 线数" if zh else "Bars",
        "trades": "总交易数" if zh else "Total Trades",
        "net": "全样本净收益" if zh else "Full-sample Net Return",
        "mdd": "最大回撤" if zh else "Max Drawdown",
        "bh": "买入持有基准" if zh else "Buy & Hold Benchmark",
        "excess": "超额收益" if zh else "Excess Return",
        "sha": "引擎/结果指纹" if zh else "Engine/Result SHA256",
        "stress": "手续费与滑点压力测试" if zh else "Fee & Slippage Stress Test",
        "mc": "Monte Carlo 回撤估计" if zh else "Monte Carlo Drawdown Estimate",
        "p05": "终值收益 P05" if zh else "Terminal Return P05",
        "p50": "终值收益 P50" if zh else "Terminal Return P50",
        "p95": "终值收益 P95" if zh else "Terminal Return P95",
        "ploss": "亏损概率" if zh else "Probability of Loss",
        "mdd95": "最大回撤 P95" if zh else "Max Drawdown P95",
        "insample": "样本内 (IS)" if zh else "In-Sample (IS)",
        "oos": "样本外 (OOS)" if zh else "Out-of-Sample (OOS)",
    }

    eng = result.get("engine_health") or {}
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    order_id = (order or {}).get("order_id", U)

    css = """
    body{font-family:'Segoe UI','Microsoft YaHei',sans-serif;color:#1a2230;margin:32px;font-size:12px;}
    h1{color:#0b3d91;font-size:22px;margin-bottom:4px;}
    h2{color:#444;font-size:14px;font-weight:500;margin-top:0;}
    h3{color:#0b3d91;font-size:14px;border-bottom:2px solid #e2e8f0;padding-bottom:4px;}
    section{margin:18px 0;page-break-inside:avoid;}
    table{border-collapse:collapse;width:100%;}
    th,td{border:1px solid #d7dee8;padding:5px 8px;text-align:left;}
    th{background:#f2f6fc;width:42%;}
    .meta{background:#f8fafc;border-left:3px solid #0b3d91;padding:8px 12px;}
    .disc{margin-top:24px;color:#991b1b;border:1px solid #fecaca;background:#fef2f2;padding:10px;}
    .sha{font-family:monospace;font-size:10px;word-break:break-all;}
    """

    html_doc = f"""<!doctype html><html><head><meta charset='utf-8'><title>{html.escape(title)}</title>
<style>{css}</style></head><body>
<h1>{html.escape(title)}</h1><h2>{html.escape(subtitle)}</h2>
<div class='meta'>
<table>
<tr><th>{labels['order']}</th><td>{html.escape(str(order_id))}</td></tr>
<tr><th>{labels['strategy']}</th><td>{html.escape(str(result.get('strategy_name', result.get('strategy'))))} ({html.escape(str(result.get('strategy')))})</td></tr>
<tr><th>{labels['symbol']}</th><td>{html.escape(str(meta.get('symbol', U)))} {html.escape(str(meta.get('interval', '')))}</td></tr>
<tr><th>{labels['bars']}</th><td>{result.get('n_bars', U)}</td></tr>
<tr><th>{labels['trades']}</th><td>{result.get('n_trades', U)}</td></tr>
</table></div>

<section><h3>{'总体指标' if zh else 'Overall Metrics'}</h3><table>
<tr><th>{labels['net']}</th><td>{_pct(result.get('full_net'))}</td></tr>
<tr><th>{labels['mdd']}</th><td>{_pct(result.get('max_drawdown'))}</td></tr>
<tr><th>{labels['bh']}</th><td>{_pct(result.get('buy_hold'))}</td></tr>
<tr><th>{labels['excess']}</th><td>{_pct(result.get('excess'))}</td></tr>
</table></section>

{_stat_block(labels['insample'], result.get('insample'))}
{_stat_block(labels['oos'], result.get('oos'))}

<section><h3>{labels['stress']}</h3><table>{slip_rows}</table>
<p>{'基于冻结引擎逐笔成本模型；每边额外滑点 0/5/10/20/50 bps。' if zh else 'Based on frozen engine per-trade cost model; extra 0/5/10/20/50 bps per side.'}</p></section>

<section><h3>{labels['mc']}</h3><table>
<tr><th>{labels['p05']} ({'全样本' if zh else 'full'})</th><td>{_pct(mc_full.get('terminal_return_p05'))}</td></tr>
<tr><th>{labels['p50']} ({'全样本' if zh else 'full'})</th><td>{_pct(mc_full.get('terminal_return_p50'))}</td></tr>
<tr><th>{labels['p95']} ({'全样本' if zh else 'full'})</th><td>{_pct(mc_full.get('terminal_return_p95'))}</td></tr>
<tr><th>{labels['ploss']} ({'全样本' if zh else 'full'})</th><td>{_pct(mc_full.get('probability_of_loss'))}</td></tr>
<tr><th>{labels['mdd95']} ({'全样本' if zh else 'full'})</th><td>{_pct(mc_full.get('max_drawdown_p95'))}</td></tr>
<tr><th>{labels['p50']} (OOS)</th><td>{_pct(mc_oos.get('terminal_return_p50'))}</td></tr>
<tr><th>{labels['ploss']} (OOS)</th><td>{_pct(mc_oos.get('probability_of_loss'))}</td></tr>
</table>
<p>{html.escape(str(mc_full.get('limitation', mc_full.get('status', U))))}</p></section>

<section><h3>{'溯源与可复现' if zh else 'Provenance & Reproducibility'}</h3><table>
<tr><th>{'引擎 SHA256' if zh else 'Engine SHA256'}</th><td class='sha'>{html.escape(str(eng.get('engine_sha256_actual', U)))}</td></tr>
<tr><th>{'结果指纹' if zh else 'Result SHA256'}</th><td class='sha'>{html.escape(str(result.get('determinism_sha256', U)))}</td></tr>
<tr><th>{'执行模型' if zh else 'Execution model'}</th><td>{html.escape(str(result.get('execution_model', U)))}</td></tr>
<tr><th>{'生成时间' if zh else 'Generated'}</th><td>{now}</td></tr>
<tr><th>{'真实交易/资金' if zh else 'Real money/orders'}</th><td>{result.get('red_line', {}).get('real_money', U)} / {result.get('red_line', {}).get('real_exchange_orders', U)}</td></tr>
</table></section>

<div class='disc'>{html.escape(disclaimer)}</div>
</body></html>"""
    return html_doc
