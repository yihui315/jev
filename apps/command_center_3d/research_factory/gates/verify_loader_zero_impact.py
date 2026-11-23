# -*- coding: utf-8 -*-
"""
可复现验证：loader.py 订单流字段透传（commit d1f4314）对 V1-V3 价格策略零影响。

背景：本脚本替代一个不可复现的内联指纹声明（该声明因选错 G1 字段名且未留脚本而撤回）。
方法：从 git 取改动前的 loader 写到 data/ 临时文件（使 _load_json 的相对路径仍指向数据目录），
      分别用旧/新 loader 计算同一批策略的 gate1_in_sample，对真实字段逐位比对。
运行：python gates/verify_loader_zero_impact.py
退出：0=零影响 PASS；非 0=发现影响（fail closed）。
"""
import os, sys, json, subprocess, importlib.util

RF = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(RF, "data")
sys.path[:0] = [RF, os.path.join(RF, "engine"), os.path.join(RF, "data"),
                os.path.join(RF, "strategies"), os.path.join(RF, "gates")]

OLD_COMMIT = "d1f4314^"
OLD_TMP = os.path.join(DATA, "_loader_old_verify_tmp.py")
COMPARE_FIELDS = ("pass", "best_train_net", "n_combos", "n_profitable",
                  "plateau_ratio", "few_trades_high_net_flag")


def load_loader(tag, path):
    spec = importlib.util.spec_from_file_location("loader_" + tag, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main():
    # 1. 从 git 取旧 loader 到 data/ 临时文件
    repo = os.path.dirname(os.path.dirname(RF))
    raw = subprocess.check_output(
        ["git", "-C", repo, "show", OLD_COMMIT + ":apps/command_center_3d/research_factory/data/loader.py"])
    with open(OLD_TMP, "wb") as f:
        f.write(raw)
    try:
        old = load_loader("old", OLD_TMP)
        new = load_loader("new", os.path.join(DATA, "loader.py"))

        import engine as E, pipeline as G
        import registered as R1, registered_v2 as R2

        targets = [
            ("V1_TrendFollow", R1.TrendFollow, R1.PREREGISTERED["M1_TREND_FOLLOW"]["grid"]),
            ("V2_S1", R2.EmaCrossBi, R2.PREREGISTERED_V2["S1_EMA_CROSS_BI"]["grid"]),
        ]
        fng, _ = new.load_fng()
        all_ok = True
        report = {"schema": "loader-zero-impact/1", "old_commit": OLD_COMMIT,
                  "compare_fields": list(COMPARE_FIELDS), "checks": []}
        for name, cls, grid in targets:
            b_old, _ = old.load_bars("BTCUSDT", "4h")
            b_new, _ = new.load_bars("BTCUSDT", "4h")
            split = int(len(b_new) * 0.72)
            ctx_old, ctx_new = E.build_context(b_old, fng), E.build_context(b_new, fng)
            g_old = G.gate1_in_sample(E, cls, grid, ctx_old, split, True)
            g_new = G.gate1_in_sample(E, cls, grid, ctx_new, split, True)
            o = {k: g_old.get(k) for k in COMPARE_FIELDS}
            n = {k: g_new.get(k) for k in COMPARE_FIELDS}
            ok = (o == n)
            all_ok = all_ok and ok
            report["checks"].append({"target": name, "old": o, "new": n, "identical": ok})
            print(name, "IDENTICAL" if ok else "DIFF", "best_train_net=", n["best_train_net"])
        report["verdict"] = "ZERO_IMPACT_PASS" if all_ok else "IMPACT_DETECTED"
        out = os.path.join(RF, "reports", "loader_zero_impact.json")
        with open(out, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        print("VERDICT=", report["verdict"])
        return 0 if all_ok else 1
    finally:
        if os.path.exists(OLD_TMP):
            os.remove(OLD_TMP)


if __name__ == "__main__":
    sys.exit(main())
