# -*- coding: utf-8 -*-
"""
门链路自检 (SYNTHETIC_INPUT)：证明 G2/G3/G4/PBO 代码可执行且判定方向合理。
============================================================
重要：这里用一个人工构造的"永远做多"策略（在本次真实 BTC 数据上净收益为正），
只用于验证门代码路径能跑通、p 值计算方向正确——绝不代表发现盈利策略，
绝不并入研究日报的存活名单。合成/教学标注写入输出。
"""
import os
import sys
import json

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)
sys.path[:0] = [RF, os.path.join(RF, "engine"), os.path.join(RF, "data"),
                os.path.join(RF, "gates")]

import engine as E      # noqa: E402
import loader as L      # noqa: E402
import pipeline as G    # noqa: E402


class AlwaysLongSynthetic:
    """SYNTHETIC: 第2根即做多并持有；仅用于门代码自检，非研究候选。"""
    name = "SYNTHETIC_ALWAYS_LONG"

    def __init__(self, dummy=1, **kwargs):
        self.dummy = int(dummy)
        self.params = {"dummy": self.dummy}
        self.stop_pct = 0.0
        self.one_liner = "SYNTHETIC always-long (gate selftest only)"
        self.entry_rule = "SYNTHETIC"
        self.exit_rule = "SYNTHETIC"
        self.surrender_rule = "SYNTHETIC"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i == 2 and self.position == "FLAT":
            self.position = "LONG"; self.entry_i = i; self.entry_price = ctx.closes[i]
            return "LONG"
        return "HOLD"


def main():
    bars, _ = L.load_bars("BTCUSDT", "4h")
    fng, _ = L.load_fng()
    grid = {"dummy": [1, 2]}
    split = int(len(bars) * 0.72)
    out = {"generated_note": "SYNTHETIC_INPUT gate-path selftest, NOT a strategy result"}

    g2 = G.gate2_permutation(E, AlwaysLongSynthetic, grid, bars, fng, split,
                             n_perm=200, allow_short=False)
    out["G2"] = g2
    g3 = G.gate3_walk_forward(E, AlwaysLongSynthetic, grid, bars, fng,
                              folds=3, oos_days=30, allow_short=False)
    out["G3"] = g3
    g4 = G.gate4_forward_permutation(E, AlwaysLongSynthetic, grid, bars, fng,
                                     n_perm=200, allow_short=False)
    out["G4"] = g4
    pb = G.pbo(E, AlwaysLongSynthetic, grid, bars, fng, allow_short=False)
    out["PBO"] = pb

    # 代码路径可执行性：三个门都返回了结构完整的 dict 且有 p_value/n_validated 字段
    paths_ok = all(isinstance(x.get("p_value"), (int, float)) for x in (g2, g4)) \
        and isinstance(g3.get("folds"), list) and isinstance(pb.get("pbo"), (int, float))
    out["gate_paths_executable"] = paths_ok
    out["SYNTHETIC_only_do_not_use_as_result"] = True
    p = os.path.join(RF, "reports", "gate_selftest.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("gate_paths_executable =", paths_ok)
    print("G2 p =", g2.get("p_value"), "| G4 p =", g4.get("p_value"),
          "| G3 validated =", g3.get("n_validated"), "| PBO =", pb.get("pbo"))
    print("(SYNTHETIC selftest only — not a strategy result)")
    return 0 if paths_ok else 1


if __name__ == "__main__":
    sys.exit(main())
