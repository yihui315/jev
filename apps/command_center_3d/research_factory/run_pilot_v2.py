# -*- coding: utf-8 -*-
"""
R2/R3 Pilot V2：预注册双向策略的完整一次循环
============================================
与 run_pilot.py 的区别仅两处（均在 PREREGISTRATION_V2.md 预先声明）：
  1. 策略池 = registered_v2.PREREGISTERED_V2（新文件，原 registered.py 不改）
  2. allow_short = True（双向研究；实盘开关仍关闭）
门函数 G.* 完全复用，阈值/网格选择逻辑不改。输出独立报告，不覆盖 V1 报告。
"""
import os
import sys
import json
import hashlib
import argparse
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "engine"), os.path.join(HERE, "data"),
                os.path.join(HERE, "strategies"), os.path.join(HERE, "gates"),
                os.path.join(HERE, "supervisor")]

import engine as E          # noqa: E402
import loader as L          # noqa: E402
import registered_v2 as R2  # noqa: E402
import pipeline as G        # noqa: E402
import state as S           # noqa: E402


def bars_sha(bars):
    raw = json.dumps([{"t": b["t"], "c": b["c"]} for b in bars], separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def file_sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--perm", type=int, default=1000)
    ap.add_argument("--wf-folds", type=int, default=3)
    ap.add_argument("--symbols", default="BTCUSDT,ETHUSDT")
    args = ap.parse_args()

    # 预注册完整性自检：文档 SHA 必须与冻结清单一致，否则拒绝运行（防事后篡改）
    doc = os.path.join(HERE, "reports", "PREREGISTRATION_V2.md")
    freeze = os.path.join(HERE, "reports", "PREREGISTRATION_V2.freeze.json")
    doc_sha = file_sha(doc)
    freeze_obj = json.load(open(freeze, encoding="utf-8"))
    if doc_sha != freeze_obj["document_sha256"]:
        raise SystemExit("PREREGISTRATION DRIFT: doc sha=" + doc_sha +
                         " expected=" + freeze_obj["document_sha256"])
    # 冻结引擎 SHA 自检
    if file_sha(os.path.join(HERE, "vendor", "backtest_engine.py")) != \
            freeze_obj["immutable_inputs"]["vendor/backtest_engine.py"]:
        raise SystemExit("FROZEN ENGINE DRIFT")

    S.init()
    bg = S.BudgetGuard(max_ai_calls=0, max_cost_usd=0.0)  # AI 零调用
    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()]
    allow_short = True  # 预注册声明
    out = {
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "pilot": "V2_PREREGISTERED_BIDIRECTIONAL",
        "preregistration": {"doc_sha256": doc_sha, "freeze_commit": "be4c1e0",
                            "allow_short": allow_short},
        "config": {"perm": args.perm, "wf_folds": args.wf_folds, "symbols": symbols,
                   "allow_short": allow_short, "gate_rules": G.GATE_RULES,
                   "budget": bg.summary()},
        "experiments": [],
    }

    fng, fmeta = L.load_fng()
    for sym in symbols:
        bars, bmeta = L.load_bars(sym, "4h")
        bs = bars_sha(bars)
        split = int(len(bars) * 0.72)
        ctx = E.build_context(bars, fng)
        for key, spec in R2.PREREGISTERED_V2.items():
            cls, grid = spec["cls"], spec["grid"]
            first_params = {k: v[0] for k, v in grid.items()}
            exp_id = "V2_" + S.exp_id_of(key, first_params, bs)
            rec = {"exp_id": exp_id, "strategy": key, "symbol": sym,
                   "hypothesis": getattr(cls, "one_liner", ""), "params": first_params,
                   "grid": grid}

            g1 = G.gate1_in_sample(E, cls, grid, ctx, split, allow_short)
            rec["G1"] = g1
            if not g1["pass"]:
                rec.update(verdict="REJECTED", reject_at="G1")
                out["experiments"].append(rec); continue

            g2 = G.gate2_permutation(E, cls, grid, bars, fng, split,
                                     n_perm=args.perm, allow_short=allow_short)
            rec["G2"] = g2
            if not g2["pass"]:
                rec.update(verdict="REJECTED", reject_at="G2")
                out["experiments"].append(rec); continue

            g3 = G.gate3_walk_forward(E, cls, grid, bars, fng,
                                      folds=args.wf_folds, allow_short=allow_short)
            rec["G3"] = g3
            if not g3["pass"]:
                rec.update(verdict="REJECTED", reject_at="G3")
                out["experiments"].append(rec); continue

            g4 = G.gate4_forward_permutation(E, cls, grid, bars, fng,
                                             n_perm=args.perm, allow_short=allow_short)
            rec["G4"] = g4
            if not g4["pass"]:
                rec.update(verdict="REJECTED", reject_at="G4")
                out["experiments"].append(rec); continue

            pb = G.pbo(E, cls, grid, bars, fng, allow_short=allow_short)
            rec["PBO"] = pb
            dsr = G.finalize_metrics(E, cls, grid, bars, fng, allow_short=allow_short)
            rec["DSR"] = dsr
            qa = E.deterministic_selfcheck(bars, fng, cls, first_params, split)
            rec["QA"] = qa
            rec["verdict"] = "PAPER_CANDIDATE" if (
                qa["pass"] and pb.get("pbo") is not None and pb["pbo"] <= G.PBO_MAX
                and dsr.get("pass_dsr")) else "REJECTED"
            if rec["verdict"] != "PAPER_CANDIDATE":
                rec["reject_at"] = "FINAL_METRICS"
            out["experiments"].append(rec)

    survivors = [e for e in out["experiments"] if e["verdict"] == "PAPER_CANDIDATE"]
    out["summary"] = {"total": len(out["experiments"]), "survivors": len(survivors),
                      "verdict": "SURVIVOR_FOUND" if survivors else "NO_SURVIVOR",
                      "survivor_ids": [e["exp_id"] for e in survivors],
                      "reject_at_counts": {
                          k: sum(1 for e in out["experiments"] if e.get("reject_at") == k)
                          for k in ["G1", "G2", "G3", "G4", "FINAL_METRICS"]}}

    with open(os.path.join(HERE, "reports", "research_report_v2.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(json.dumps({"verdict": out["summary"]["verdict"],
                      "summary": out["summary"],
                      "doc_sha": doc_sha}, ensure_ascii=False))


if __name__ == "__main__":
    main()
