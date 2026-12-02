# -*- coding: utf-8 -*-
"""JEV V3.1 / V5 DATA EDGE 验证 runner（H3 / H1 / H4）。

预注册冻结 commit a3c1c5f，文档 HYPOTHESIS_REGISTRY_V5.md。
门函数完全复用 pipeline.py，门槛不改；冻结引擎不改；零 AI 调用；零真实交易。
"""
import argparse
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "engine"), os.path.join(HERE, "data"),
                os.path.join(HERE, "strategies"), os.path.join(HERE, "gates")]

import engine as E
import pipeline as G
import data_adapter_v5 as A
import registered_v5 as R5


def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest()


def check_preregistration():
    doc = os.path.join(HERE, "reports", "HYPOTHESIS_REGISTRY_V5.md")
    frz = os.path.join(HERE, "reports", "HYPOTHESIS_REGISTRY_V5.freeze.json")
    f = json.load(open(frz, encoding="utf-8"))
    ds = sha(doc)
    if ds != f["document_sha256"]:
        raise SystemExit("PREREGISTRATION_V5 DRIFT: doc %s != %s" % (ds, f["document_sha256"]))
    data_root = "D:/数据分析/jev_v3_p0_baseline/data_edge"
    for rel, exp in f["immutable_inputs"].items():
        # 冻结清单路径分两类：仓库相对路径 与 data_edge 相对路径（raw/...）
        p = os.path.join(data_root, rel) if rel.startswith("raw/") else os.path.join(HERE, rel)
        if exp.startswith("PENDING"):
            continue
        if not os.path.exists(p):
            raise SystemExit("FROZEN INPUT MISSING: " + rel)
        if sha(p) != exp:
            raise SystemExit("FROZEN INPUT DRIFT: " + rel)
    if sha(os.path.join(HERE, "vendor", "backtest_engine.py")) != f["immutable_inputs"]["vendor/backtest_engine.py"]:
        raise SystemExit("ENGINE DRIFT")
    if sha(os.path.join(HERE, "gates", "pipeline.py")) != f["immutable_inputs"]["gates/pipeline.py"]:
        raise SystemExit("GATES DRIFT")
    # 补充锚点：数据补齐后新增的输入清单（非假设/门槛变更），存在则必须校验
    sup_path = os.path.join(HERE, "reports", "HYPOTHESIS_REGISTRY_V5.freeze.supplement.json")
    if os.path.exists(sup_path):
        sup = json.load(open(sup_path, encoding="utf-8"))
        for rel, exp in sup.get("immutable_inputs_added", {}).items():
            p = os.path.join(data_root, rel) if rel.startswith("raw/") else os.path.join(HERE, rel)
            if not os.path.exists(p) or sha(p) != exp:
                raise SystemExit("SUPPLEMENT DRIFT: " + rel)
        f["_supplement_applied"] = True
    return f, ds


def data_ready(hyp):
    root = "D:/数据分析/jev_v3_p0_baseline/data_edge/raw"
    if hyp == "H3":
        p = os.path.join(root, "spot_aggtrades", "MANIFEST.json")
        if not os.path.exists(p):
            return False, "H3_MANIFEST_NOT_READY"
        m = json.load(open(p, encoding="utf-8"))
        if m.get("total_success_files") != m.get("total_expected_files") or m.get("total_failed_files"):
            return False, "H3_COLLECTION_INCOMPLETE"
    if hyp == "H1":
        p = os.path.join(root, "mark_monthly", "MANIFEST.json")
        if not os.path.exists(p):
            return False, "H1_MARK_MANIFEST_NOT_READY"
    if hyp == "H4":
        p = os.path.join(root, "basis", "MANIFEST.json")
        if not os.path.exists(p):
            return False, "H4_BASIS_MANIFEST_NOT_READY"
    return True, "READY"


def build_bars(hyp, sym, q, max_bars):
    if hyp == "H3":
        cache = os.path.join(HERE, "data", "h3_bar_cache",
                             "h3_bars_%s_q%s.json" % (sym, str(q).replace(".", "")))
        if os.path.exists(cache):
            obj = json.load(open(cache, encoding="utf-8"))
            if obj.get("symbol") == sym and obj.get("q") == q:
                bars = obj["bars"]
            else:
                raise SystemExit("H3_CACHE_MISMATCH: " + cache)
        else:
            bars = A.load_aggtrades_bars(sym, q)
    elif hyp == "H1":
        bars = A.build_h1_bars(sym)
    elif hyp == "H4":
        bars = A.load_basis_bars(sym)
    else:
        raise SystemExit("UNKNOWN HYPOTHESIS " + hyp)
    # 统一窗口策略：取最近 max_bars 根，规则对所有策略/资产一致，不针对结果选择。
    if max_bars and len(bars) > max_bars:
        bars = bars[-max_bars:]
    return bars


def run_one(hyp, key, spec, sym, bars, fng, perm, folds):
    cls, grid = spec["cls"], spec["grid"]
    first = {k: v[0] for k, v in grid.items()}
    rec = {"hypothesis": hyp, "strategy": key, "symbol": sym,
           "params": dict(first), "grid": grid, "n_bars": len(bars),
           "ts_start": bars[0]["t"] if bars else None, "ts_end": bars[-1]["t"] if bars else None}
    split = int(len(bars) * 0.72)
    ctx = E.build_context(bars, fng)
    t0 = time.time()
    gates = [("G1", lambda: G.gate1_in_sample(E, cls, grid, ctx, split, True)),
             ("G2", lambda: G.gate2_permutation(E, cls, grid, bars, fng, split, n_perm=perm, allow_short=True)),
             ("G3", lambda: G.gate3_walk_forward(E, cls, grid, bars, fng, folds=folds, allow_short=True)),
             ("G4", lambda: G.gate4_forward_permutation(E, cls, grid, bars, fng, n_perm=perm, allow_short=True))]
    for name, fn in gates:
        r = fn()
        rec[name] = r
        if not r.get("pass"):
            rec.update(verdict="REJECTED", reject_at=name, elapsed_sec=round(time.time() - t0, 1))
            return rec
    pb = G.pbo(E, cls, grid, bars, fng, allow_short=True)
    dsr = G.finalize_metrics(E, cls, grid, bars, fng, allow_short=True)
    qa = E.deterministic_selfcheck(bars, fng, cls, first, split)
    rec.update(PBO=pb, DSR=dsr, QA=qa)
    ok = (qa.get("pass") and pb.get("pbo") is not None and pb["pbo"] <= G.PBO_MAX
          and dsr.get("pass_dsr"))
    rec.update(verdict="PAPER_CANDIDATE" if ok else "REJECTED",
               reject_at=None if ok else "FINAL_METRICS",
               elapsed_sec=round(time.time() - t0, 1))
    return rec


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hyp", required=True, choices=["H1", "H3", "H4"])
    ap.add_argument("--perm", type=int, default=1000)
    ap.add_argument("--wf-folds", type=int, default=3)
    ap.add_argument("--symbols", default="BTCUSDT,ETHUSDT")
    ap.add_argument("--max-bars", type=int, default=0, help="0=全部；统一取最近N根，规则对所有策略一致")
    args = ap.parse_args()

    freeze, doc_sha = check_preregistration()
    ready, why = data_ready(args.hyp)
    if not ready:
        print(json.dumps({"verdict": "DATA_NOT_READY", "reason": why}, ensure_ascii=False))
        return
    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()]
    out = {"generated_utc": datetime.now(timezone.utc).isoformat(),
           "pilot": "V5_DATA_EDGE_" + args.hyp,
           "preregistration": {"doc_sha256": doc_sha, "freeze_commit": "a3c1c5f",
                               "frozen_at_utc": freeze["frozen_at_utc"]},
           "config": {"perm": args.perm, "wf_folds": args.wf_folds, "symbols": symbols,
                      "max_bars": args.max_bars, "gate_rules": G.GATE_RULES,
                      "cost": E.frozen().SIDE_COST, "ai_calls": 0, "real_money": False},
           "experiments": []}

    matrix = R5.PREREGISTERED_V5[args.hyp]
    for sym in symbols:
        for key, spec in matrix.items():
            qs = spec.get("q_values", [None])
            for q in qs:
                bars = build_bars(args.hyp, sym, q, args.max_bars)
                if len(bars) < G.MIN_SAMPLE_COUNT:
                    out["experiments"].append({"hypothesis": args.hyp, "strategy": key, "symbol": sym,
                                               "q": q, "verdict": "REJECTED", "reject_at": "INSUFFICIENT_DATA",
                                               "n_bars": len(bars)})
                    continue
                rec = run_one(args.hyp, key, spec, sym, bars, [], args.perm, args.wf_folds)
                rec["q"] = q
                out["experiments"].append(rec)
                print("DONE %s %s q=%s -> %s @ %s" % (sym, key, q, rec["verdict"], rec.get("reject_at")), flush=True)

    surv = [e for e in out["experiments"] if e["verdict"] == "PAPER_CANDIDATE"]
    out["summary"] = {
        "total": len(out["experiments"]), "survivors": len(surv),
        "verdict": "SURVIVOR_FOUND" if surv else "NO_SURVIVOR",
        "reject_at_counts": {k: sum(1 for e in out["experiments"] if e.get("reject_at") == k)
                             for k in ["G1", "G2", "G3", "G4", "FINAL_METRICS", "INSUFFICIENT_DATA"]},
    }
    p = os.path.join(HERE, "reports", "research_report_v5_%s.json" % args.hyp)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print(json.dumps({"report": p, "summary": out["summary"]}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
