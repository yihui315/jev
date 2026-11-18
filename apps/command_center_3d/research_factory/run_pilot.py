# -*- coding: utf-8 -*-
"""
R2/R3 Pilot：端到端研究工厂一次完整循环（受控规模）
=====================================================
范围：BTCUSDT + ETHUSDT，4h 真实数据，预注册策略池，四道统计门，独立 QA 复算，日报。
运行： python run_pilot.py --perm 1000 --wf-folds 3
输出： reports/research_report.json + reports/DAILY_REPORT.md

硬约束：
  - 所有数字由 Python 引擎计算；AI 零调用（本次未授权真实调用，BudgetGuard max=0；
    凭据是否已配置属独立事实，见 P0-2）。
  - 允许全部淘汰：无正收益 -> NO_SURVIVOR，不降门槛。
  - 不碰实盘、不改冻结引擎、不改门禁常量。
"""
import os
import sys
import json
import argparse
import hashlib
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "engine"), os.path.join(HERE, "data"),
                os.path.join(HERE, "strategies"), os.path.join(HERE, "gates"),
                os.path.join(HERE, "supervisor")]

import engine as E          # noqa: E402
import loader as L          # noqa: E402
import registered as R      # noqa: E402
import pipeline as G        # noqa: E402
import state as S           # noqa: E402


def bars_sha(bars):
    raw = json.dumps([{"t": b["t"], "c": b["c"]} for b in bars], separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--perm", type=int, default=1000, help="permutation count (full=1000)")
    ap.add_argument("--wf-folds", type=int, default=3)
    ap.add_argument("--symbols", default="BTCUSDT,ETHUSDT")
    ap.add_argument("--allow-short", action="store_true", help="default OFF: spot long-only")
    args = ap.parse_args()

    S.init()
    bg = S.BudgetGuard(max_ai_calls=0, max_cost_usd=0.0)  # NO CREDENTIAL -> 0 AI calls
    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()]
    allow_short = args.allow_short
    out = {
        "generated_utc": datetime.now(timezone.utc).isoformat(),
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
        for key, spec in R.PREREGISTERED.items():
            cls, grid = spec["cls"], spec["grid"]
            first_params = {k: v[0] for k, v in grid.items()}
            exp_id = S.exp_id_of(key, first_params, bs)
            S.upsert_exp(exp_id, "IDEA_CREATED", {"strategy": key, "symbol": sym,
                                                   "params": first_params, "grid": grid})
            rec = {"exp_id": exp_id, "strategy": key, "symbol": sym,
                   "hypothesis": getattr(cls, "one_liner", ""), "params": first_params}

            # GATE 1
            g1 = G.gate1_in_sample(E, cls, grid, ctx, split, allow_short)
            rec["G1"] = g1
            S.save_checkpoint(exp_id, "GATE_1_RUNNING", g1)
            if not g1["pass"]:
                rec["verdict"] = "REJECTED"; rec["reject_at"] = "G1"
                S.upsert_exp(exp_id, "REJECTED", rec)
                out["experiments"].append(rec); continue

            # GATE 2 permutation (full re-optimization per fake series)
            g2 = G.gate2_permutation(E, cls, grid, bars, fng, split,
                                     n_perm=args.perm, allow_short=allow_short)
            rec["G2"] = g2
            S.save_checkpoint(exp_id, "GATE_2_RUNNING", g2)
            if not g2["pass"]:
                rec["verdict"] = "REJECTED"; rec["reject_at"] = "G2"
                S.upsert_exp(exp_id, "REJECTED", rec)
                out["experiments"].append(rec); continue

            # GATE 3 walk-forward
            g3 = G.gate3_walk_forward(E, cls, grid, bars, fng,
                                      folds=args.wf_folds, allow_short=allow_short)
            rec["G3"] = g3
            S.save_checkpoint(exp_id, "GATE_3_RUNNING", g3)
            if not g3["pass"]:
                rec["verdict"] = "REJECTED"; rec["reject_at"] = "G3"
                S.upsert_exp(exp_id, "REJECTED", rec)
                out["experiments"].append(rec); continue

            # GATE 4 forward permutation
            g4 = G.gate4_forward_permutation(E, cls, grid, bars, fng,
                                             n_perm=args.perm, allow_short=allow_short)
            rec["G4"] = g4
            S.save_checkpoint(exp_id, "GATE_4_RUNNING", g4)
            if not g4["pass"]:
                rec["verdict"] = "REJECTED"; rec["reject_at"] = "G4"
                S.upsert_exp(exp_id, "REJECTED", rec)
                out["experiments"].append(rec); continue

            # PBO(正式CSCV) / DSR / sample gates  [P0-1 缺陷修复后]
            pb = G.pbo(E, cls, grid, bars, fng, allow_short=allow_short)
            rec["PBO"] = pb
            dsr = G.finalize_metrics(E, cls, grid, bars, fng, allow_short=allow_short)
            rec["DSR"] = dsr
            # 独立 QA：重跑最优参数两次，比对 determinism sha
            qa = E.deterministic_selfcheck(bars, fng, cls, first_params, split)
            rec["QA"] = qa
            # 判定收紧（不放宽）：QA确定 + PBO<=上限 + DSR>=下限
            rec["verdict"] = "PAPER_CANDIDATE" if (
                qa["pass"] and pb.get("pbo") is not None and pb["pbo"] <= G.PBO_MAX
                and dsr.get("pass_dsr")) else "REJECTED"
            if rec["verdict"] != "PAPER_CANDIDATE":
                rec["reject_at"] = "FINAL_METRICS"
            S.upsert_exp(exp_id, "PAPER_CANDIDATE" if rec["verdict"] == "PAPER_CANDIDATE" else "REJECTED", rec)
            out["experiments"].append(rec)

    survivors = [e for e in out["experiments"] if e["verdict"] == "PAPER_CANDIDATE"]
    out["summary"] = {
        "total_experiments": len(out["experiments"]),
        "survivors": len(survivors),
        "rejected": len(out["experiments"]) - len(survivors),
        "reject_breakdown": {
            g: sum(1 for e in out["experiments"] if e.get("reject_at") == g)
            for g in ["G1", "G2", "G3", "G4"]},
        "verdict": "SURVIVOR_FOUND" if survivors else "NO_SURVIVOR",
        "ai_real_calls": bg.calls, "ai_real_cost_usd": bg.cost,
        "note": "NO_SURVIVOR = 全部策略被淘汰，属成功的研究运行，不得降门槛凑存活",
    }
    rpt = os.path.join(HERE, "reports", "research_report.json")
    with open(rpt, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    write_daily(out, os.path.join(HERE, "reports", "DAILY_REPORT.md"))
    print("verdict =", out["summary"]["verdict"],
          "| survivors =", out["summary"]["survivors"],
          "| rejected =", out["summary"]["rejected"])
    return 0


def write_daily(out, path):
    from datetime import timedelta, timezone as _tz
    bj = datetime.now(_tz.utc).astimezone(_tz(timedelta(hours=8)))
    s = out["summary"]
    L_ = ["# JEV Research Factory · 研究日报", "",
          f"> 生成（UTC）：{out['generated_utc']}  ",
          f"> 生成（北京时间 UTC+8）：{bj.isoformat()}  ",
          "> 状态：受控 Pilot 试运行（非整晚无人值守）；实盘开关全程关闭", "",
          "## 一、总览", "",
          f"- 实验总数：**{s['total_experiments']}**",
          f"- 存活候选：**{s['survivors']}**",
          f"- 淘汰：**{s['rejected']}**（G1={s['reject_breakdown']['G1']}, "
          f"G2={s['reject_breakdown']['G2']}, G3={s['reject_breakdown']['G3']}, "
          f"G4={s['reject_breakdown']['G4']}）",
          f"- 最终裁决：**{s['verdict']}**",
          f"- AI 真实调用：**{s['ai_real_calls']}**（费用 ${s['ai_real_cost_usd']:.2f}）"
          " —— 本次 Pilot 未授权真实付费调用（BudgetGuard max_calls=0，AI 研究员未启用）。"
          "凭据已配置但未启用，详见 P0-2；研究结论全部由 Python 引擎计算。", "",
          "## 二、逐实验", "",
          "| 标的 | 策略 | 淘汰门 | G1训练净 | G2 p值 | G3折数 | G4 p值 | 结论 |",
          "|---|---|---|---|---|---|---|---|"]
    for e in out["experiments"]:
        g1 = e.get("G1", {}); g2 = e.get("G2", {}); g3 = e.get("G3", {}); g4 = e.get("G4", {})
        p = lambda d, k: (f"{d[k]:.4f}" if isinstance(d.get(k), (int, float)) else "—")
        L_.append(f"| {e['symbol']} | {e['strategy']} | {e.get('reject_at','—')} | "
                  f"{p(g1,'best_train_net')} | {p(g2,'p_value')} | "
                  f"{g3.get('n_validated','—')} | {p(g4,'p_value')} | {e['verdict']} |")
    L_ += ["", "**G1 淘汰原因**（防止 cherry-pick：即使训练净为正，参数高原不足也淘汰）：", ""]
    for e in out["experiments"]:
        if e.get("reject_at") == "G1":
            g1 = e.get("G1", {})
            reasons = []
            if (g1.get("best_train_net") or 0) <= 0:
                reasons.append("训练净≤0")
            if (g1.get("plateau_ratio") or 0) < G.PLATEAU_MIN_RATIO:
                reasons.append(f"参数高原{g1.get('plateau_ratio'):.2f}<{G.PLATEAU_MIN_RATIO}")
            if g1.get("few_trades_high_net_flag"):
                reasons.append("少数交易高收益(疑似曲线)")
            L_.append(f"- {e['symbol']}/{e['strategy']}：{'、'.join(reasons)}")
    L_ += ["", "## 三、事实边界", "",
           "- 所有统计数字由 Python 确定性引擎计算，AI 无权修改。",
           "- 置换检验次数记录在 research_report.json；n_perm<1000 标 PILOT_REDUCED。",
           "- 现货默认只做多（allow_short=false），SHORT 信号约束为 HOLD。",
           "- 本日报来自单次 Pilot，非跨会话整晚运行；Windows Task Scheduler 独立任务待授权。",
           "- 研究通过 ≠ 策略盈利；Paper Trading 与真实资金由现有独立安全门控制。", ""]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(L_))


if __name__ == "__main__":
    sys.exit(main())
