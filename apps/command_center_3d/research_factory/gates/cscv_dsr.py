# -*- coding: utf-8 -*-
"""
正式多重检验校正：CSCV-PBO + Deflated Sharpe Ratio (P0-1)
==========================================================
零新依赖（stdlib only），不修改冻结引擎、不修改 pipeline.py 的冻结门常量。

为什么单独成文件：
  - pipeline.py 的 pbo() 是 single-split 简化版（一个 72/28 切分），不是 Bailey &
    López de Prado 的 Combinatorially Symmetric Cross-Validation；
  - pipeline.py 顶部注释声明了 DSR，但代码里从未实现；
  这两点在独立验收中必须如实记为"原实现缺失/简化",再给出正式实现，不能假装原本就有。

算法出处（均为公开学术方法，无密钥、无联网）：
  - PBO / CSCV: Bailey & López de Prado, "The Probability of Backtest Overfitting"
    (2014/2016). 把 T 根收益切成 S 个等长块，遍历 C(S, S/2) 种 IS/OOS 对称划分；
    每次在 IS 选 top-K 策略，看其在 OOS 的相对排名分位；
    PBO = P(平均 OOS 排名分位 <= 0.5)。
  - DSR: Bailey & López de Prado, "The Deflated Sharpe Ratio" (2014)。
    把多重试验导致的"预期最大夏普 SR0"从观测夏普中扣除，再做偏度/峰度修正。
"""
import math
from itertools import combinations

# Euler-Mascheroni 常数（DSR 公式需要）
_GAMMA = 0.5772156649015329


# --------------------------------------------------------------------------- #
# 正态分布（stdlib 实现，deterministic）
# --------------------------------------------------------------------------- #
def norm_cdf(x: float) -> float:
    """标准正态 CDF，用 math.erf。"""
    return 0.5 * (1.0 + math.erf(float(x) / math.sqrt(2.0)))


def norm_ppf(p: float) -> float:
    """标准正态分位数。对 CDF 做二分反演，确定性、无依赖，精度 ~1e-12。"""
    p = float(p)
    if not (0.0 < p < 1.0):
        raise ValueError("norm_ppf: p must be in (0,1)")
    lo, hi = -40.0, 40.0
    for _ in range(200):
        mid = (lo + hi) / 2.0
        if norm_cdf(mid) < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


# --------------------------------------------------------------------------- #
# 夏普与矩
# --------------------------------------------------------------------------- #
def sharpe(returns, risk_free=0.0):
    """年化夏普（sqrt(252)）；样本标准差用 sample (ddof=1)。"""
    r = [float(x) - float(risk_free) for x in returns]
    n = len(r)
    if n < 2:
        return 0.0
    mean = sum(r) / n
    var = sum((x - mean) ** 2 for x in r) / (n - 1)
    if var <= 0:
        return 0.0
    return (mean / math.sqrt(var)) * math.sqrt(252.0)


def _skew_kurt(returns):
    """样本偏度与峰度（峰度为"超额峰度+3"的原始定义，DSR 公式用 gamma4）。"""
    r = [float(x) for x in returns]
    n = len(r)
    if n < 4:
        return 0.0, 3.0
    mean = sum(r) / n
    m2 = sum((x - mean) ** 2 for x in r) / n
    if m2 <= 0:
        return 0.0, 3.0
    m3 = sum((x - mean) ** 3 for x in r) / n
    m4 = sum((x - mean) ** 4 for x in r) / n
    return m3 / (m2 ** 1.5), m4 / (m2 ** 2)


# --------------------------------------------------------------------------- #
# CSCV-PBO（正式组合交叉对称验证）
# --------------------------------------------------------------------------- #
def pbo_cscv(returns_matrix, S=8, top_k_fraction=0.5):
    """
    returns_matrix: list[list[float]] —— 每个内层 list 是一条策略的逐 bar 收益序列，
                    所有策略长度必须一致（对齐同一时间轴）。
    S: 等长块数（Bailey 建议 8~16）。
    top_k_fraction: IS 选前多少比例的策略（默认 0.5）。

    返回 dict，含 pbo、n_splits、mean_oos_rank_percentile、method 等审计字段。
    """
    if not returns_matrix:
        return {"pbo": None, "reason": "EMPTY_MATRIX", "method": "CSCV"}
    N = len(returns_matrix)
    T = len(returns_matrix[0])
    if N < 2 or T < S * 2:
        return {"pbo": None, "reason": "INSUFFICIENT", "N": N, "T": T, "method": "CSCV"}
    if any(len(r) != T for r in returns_matrix):
        return {"pbo": None, "reason": "LENGTH_MISMATCH", "method": "CSCV"}

    block = T // S
    # 只使用 block*S 根，尾部余数丢弃，保证块等长（CSCV 要求）
    blocks = [[k * block, (k + 1) * block] for k in range(S)]
    half = S // 2
    K = max(1, int(N * top_k_fraction))
    oos_ranks = []

    for is_blocks in combinations(range(S), half):
        is_set = set(is_blocks)
        oos_set = set(range(S)) - is_set
        is_idx = [i for b in is_blocks for i in range(blocks[b][0], blocks[b][1])]
        oos_idx = [i for b in sorted(oos_set) for i in range(blocks[b][0], blocks[b][1])]

        is_sr = [sharpe([r[i] for i in is_idx]) for r in returns_matrix]
        oos_sr = [sharpe([r[i] for i in oos_idx]) for r in returns_matrix]

        # OOS 相对排名：0=最差，N-1=最好
        order = sorted(range(N), key=lambda j: oos_sr[j])
        rank_pos = {strategy: pos for pos, strategy in enumerate(order)}
        # IS 选 top-K
        top = sorted(range(N), key=lambda j: is_sr[j], reverse=True)[:K]
        avg_rank = sum(rank_pos[j] / (N - 1) for j in top) / len(top)
        oos_ranks.append(avg_rank)

    n_splits = len(oos_ranks)
    mean_rank = sum(oos_ranks) / n_splits
    # PBO = top 组合在 OOS 落入下半区（排名分位<=0.5）的频率
    pbo = sum(1 for r in oos_ranks if r <= 0.5) / n_splits
    return {
        "pbo": pbo,
        "method": "CSCV_Bailey_LopezDePrado",
        "n_strategies": N,
        "T": T,
        "S": S,
        "n_splits": n_splits,
        "top_k": K,
        "mean_oos_rank_percentile": mean_rank,
        "tail_discarded": T - block * S,
        "note": "正式组合交叉对称验证；IS/OOS 块对称、每组合都在两段各出现一次",
    }


# --------------------------------------------------------------------------- #
# Deflated Sharpe Ratio
# --------------------------------------------------------------------------- #
def deflated_sharpe_ratio(sr_observed, n_trials, T, skew=0.0, kurt=3.0,
                          sr_variance=None):
    """
    sr_observed: 被检验策略的（年化）夏普
    n_trials:    实际尝试过的策略/组合数量（多重检验次数，必须如实计入）
    T:           样本长度（bar 数）
    skew/kurt:   被检验策略收益的三阶矩/四阶矩（kurt 为原始定义，正态=3）
    sr_variance: N 次试验夏普的方差；None 时保守取 1.0（Bailey 建议在未知时如此）

    返回 dict，含 dsr（0~1）、sr0（预期最大夏普）、pass_dsr（dsr>=0.95）。
    """
    sr = float(sr_observed)
    n = int(n_trials)
    T = int(T)
    if n < 1 or T < 2:
        return {"dsr": None, "reason": "INSUFFICIENT", "n_trials": n, "T": T}
    var_sr = float(sr_variance) if sr_variance is not None else 1.0
    if var_sr < 0:
        return {"dsr": None, "reason": "NEGATIVE_SR_VARIANCE"}

    z1 = norm_ppf(1.0 - 1.0 / n)
    z2 = norm_ppf(1.0 - 1.0 / (n * math.e))
    sr0 = math.sqrt(var_sr) * ((1.0 - _GAMMA) * z1 + _GAMMA * z2)

    denom_sq = 1.0 - skew * sr + ((kurt - 1.0) / 4.0) * (sr ** 2)
    if denom_sq <= 0:
        return {"dsr": None, "reason": "NONPOSITIVE_DENOM", "sr0": sr0}
    dsr = norm_cdf((sr - sr0) * math.sqrt(T - 1) / math.sqrt(denom_sq))
    return {
        "dsr": dsr,
        "sr_observed": sr,
        "sr0_expected_max": sr0,
        "n_trials": n,
        "T": T,
        "skew": skew,
        "kurt": kurt,
        "sr_variance": var_sr,
        "pass_dsr": bool(dsr >= 0.95),
        "method": "Deflated_Sharpe_Bailey_LopezDePrado",
        "note": "pass_dsr 阈值 0.95 为本次验收预注册的判定线（非运行期可改）",
    }
