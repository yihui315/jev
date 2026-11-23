# -*- coding: utf-8 -*-
"""
R2/R3 Pilot V4：订单流不平衡（ORDER-FLOW IMBALANCE）假设类别
============================================================
与 V3 的区别仅：策略池换为 registered_v4（订单流字段），假设类别与价格指标正交。
门函数完全复用，门槛不改。预注册 reports/PREREGISTRATION_V4.md，冻结 commit 663001a。
loader 字段透传修复 commit d1f4314（已证明对 V1-V3 G1 指纹零影响）。
"""
import os, sys, json, hashlib, argparse
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "engine"), os.path.join(HERE, "data"),
                os.path.join(HERE, "strategies"), os.path.join(HERE, "gates"),
                os.path.join(HERE, "supervisor")]

import engine as E, loader as L, pipeline as G, state as S
import registered_v4 as R4


def file_sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--perm", type=int, default=1000)
    ap.add_argument("--wf-folds", type=int, default=3)
    ap.add_argument("--symbols", default="BTCUSDT,ETHUSDT,BNBUSDT,SOLUSDT")
    args = ap.parse_args()

    doc = os.path.join(HERE, "reports", "PREREGISTRATION_V4.md")
    frz = os.path.join(HERE, "reports", "PREREGISTRATION_V4.freeze.json")
    doc_sha = file_sha(doc)
    freeze = json.load(open(frz, encoding="utf-8"))
    if doc_sha != freeze["document_sha256"]:
        raise SystemExit("PREREGISTRATION_V4 DRIFT: " + doc_sha)
    for rel, exp in freeze["immutable_inputs"].items():
        p = os.path.join(HERE, rel)
        if os.path.exists(p) and file_sha(p) != exp:
            raise SystemExit("FROZEN INPUT DRIFT: " + rel)
    # loader 必须含字段透传（否则订单流策略拿到全 0，实验无效）
    if "quote_asset_volume" not in open(os.path.join(HERE, "data", "loader.py"), encoding="utf-8").read():
        raise SystemExit("LOADER_ORDER_FLOW_PASSTHROUGH_MISSING")

    S.init()
    bg = S.BudgetGuard(max_ai_calls=0, max_cost_usd=0.0)
    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()]
    allow_short = True
    out = {"generated_utc": datetime.now(timezone.utc).isoformat(),
           "pilot": "V4_ORDER_FLOW_IMBALANCE",
           "preregistration": {"doc_sha256": doc_sha, "freeze_commit": "663001a",
                               "loader_fix_commit": "d1f4314"},
           "config": {"perm": args.perm, "wf_folds": args.wf_folds, "symbols": symbols,
                      "allow_short": allow_short, "gate_rules": G.GATE_RULES, "budget": bg.summary()},
           "experiments": []}

    matrix = R4.PREREGISTERED_V4
    fng, _ = L.load_fng()
    for sym in symbols:
        bars, _ = L.load_bars(sym, "4h")
        split = int(len(bars) * 0.72)
        ctx = E.build_context(bars, fng)
        for key, spec in matrix.items():
            cls, grid = spec["cls"], spec["grid"]
            first_params = {k: v[0] for k, v in grid.items()}
            rec = {"strategy": key, "symbol": sym, "params": first_params, "grid": grid}
            g1 = G.gate1_in_sample(E, cls, grid, ctx, split, allow_short)
            rec["G1"] = g1
            if not g1["pass"]:
                rec.update(verdict="REJECTED", reject_at="G1"); out["experiments"].append(rec); continue
            g2 = G.gate2_permutation(E, cls, grid, bars, fng, split, n_perm=args.perm, allow_short=allow_short)
            rec["G2"] = g2
            if not g2["pass"]:
                rec.update(verdict="REJECTED", reject_at="G2"); out["experiments"].append(rec); continue
            g3 = G.gate3_walk_forward(E, cls, grid, bars, fng, folds=args.wf_folds, allow_short=allow_short)
            rec["G3"] = g3
            if not g3["pass"]:
                rec.update(verdict="REJECTED", reject_at="G3"); out["experiments"].append(rec); continue
            g4 = G.gate4_forward_permutation(E, cls, grid, bars, fng, n_perm=args.perm, allow_short=allow_short)
            rec["G4"] = g4
            if not g4["pass"]:
                rec.update(verdict="REJECTED", reject_at="G4"); out["experiments"].append(rec); continue
            pb = G.pbo(E, cls, grid, bars, fng, allow_short=allow_short)
            dsr = G.finalize_metrics(E, cls, grid, bars, fng, allow_short=allow_short)
            qa = E.deterministic_selfcheck(bars, fng, cls, first_params, split)
            rec.update(PBO=pb, DSR=dsr, QA=qa)
            rec["verdict"] = "PAPER_CANDIDATE" if (
                qa["pass"] and pb.get("pbo") is not None and pb["pbo"] <= G.PBO_MAX
                and dsr.get("pass_dsr")) else "REJECTED"
            if rec["verdict"] != "PAPER_CANDIDATE":
                rec["reject_at"] = "FINAL_METRICS"
            out["experiments"].append(rec)

    survivors = [e for e in out["experiments"] if e["verdict"] == "PAPER_CANDIDATE"]
    out["summary"] = {"total": len(out["experiments"]), "survivors": len(survivors),
                      "verdict": "SURVIVOR_FOUND" if survivors else "NO_SURVIVOR",
                      "reject_at_counts": {k: sum(1 for e in out["experiments"] if e.get("reject_at") == k)
                                           for k in ["G1", "G2", "G3", "G4", "FINAL_METRICS"]},
                      "by_symbol": {s: {"total": sum(1 for e in out["experiments"] if e["symbol"] == s),
                                        "g1_pass": sum(1 for e in out["experiments"]
                                                       if e["symbol"] == s and e["G1"]["pass"])}
                                    for s in symbols}}
    with open(os.path.join(HERE, "reports", "research_report_v4.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(json.dumps({"verdict": out["summary"]["verdict"], "summary": out["summary"],
                      "doc_sha": doc_sha}, ensure_ascii=False))


if __name__ == "__main__":
    main()
