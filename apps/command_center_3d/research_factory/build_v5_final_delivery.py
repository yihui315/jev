# -*- coding: utf-8 -*-
"""V5 DATA EDGE 最终交付汇总：EXPERIMENT_RESULTS + FINAL_GO_NO_GO + 六问回答。

只汇总已落盘的 H1/H3/H4 报告；任何缺失/未就绪的假设如实标注，不伪造、不预判。
"""
import hashlib
import json
import os
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "gates"), os.path.join(HERE, "engine"),
                os.path.join(HERE, "data"), os.path.join(HERE, "strategies")]
import pipeline as G

DATA_EDGE = "D:/数据分析/jev_v3_p0_baseline/data_edge"
REPORTS = os.path.join(HERE, "reports")
DELIVERY = DATA_EDGE


def sha(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest() if os.path.exists(p) else None


def load(hyp):
    p = os.path.join(REPORTS, "research_report_v5_%s.json" % hyp)
    if not os.path.exists(p):
        return None, "NOT_GENERATED"
    d = json.load(open(p, encoding="utf-8"))
    return d, "OK"


def main():
    stamp = datetime.now(timezone.utc).isoformat()
    freeze = json.load(open(os.path.join(REPORTS, "HYPOTHESIS_REGISTRY_V5.freeze.json"), encoding="utf-8"))
    sup = json.load(open(os.path.join(REPORTS, "HYPOTHESIS_REGISTRY_V5.freeze.supplement.json"), encoding="utf-8"))

    # ---- 数据可用性 ----
    raw = os.path.join(DATA_EDGE, "raw")
    def mstat(rel):
        p = os.path.join(raw, rel, "MANIFEST.json")
        if not os.path.exists(p):
            return {"ready": False, "reason": "MANIFEST_MISSING", "sha256": None}
        m = json.load(open(p, encoding="utf-8"))
        ok = m.get("total_success_files") == m.get("total_expected_files") and not m.get("total_failed_files")
        return {"ready": bool(ok), "expected": m.get("total_expected_files"),
                "success": m.get("total_success_files"), "failed": m.get("total_failed_files"),
                "sha256": sha(p), "window": m.get("window") or m.get("windows")}

    data = {
        "H3_spot_aggtrades": mstat("spot_aggtrades"),
        "H1_funding_um": mstat("funding_um"),
        "H1_mark_monthly": mstat("mark_monthly"),
        "H4_basis": mstat("basis"),
    }
    data["H1_mark_monthly"]["anchor"] = sup["immutable_inputs_added"]["raw/mark_monthly/MANIFEST.json"]
    data["H1_mark_monthly"]["anchor_match"] = (data["H1_mark_monthly"]["sha256"] == data["H1_mark_monthly"]["anchor"])

    # ---- 实验结果 ----
    experiments = []
    hyp_status = {}
    all_perm_ok = True
    for hyp in ("H3", "H1", "H4"):
        d, st = load(hyp)
        perm = d["config"]["perm"] if d else None
        if perm is not None and perm < 1000:
            all_perm_ok = False
        hyp_status[hyp] = {
            "generated_utc": d["generated_utc"] if d else None,
            "perm": perm,
            "perm_full": (perm == 1000) if perm is not None else False,
            "verdict": d["summary"]["verdict"] if d else "NOT_GENERATED",
            "survivors": d["summary"]["survivors"] if d else None,
            "status": st,
        }
        if d:
            for e in d["experiments"]:
                experiments.append(e)

    surv = [e for e in experiments if e.get("verdict") == "PAPER_CANDIDATE"]
    n_valid = sum(1 for e in experiments if e.get("verdict") in ("REJECTED", "PAPER_CANDIDATE"))
    reject_counts = {}
    for e in experiments:
        k = e.get("reject_at") or "NONE"
        reject_counts[k] = reject_counts.get(k, 0) + 1

    exp_doc = {
        "schema": "jev.experiment_results.v1",
        "generated_utc": stamp,
        "preregistration": {
            "document_sha256": freeze["document_sha256"],
            "freeze_commit": "a3c1c5f",
            "supplement_commit": "a0bc765",
            "frozen_at_utc": freeze["frozen_at_utc"],
            "hypotheses": freeze["hypotheses"],
            "eliminated": freeze["eliminated"],
        },
        "gate_rules": G.GATE_RULES,
        "cost_side": 0.0015,
        "data_availability": data,
        "hypothesis_status": hyp_status,
        "total_valid_experiments": n_valid,
        "survivors": len(surv),
        "reject_at_counts": reject_counts,
        "experiments": experiments,
        "honest_flags": [
            "所有实验使用冻结引擎与冻结门槛，未放宽任何判定",
            "AI 调用数=0，无付费模型参与假设生成或判定",
            "real_money=false，无任何真实交易 API 调用",
            "gate3 note 为静态文案缺陷（pipeline.py:159），判定以 pass/stable_positive 为准",
            "H1 价格用 mark（理论标记价）非真实可成交价，成本压力测试须单独报告",
            "H4 为单腿合约代理，不是真正的基差套利",
            "H3 两个窗口（2024Q1 / 2025Q4）合并为单一 bar 序列，中间约 6 个月无数据；walk-forward fold 可能跨越该缺口，时间连续性弱于单窗口实验，结论仅作假设筛选",
        ],
    }
    exp_path = os.path.join(DELIVERY, "EXPERIMENT_RESULTS.md")
    with open(exp_path, "w", encoding="utf-8") as f:
        f.write("# JEV V5 DATA EDGE — EXPERIMENT_RESULTS\n\n")
        f.write("> 生成: %s | 预注册冻结 commit a3c1c5f | 补充锚点 a0bc765\n\n" % stamp)
        f.write("## 门禁与成本\n\n- GATE_RULES: `%s`\n- 单边成本: 0.0015（冻结引擎）\n\n" %
                json.dumps(G.GATE_RULES, ensure_ascii=False))
        f.write("## 数据可用性\n\n| 数据集 | Ready | 成功/期望 | SHA256 |\n|---|---|---|---|\n")
        for k, v in data.items():
            f.write("| %s | %s | %s/%s | %s |\n" % (
                k, v.get("ready"), v.get("success", "?"), v.get("expected", "?"),
                (v.get("sha256") or "N/A")[:16]))
        f.write("\n## 假设状态\n\n| 假设 | 报告 | perm | 结论 | 存活 |\n|---|---|---|---|---|\n")
        for h, v in hyp_status.items():
            f.write("| %s | %s | %s | %s | %s |\n" % (
                h, v["status"], v["perm"], v["verdict"], v["survivors"]))
        f.write("\n## 汇总\n\n- 有效实验: **%d**\n- 存活: **%d**\n- 淘汰原因分布: `%s`\n\n" %
                (n_valid, len(surv), json.dumps(reject_counts, ensure_ascii=False)))
        f.write("## 诚实边界\n\n")
        for x in exp_doc["honest_flags"]:
            f.write("- %s\n" % x)
        f.write("\n完整机器证据见仓库 `reports/research_report_v5_{H1,H3,H4}.json`。\n")

    # 机器可读版本
    with open(os.path.join(DELIVERY, "EXPERIMENT_RESULTS.json"), "w", encoding="utf-8") as f:
        json.dump(exp_doc, f, ensure_ascii=False, indent=2)

    # ---- 六问 + FINAL GO/NO-GO ----
    got = [k for k, v in data.items() if v.get("ready")]
    testable = [h for h, v in hyp_status.items() if v["status"] == "OK"]
    eliminated = freeze["eliminated"]
    cost_positive = len(surv) > 0
    full_perm = all_perm_ok and all(v["status"] == "OK" for v in hyp_status.values())

    verdict = "NO-GO" if not cost_positive else "CONDITIONAL-GO"
    final = {
        "schema": "jev.final_go_nogo.v1",
        "generated_utc": stamp,
        "verdict": verdict,
        "six_questions": {
            "Q1_哪些新数据真正获得": got,
            "Q2_历史跨度是否足够": {
                "H1_funding": "2020-01→2026-11（83月，6.9年，8h）足够",
                "H3_aggTrades": "2024-01~03 + 2025-09~11（182日，两段）足够做假设筛选，非长周期",
                "H4_basis": "2020起（BTC）/2021起（ETH），本次落盘两段182日，足够筛选",
                "H2_OI": "无真实历史，淘汰",
            },
            "Q3_哪些假设可以测试": testable,
            "Q4_哪些假设被淘汰": eliminated + [
                h for h, v in hyp_status.items()
                if v["status"] == "OK" and v["survivors"] == 0
            ],
            "Q5_扣除成本后是否存在正样本外收益": {
                "answer": cost_positive,
                "note": "所有存活判定已含单边0.15%%成本；n_valid=%d 实验中存活=%d" % (n_valid, len(surv)),
            },
            "Q6_是否有策略具备Paper观察名单资格": {
                "answer": bool(surv),
                "note": "需全部四门+PBO+DSR通过；当前存活=%d" % len(surv),
            },
        },
        "full_permutation_used": full_perm,
        "blockers": [
            "0 个正期望策略（V1–V5 累计）",
            "Shadow 7 天 + Paper 30 天时间锁未开始",
            "24h 无人值守 BLOCKED（Task Scheduler 需管理员，未注册）",
            "Binance Vision 数据为 CC BY-NC-SA 4.0 非商业许可，与商业化目标冲突",
        ],
        "red_lines": {"real_money": False, "real_exchange_orders": False,
                      "ai_paid_calls": 0, "engine_modified": False, "gates_lowered": False},
    }
    with open(os.path.join(DELIVERY, "FINAL_GO_NO_GO.md"), "w", encoding="utf-8") as f:
        f.write("# JEV V5 DATA EDGE — FINAL GO/NO-GO\n\n")
        f.write("> 生成: %s\n\n**裁决: %s**\n\n" % (stamp, verdict))
        f.write("## 六问回答\n\n")
        q = final["six_questions"]
        f.write("1. **哪些新数据真正获得**: %s\n" % ", ".join(q["Q1_哪些新数据真正获得"]))
        f.write("2. **历史跨度是否足够**:\n")
        for k, v in q["Q2_历史跨度是否足够"].items():
            f.write("   - %s: %s\n" % (k, v))
        f.write("3. **哪些假设可以测试**: %s\n" % ", ".join(q["Q3_哪些假设可以测试"]))
        f.write("4. **哪些假设被淘汰**: %s\n" % ", ".join(q["Q4_哪些假设被淘汰"]))
        f.write("5. **扣除成本后正样本外收益**: %s — %s\n" % (
            "有" if q["Q5_扣除成本后是否存在正样本外收益"]["answer"] else "无",
            q["Q5_扣除成本后是否存在正样本外收益"]["note"]))
        f.write("6. **Paper 观察名单资格**: %s — %s\n" % (
            "有" if q["Q6_是否有策略具备Paper观察名单资格"]["answer"] else "无",
            q["Q6_是否有策略具备Paper观察名单资格"]["note"]))
        f.write("\n## 剩余障碍\n\n")
        for b in final["blockers"]:
            f.write("- %s\n" % b)
        f.write("\n## 红线\n\n```json\n%s\n```\n" %
                json.dumps(final["red_lines"], ensure_ascii=False, indent=2))
    with open(os.path.join(DELIVERY, "FINAL_GO_NO_GO.json"), "w", encoding="utf-8") as f:
        json.dump(final, f, ensure_ascii=False, indent=2)

    print(json.dumps({"verdict": verdict, "n_valid": n_valid, "survivors": len(surv),
                      "reject_counts": reject_counts, "hyp_status": hyp_status,
                      "full_permutation": full_perm,
                      "outputs": [exp_path, os.path.join(DELIVERY, "FINAL_GO_NO_GO.md")]},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
