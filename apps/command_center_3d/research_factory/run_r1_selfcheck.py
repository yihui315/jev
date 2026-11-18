# -*- coding: utf-8 -*-
"""
R1 自检入口：证明研究工厂的确定性引擎 + 真实数据链路可用。
运行： python run_r1_selfcheck.py
输出： reports/r1_selfcheck.json
"""
import os
import sys
import json
import hashlib
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "engine"))
sys.path.insert(0, os.path.join(HERE, "data"))
sys.path.insert(0, os.path.join(HERE, "strategies"))

import engine as E          # noqa: E402
import loader as L          # noqa: E402
import registered as R      # noqa: E402


def main():
    out = {"generated_utc": datetime.now(timezone.utc).isoformat(), "checks": []}

    # 1) 溯源与 manifest 校验
    prov = L.provenance_summary()
    out["provenance"] = prov
    mf_ok = all(c["status"] in ("OK",) for c in prov["manifest_check"] if c.get("expected"))
    out["checks"].append({"name": "manifest_sha256", "pass": mf_ok,
                          "detail": prov["manifest_check"]})

    # 2) 真实数据加载（BTC/ETH 4h + FNG）
    btc, bmeta = L.load_bars("BTCUSDT", "4h")
    eth, emeta = L.load_bars("ETHUSDT", "4h")
    fng, fmeta = L.load_fng()
    out["data"] = {"btc": bmeta, "eth": emeta,
                   "fng_n": len(fng),
                   "fng_source": fmeta.get("source_url"),
                   "fng_fetched_at_utc": fmeta.get("fetched_at_utc")}

    # 3) 确定性自检：同一输入跑两次（用冻结引擎自带 BRC20_RSI_MR，已知有真实交易）
    frozen = E.frozen()
    old_strategies_path = os.path.join(HERE, "vendor", "strategies.py")
    import importlib.util
    spec = importlib.util.spec_from_file_location("jcc_frozen_strategies", old_strategies_path)
    smod = importlib.util.module_from_spec(spec)
    sys.modules["jcc_frozen_strategies"] = smod
    # strategies.py 里 `from backtest_engine import Context`，注入同名模块
    sys.modules["backtest_engine"] = frozen
    spec.loader.exec_module(smod)

    split = int(len(btc) * 0.72)
    ctx_btc = E.build_context(btc, fng)
    dc = E.deterministic_selfcheck(
        btc, fng, smod.Brc20RsiMeanReversion, {"oversold": 30, "overbought": 70}, split)
    out["checks"].append({"name": "determinism_BRC20_RSI_MR_BTC", "pass": dc["pass"], "detail": dc})

    # 4) 新策略池可运行性 smoke（每个策略一次，检查能否产出合法结构）
    strategy_smoke = []
    for key, specm in R.PREREGISTERED.items():
        cls = specm["cls"]
        first_params = {k: v[0] for k, v in specm["grid"].items()}
        try:
            r = E.run(cls, first_params, ctx_btc, split, allow_short=False)
            strategy_smoke.append({
                "strategy": key, "params": first_params, "ok": True,
                "n_trades": r["n_trades"], "net": r.get("full_net"),
                "determinism_sha256": r["determinism_sha256"],
            })
        except Exception as ex:
            strategy_smoke.append({"strategy": key, "params": first_params,
                                   "ok": False, "error": f"{type(ex).__name__}: {ex}"})
    out["strategy_smoke"] = strategy_smoke
    out["checks"].append({"name": "new_strategies_runnable",
                          "pass": all(s["ok"] for s in strategy_smoke),
                          "detail": strategy_smoke})

    # 5) 总判定
    out["R1_PASS"] = all(c["pass"] for c in out["checks"])
    rpt = os.path.join(HERE, "reports", "r1_selfcheck.json")
    with open(rpt, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("R1_PASS =", out["R1_PASS"])
    for c in out["checks"]:
        print(" -", c["name"], "=", "PASS" if c["pass"] else "FAIL")
    print("report:", rpt)
    return 0 if out["R1_PASS"] else 1


if __name__ == "__main__":
    sys.exit(main())
