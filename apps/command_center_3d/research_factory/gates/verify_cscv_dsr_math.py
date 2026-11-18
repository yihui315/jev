# -*- coding: utf-8 -*-
"""
独立数学验证 CSCV-PBO / DSR（known-answer tests，不用项目自检）。
P0-1 复核证据：确认 cscv_dsr.py 实现正确，且澄清两处测试方法学陷阱。

关键纠错（如实记录，避免后来者踩坑）：
  1) PBO 的 top_k_fraction 必须按 CSCV 惯例取小值（K=1，即 1/N）。
     若取 0.5（K=N/2），top-K 天然包含中位策略，PBO≈0.5 是正确行为，
     不能用它检验"强优势应低 PBO"——那会得到看似相反的假象。
  2) identical 策略必须用真随机(固定seed)，不能用 sin(i+j) 等确定性周期函数；
     周期结构在 IS/OOS 块间相关，会破坏"无选择效应→PBO≈0.5"的前提。

用法: python gates/verify_cscv_dsr_math.py  -> 退出码 0=全部通过
"""
import os
import sys
import math
import random

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import cscv_dsr as D  # noqa: E402

checks = []

def ck(name, ok, val):
    checks.append((name, bool(ok), val))

# ---- 基础分布函数 ----
ck("norm_ppf(0.975)~1.96", abs(D.norm_ppf(0.975) - 1.959964) < 1e-4, round(D.norm_ppf(0.975), 6))
ck("norm_cdf(1.96)~0.975", abs(D.norm_cdf(1.96) - 0.975002) < 1e-4, round(D.norm_cdf(1.96), 6))

# ---- sharpe 手算 ----
r = [0.01, -0.01, 0.02, -0.02, 0.03]
n = len(r); mean = sum(r) / n
var = sum((x - mean) ** 2 for x in r) / (n - 1)
expect = (mean / math.sqrt(var)) * math.sqrt(252)
ck("sharpe hand calc", abs(D.sharpe(r) - expect) < 1e-9, round(D.sharpe(r), 9))

# ---- PBO: 强优势(K=1) 应低 ----
def gen_dominant(N, T, seed=1):
    rng = random.Random(seed)
    m = [[0.05 + 0.001 * rng.gauss(0, 1) for _ in range(T)]]
    for _ in range(N - 1):
        m.append([-0.05 + 0.001 * rng.gauss(0, 1) for _ in range(T)])
    return m

N, T = 8, 800
dom = gen_dominant(N, T)
p_dom = D.pbo_cscv(dom, S=8, top_k_fraction=1.0 / N)
ck("PBO dominant K=1 LOW(<0.1)", p_dom["pbo"] < 0.1, round(p_dom["pbo"], 4))
ck("PBO dominant mean_rank HIGH(>0.9)", p_dom["mean_oos_rank_percentile"] > 0.9,
   round(p_dom["mean_oos_rank_percentile"], 4))

# ---- PBO: 无选择效应(真随机,K=1) 应≈0.5 ----
rng = random.Random(42)
ident = [[rng.gauss(0, 0.01) for _ in range(T)] for _ in range(N)]
p_id = D.pbo_cscv(ident, S=8, top_k_fraction=1.0 / N)
ck("PBO identical-random K=1 ~0.5 (0.25..0.75)", 0.25 <= p_id["pbo"] <= 0.75,
   round(p_id["pbo"], 4))

# ---- PBO: C(S,S/2)=70 splits ----
ck("PBO n_splits=C(8,4)=70", p_id["n_splits"] == 70, p_id["n_splits"])

# ---- 对照陷阱: K=N/2 时 dominant 的 PBO 应≈0.5（不是缺陷）----
p_dom_half = D.pbo_cscv(dom, S=8, top_k_fraction=0.5)
ck("PBO dominant K=N/2 ~0.5 (methodology note)", 0.30 <= p_dom_half["pbo"] <= 0.70,
   round(p_dom_half["pbo"], 4))

# ---- DSR 方向性 ----
lo = D.deflated_sharpe_ratio(0.5, n_trials=100, T=500, sr_variance=1.0)
ck("DSR SR<SR0 -> <0.5", lo["dsr"] < 0.5, round(lo["dsr"], 4))
hi = D.deflated_sharpe_ratio(8.0, n_trials=4, T=2000, sr_variance=1.0)
ck("DSR SR>>SR0 -> ~1", hi["dsr"] > 0.99, round(hi["dsr"], 4))
sym = D.deflated_sharpe_ratio(2.0, 20, 1000, skew=0.0, kurt=3.0, sr_variance=1.0)
neg = D.deflated_sharpe_ratio(2.0, 20, 1000, skew=-1.5, kurt=5.0, sr_variance=1.0)
ck("DSR neg-skew+kurt < symmetric", neg["dsr"] < sym["dsr"],
   (round(neg["dsr"], 4), round(sym["dsr"], 4)))

print("=== INDEPENDENT MATH CHECKS (cscv_dsr) ===")
for name, ok, val in checks:
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}: {val}")
verdict = "PASS" if all(c[1] for c in checks) else "FAIL"
print("VERDICT:", verdict)
sys.exit(0 if verdict == "PASS" else 1)
