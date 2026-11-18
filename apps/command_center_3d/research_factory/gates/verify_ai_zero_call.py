"""Verify ai_researcher default is zero-call and blocked without authorization.

Portable in-repo copy of the verification that was originally run from D:/tmp.
Run from anywhere: python gates/verify_ai_zero_call.py
"""
import os
import sys
import json

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)
sys.path[:0] = [RF, os.path.join(RF, "supervisor"), os.path.join(RF, "gates")]

import ai_researcher as A   # noqa: E402
import state as S           # noqa: E402

# default BudgetGuard: 0 calls, 0 cost
bg = S.BudgetGuard(max_ai_calls=0, max_cost_usd=0.0)
r1 = A.hypothesize({"symbol": "BTCUSDT", "interval": "4h"}, bg,
                   enable_real_call=False)
print("default(enable=False):", json.dumps(r1, ensure_ascii=False))
assert r1["ai_real_calls"] == 0 and r1["status"] == "BLOCKED_REAL_CALL_NOT_ENABLED"

# even with enable=True, a zero budget must block before any spend
r2 = A.hypothesize({"symbol": "BTCUSDT", "interval": "4h"}, bg,
                   enable_real_call=True)
print("enable=True but budget=0:", json.dumps(r2, ensure_ascii=False))
assert r2["ai_real_calls"] == 0 and r2["status"] == "BLOCKED_BY_BUDGET_GUARD"

assert bg.calls == 0 and bg.cost == 0.0, "no real call must have happened"
print("PASS: default zero-call + budget gate both hold; no token spent")
