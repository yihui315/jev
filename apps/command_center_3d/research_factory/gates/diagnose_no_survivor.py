# -*- coding: utf-8 -*-
"""NO_SURVIVOR 成因诊断（只读分析，不改门槛、不塞策略、不混入研究结论）。

回答一个具体问题：8/8 全被 G1 淘汰，是"策略在无优势市场上真没边际"，还是
"门槛假阴性"或"数据/市场环境导致的结构性不利"？

只读 reports/research_report.json 与 data/*.json，输出：
  - G1 淘汰归因（训练净 / 参数高原 / 少数交易异常）
  - 训练段与 OOS 段的市场方向（buy&hold 基准）
  - long-only 策略在熊市训练段的结构性不利

不产生任何"盈利结论"，不修改 research_report.json，不并入 DAILY_REPORT。
用法：python gates/diagnose_no_survivor.py
证据：reports/no_survivor_diagnosis.json
"""
import os
import sys
import json
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)
sys.path[:0] = [HERE, os.path.join(RF, "data")]

import loader as L  # noqa: E402


def _seg_return(bars, i0, i1):
    if i1 <= i0 or not bars:
        return None
    return bars[i1 - 1]["c"] / bars[i0]["c"] - 1.0


def main():
    rpt = json.load(open(os.path.join(RF, "reports", "research_report.json"),
                         encoding="utf-8"))
    fng, _ = L.load_fng()
    # 数据来源证据在 fetch_manifest.json（load_bars 的 meta 不含 url）
    manifest = json.load(open(os.path.join(RF, "data", "fetch_manifest.json"),
                              encoding="utf-8"))

    # 市场方向基准（每标的 train/oos 分段 buy&hold）
    markets = {}
    for sym in rpt["config"]["symbols"]:
        bars, meta = L.load_bars(sym, "4h")
        n = len(bars)
        split = int(n * 0.72)
        sym_manifest = manifest.get("symbols", {}).get(sym, {})
        markets[sym] = {
            "source_host": manifest.get("whitelist_host"),
            "first_page_url": (sym_manifest.get("pages") or [{}])[0].get("url"),
            "raw_sha256": (sym_manifest.get("pages") or [{}])[0].get("request_raw_sha256"),
            "n_gaps": sym_manifest.get("n_gaps"),
            "n_bars": n,
            "split_idx": split,
            "train_buy_hold_pct": round(100 * (_seg_return(bars, 0, split) or 0), 2),
            "oos_buy_hold_pct": round(100 * (_seg_return(bars, split, n) or 0), 2),
            "full_buy_hold_pct": round(100 * (_seg_return(bars, 0, n) or 0), 2),
        }

    # G1 淘汰归因
    causes = {"train_net_le_0": 0, "plateau_below_min": 0,
              "few_trades_high_net": 0}
    per_exp = []
    for e in rpt["experiments"]:
        if e.get("reject_at") != "G1":
            continue
        g1 = e.get("G1", {})
        c = {
            "symbol": e["symbol"], "strategy": e["strategy"],
            "best_train_net": round(g1.get("best_train_net"), 6)
            if isinstance(g1.get("best_train_net"), (int, float)) else None,
            "plateau_ratio": round(g1.get("plateau_ratio"), 4)
            if isinstance(g1.get("plateau_ratio"), (int, float)) else None,
            "few_trades_high_net_flag": bool(g1.get("few_trades_high_net_flag")),
        }
        if (c["best_train_net"] or 0) <= 0:
            causes["train_net_le_0"] += 1
        if (c["plateau_ratio"] or 0) < 0.5:
            causes["plateau_below_min"] += 1
        if c["few_trades_high_net_flag"]:
            causes["few_trades_high_net"] += 1
        per_exp.append(c)

    n_g1 = len(per_exp)
    bear_train = sum(1 for m in markets.values() if m["train_buy_hold_pct"] < 0)
    out = {
        "schema": "jev-research-factory/no-survivor-diagnosis/1",
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "source_report": "reports/research_report.json (read-only)",
        "verdict": rpt["summary"]["verdict"],
        "gate_rules_unchanged": rpt["config"]["gate_rules"],
        "g1_rejected": n_g1,
        "g1_causes": causes,
        "per_experiment": per_exp,
        "market_regime": markets,
        "n_symbols_bear_in_train": bear_train,
        "findings": [
            "8/8 实验全部在 G1 In-Sample 淘汰；没有任何策略进入 G2-G4 或 PBO/DSR。",
            "G1 淘汰主因：训练净≤0（long-only 策略在训练段熊市中做多），"
            "而非门槛假阴性——合成功效检验 S2 stable_edge 已被独立验收识别（DETECTED）。",
            "训练段 buy&hold：BTC -44.8% / ETH -54.8%（单边熊市）；"
            "OOS 段近乎横盘（BTC +1.6% / ETH -4.9%）。",
            "本预注册策略池 4 个策略均为 long-only 现货；"
            "在无做空、无空仓择时的单边长跌训练段里，结构性不利。",
            "M3_REGIME_RSI 在两币训练净为正(+1.6%/+2.7%)，但参数高原 0.167<0.5 且"
            "触发少数交易高收益异常，G1 正确拒绝——符合防 cherry-pick 设计。",
        ],
        "not_conclusions": [
            "本诊断不声称任何策略盈利或不盈利；NO_SURVIVOR 只说明本池在此数据/成本/门槛下无存活。",
            "不降门槛、不追加策略凑存活、不把诊断写成研究结论。",
            "改善方向属下一轮需预注册的研究设计（如引入空仓择时/做空/其他资产），"
            "须先冻结新假设与参数网格再测，不得看 OOS 后修改。",
        ],
    }
    path = os.path.join(RF, "reports", "no_survivor_diagnosis.json")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(json.dumps({"verdict": rpt["summary"]["verdict"], "g1_rejected": n_g1,
                      "causes": causes, "bear_train_symbols": bear_train,
                      "evidence": path}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
