"""Verify the three P0-1 gate fixes work and do NOT lower thresholds.

Portable in-repo copy of the verification that was originally run from D:/tmp.
Run from anywhere: python gates/verify_gate_fixes.py
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)
sys.path[:0] = [RF, os.path.join(RF, "engine"), os.path.join(RF, "data"),
                os.path.join(RF, "gates"), os.path.join(RF, "strategies")]

import engine as E          # noqa: E402
import pipeline as G        # noqa: E402
import acceptance_samples as A  # noqa: E402

# 1) thresholds unchanged (except the newly added, stricter DSR_MIN)
expected = {"MIN_SAMPLE_COUNT": 100, "MIN_OOS_TRADES": 30, "MAX_DRAWDOWN": 0.20,
            "PBO_MAX": 0.50, "GATE2_P_MAX": 0.05, "GATE4_P_MAX_1Y": 0.05,
            "GATE4_P_MAX_2Y": 0.01, "PLATEAU_MIN_RATIO": 0.5}
for k, v in expected.items():
    assert G.GATE_RULES[k] == v, (k, G.GATE_RULES[k], v)
print("[PASS] all pre-existing thresholds unchanged; new DSR_MIN=",
      G.GATE_RULES["DSR_MIN"])

# 2) G4 symmetry: real and permuted both use _train_select_oos_net
assert hasattr(G, "_train_select_oos_net")
bars, split = A.gen_bars(600, "oos_dead", seed=3)
ctx = E.build_context(bars, [])
net, bp, bt = G._train_select_oos_net(E, A.SwingLong, {"fast": [6, 12]},
                                      ctx, split, False)
assert bp is not None
print("[PASS] G4 shared selection primitive:", "oos_net=%.4f" % net, "params=", bp)

g4 = G.gate4_forward_permutation(E, A.SwingLong, {"fast": [6, 12]}, bars, [],
                                 n_perm=50, allow_short=False)
assert "selection_symmetry" in g4 and "FIXED" in g4["selection_symmetry"]
assert "fake_oos_net_mean" in g4
print("[PASS] G4 symmetry field:", g4["selection_symmetry"],
      "| p=", round(g4["p_value"], 4))

# 3) PBO is now formal CSCV
pb = G.pbo(E, A.SwingLong, {"fast": [6, 12, 20]}, bars, [], allow_short=False)
assert pb.get("method") == "CSCV_Bailey_LopezDePrado", pb
assert pb.get("n_splits") == 70, pb
print("[PASS] PBO method:", pb["method"], "| n_splits=", pb["n_splits"],
      "| pbo=", round(pb["pbo"], 4))

# 4) legacy fallback kept for comparison only
pb_old = G.pbo(E, A.SwingLong, {"fast": [6, 12, 20]}, bars, [],
               allow_short=False, use_cscv=False)
assert pb_old.get("method") == "single_split_legacy"
print("[PASS] PBO legacy fallback:", pb_old["method"],
      "| pbo=", round(pb_old["pbo"], 4))

# 5) DSR is implemented and finalized
dsr = G.finalize_metrics(E, A.SwingLong, {"fast": [6, 12, 20]}, bars, [],
                         allow_short=False)
assert "dsr" in dsr and "pass_dsr" in dsr
assert dsr.get("method") == "Deflated_Sharpe_Bailey_LopezDePrado", dsr
print("[PASS] DSR finalized: dsr=", dsr.get("dsr"),
      "| pass_dsr=", dsr.get("pass_dsr"), "| dsr_min=", dsr.get("dsr_min"))

print("\nALL FIX VERIFICATIONS PASS")
