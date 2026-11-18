# -*- coding: utf-8 -*-
"""
R2 四道统计门 + 多重测试偏差审查 (research_factory)
====================================================
所有数字由 Python 引擎确定性计算；AI/研究员无权修改阈值或改判。
门规则预注册于此文件顶部常量，运行时不可改（POOL 冻结）。

GATE 1 In-Sample: 训练段参数网格 + 参数高原(邻近组合也正) + 异常直线收益检测
GATE 2 Permutation: 对训练段收益做 IID / Block bootstrap 置换，每条假序列重跑完整参数优化，
                    经验 p 值 = P(假数据最优训练净 >= 真实最优训练净)
GATE 3 Walk-Forward: 冻结引擎 walk_forward_oos（4年训练/30天测试滚动，此处按数据量自适应）
GATE 4 Forward Permutation: 对 OOS 段做块置换，重跑整条选择流程，1年OOS p<5% / 2年+ p<1%
补充: PBO(过拟合概率) + DSR(Deflated Sharpe Ratio, 对多次尝试修正)

注意: 置换次数可由调用方指定；报告必须如实记录实际次数，缩减次数只算 pilot，不算完整门通过。
"""
import math
import random

# ---- 预注册门禁常量（冻结，运行期不可改）----
MIN_SAMPLE_COUNT = 100
MIN_OOS_TRADES = 30
MAX_DRAWDOWN = 0.20
PBO_MAX = 0.50           # 过拟合概率上限
GATE2_P_MAX = 0.05
GATE4_P_MAX_1Y = 0.05
GATE4_P_MAX_2Y = 0.01
PLATEAU_MIN_RATIO = 0.5  # 最优参数邻域中盈利组合占比下限
# P0-1 新增：DSR 判定线（原实现只声明未实现）。这是"新增约束"，不是放宽门槛。
DSR_MIN = 0.95

GATE_RULES = {
    "MIN_SAMPLE_COUNT": MIN_SAMPLE_COUNT,
    "MIN_OOS_TRADES": MIN_OOS_TRADES,
    "MAX_DRAWDOWN": MAX_DRAWDOWN,
    "PBO_MAX": PBO_MAX,
    "GATE2_P_MAX": GATE2_P_MAX,
    "GATE4_P_MAX_1Y": GATE4_P_MAX_1Y,
    "GATE4_P_MAX_2Y": GATE4_P_MAX_2Y,
    "PLATEAU_MIN_RATIO": PLATEAU_MIN_RATIO,
    "DSR_MIN": DSR_MIN,
    "mutable_at_runtime": False,
    "fix_history": {
        "G4": "ASYMMETRY_FIXED: real/perm 同走 _train_select_oos_net",
        "PBO": "SIMPLIFIED_TO_CSCV: 接入正式组合交叉对称验证",
        "DSR": "IMPLEMENTED: 原只注释声明，现由 finalize_metrics 正式计算",
    },
}


def _grid_best(engine, strat_cls, grid, ctx, split_idx, allow_short=True):
    """跑完整参数网格，返回(最优训练净, 组合数, 盈利组合数, 全结果)。"""
    import itertools
    keys = list(grid.keys())
    results = []
    for combo in itertools.product(*grid.values()):
        params = dict(zip(keys, combo))
        r = engine.run(strat_cls, params, ctx, split_idx, allow_short=allow_short)
        ins = r.get("insample", {})
        results.append({"params": params,
                        "net": ins.get("net") if ins.get("net") is not None else 0.0,
                        "n": ins.get("n", 0),
                        "result": r})
    if not results:
        return None, 0, 0, []
    best = max(results, key=lambda x: x["net"])
    profitable = sum(1 for x in results if x["net"] > 0)
    return best["net"], len(results), profitable, results


def gate1_in_sample(engine, strat_cls, grid, ctx, split_idx, allow_short=True):
    best_net, n_combo, n_prof, results = _grid_best(engine, strat_cls, grid, ctx, split_idx, allow_short)
    plateau_ratio = n_prof / n_combo if n_combo else 0.0
    # 异常直线检测：权益曲线交易数过少却高收益 -> 标记（此处用样本内交易数代理）
    best = max(results, key=lambda x: x["net"]) if results else None
    few_trades_high_net = bool(best and best["net"] > 0 and best["n"] < 5)
    passed = bool(best_net is not None and best_net > 0
                  and plateau_ratio >= PLATEAU_MIN_RATIO and not few_trades_high_net)
    return {
        "gate": "GATE1_IN_SAMPLE", "pass": passed,
        "best_train_net": best_net, "n_combos": n_combo,
        "n_profitable": n_prof, "plateau_ratio": plateau_ratio,
        "few_trades_high_net_flag": few_trades_high_net,
        "note": "训练段最优净>0 且 邻近盈利占比>=阈值 且 无异常直线",
    }


def gate2_permutation(engine, strat_cls, grid, bars, fng, split_idx, n_perm=200,
                      block=24, seed=20261118, allow_short=True):
    """IID + Block bootstrap 置换；每条假序列重跑完整参数优化。返回经验 p 值。"""
    real_ctx = engine.build_context(bars, fng)
    real_best, _, _, _ = _grid_best(engine, strat_cls, grid, real_ctx, split_idx, allow_short)
    if real_best is None:
        return {"gate": "GATE2_PERMUTATION", "pass": False, "reason": "NO_TRAIN_RESULT"}
    rng = random.Random(seed)
    train = bars[:split_idx]
    closes = [b["c"] for b in train]
    rets = [closes[i] / closes[i - 1] - 1.0 for i in range(1, len(closes))]
    ge = 0
    perm_bests = []
    for k in range(int(n_perm)):
        # block bootstrap: 按块重采样收益，保留局部波动聚集
        fake_rets = []
        while len(fake_rets) < len(rets):
            start = rng.randrange(0, len(rets))
            chunk = rets[start:start + block]
            fake_rets.extend(chunk)
        fake_rets = fake_rets[:len(rets)]
        fake_close = [train[0]["c"]]
        for r in fake_rets:
            fake_close.append(fake_close[-1] * (1 + r))
        fake_bars = []
        for j, b in enumerate(train):
            nb = dict(b)
            nb["c"] = fake_close[j]
            # o/h/l 按同一比例缩放，保持 OHLC 自洽
            ratio = fake_close[j] / b["c"]
            nb["o"] = b["o"] * ratio; nb["h"] = b["h"] * ratio; nb["l"] = b["l"] * ratio
            fake_bars.append(nb)
        fctx = engine.build_context(fake_bars, fng)
        fb, _, _, _ = _grid_best(engine, strat_cls, grid, fctx, split_idx, allow_short)
        if fb is not None:
            perm_bests.append(fb)
            if fb >= real_best:
                ge += 1
    p = (ge + 1) / (len(perm_bests) + 1)  # 加一校正，避免 p=0
    return {
        "gate": "GATE2_PERMUTATION", "pass": p < GATE2_P_MAX,
        "n_perm": int(n_perm), "block": block, "method": "block bootstrap + full re-optimization",
        "real_best_train_net": real_best, "p_value": p,
        "n_perm_ge_real": ge, "full_run": int(n_perm) >= 1000,
        "note": ("PILOT_REDUCED: n_perm<1000, not a full gate pass" if int(n_perm) < 1000
                 else "full permutation"),
    }


def gate3_walk_forward(engine, strat_cls, grid, bars, fng, folds=3, oos_days=30,
                       min_train_trades=10, allow_short=True):
    """用冻结引擎的 walk_forward_oos（默认 only-long 由 allow_short 控制需包装）。"""
    ctx = engine.build_context(bars, fng)
    # 冻结引擎 walk_forward 自带严格训练截断；allow_short=False 时用 long-only 包装类
    run_cls = strat_cls
    if not allow_short:
        base = strat_cls
        class _LongOnly(base):
            def step(self, i, c):
                a = super().step(i, c)
                return "HOLD" if a == "SHORT" else a
        run_cls = _LongOnly
    folds_result = engine.frozen().walk_forward_oos(
        run_cls, ctx, grid, folds=folds, oos_days=oos_days, min_train_trades=min_train_trades)
    validated = [f for f in folds_result if f.get("status") == "VALIDATED"]
    nets = [f["net"] for f in validated if f.get("net") is not None]
    stable = bool(validated) and all(n > 0 for n in nets)
    return {
        "gate": "GATE3_WALK_FORWARD", "pass": stable and len(validated) >= 2,
        "folds": folds_result, "n_validated": len(validated),
        "validated_nets": nets, "stable_positive": stable,
        "note": "各折 OOS 净收益均为正且至少2折 VALIDATED",
    }


def _train_select_oos_net(engine, strat_cls, grid, ctx, split_idx, allow_short=True):
    """对称选择流程：只在训练段选最优参数，再返回该参数的 OOS 净收益。

    这是 G4 修复的核心原语：真实数据与每条置换假数据都必须调用它，
    保证"选择发生在训练段、验证发生在 OOS"在两边完全一致。
    返回 (oos_net, best_params, best_train_net)。
    """
    import itertools
    keys = list(grid.keys())
    allr = []
    for combo in itertools.product(*grid.values()):
        p = dict(zip(keys, combo))
        r = engine.run(strat_cls, p, ctx, split_idx, allow_short=allow_short)
        ins = r.get("insample", {})
        allr.append((ins.get("net") if ins.get("net") is not None else -1e18, p, r))
    if not allr:
        return 0.0, None, None
    # 选择只依据训练段净收益；OOS 不参与选参
    best_train, best_params, best_r = max(allr, key=lambda x: x[0])
    oos_net = (best_r.get("oos", {}).get("net") or 0.0)
    return oos_net, best_params, best_train


def gate4_forward_permutation(engine, strat_cls, grid, bars, fng, n_perm=200,
                              block=24, seed=20261118, allow_short=True):
    """对 OOS 段做块置换，重跑整条 train->select->OOS 流程，算前推 p 值。

    【P0-1 缺陷修复 G4-ASYM】原实现不对称：真实取"训练最优参数的 OOS"，
    假数据取"整个网格 OOS 最大值"，抬高假基准 -> p 偏大 -> 假阴性。
    修复：真实与每条假数据都走 _train_select_oos_net（同一选择流程）。
    不改冻结引擎、不降门槛（p_max 阈值不变）。
    """
    split = int(len(bars) * 0.72)
    train_bars, oos_bars = bars[:split], bars[split:]
    real_ctx = engine.build_context(bars, fng)
    real_oos_net, best_params, best_train_net = _train_select_oos_net(
        engine, strat_cls, grid, real_ctx, split, allow_short)
    if best_params is None:
        return {"gate": "GATE4_FORWARD_PERM", "pass": False, "reason": "NO_RESULT"}

    rng = random.Random(seed + 1)
    cl = [b["c"] for b in oos_bars]
    oos_rets = [cl[i] / cl[i - 1] - 1.0 for i in range(1, len(cl))] if len(cl) > 1 else []
    ge = 0
    cnt = 0
    fake_nets = []
    for _ in range(int(n_perm)):
        fr = []
        while len(fr) < len(oos_rets):
            s = rng.randrange(0, len(oos_rets))
            fr.extend(oos_rets[s:s + block])
        fr = fr[:len(oos_rets)]
        fc = [oos_bars[0]["c"]]
        for rr in fr:
            fc.append(fc[-1] * (1 + rr))
        fb = []
        for j, b in enumerate(oos_bars):
            nb = dict(b)
            ratio = fc[j] / b["c"]
            nb.update(o=(b["o"] * ratio), h=(b["h"] * ratio), l=(b["l"] * ratio), c=fc[j])
            fb.append(nb)
        full = train_bars + fb
        fctx = engine.build_context(full, fng)
        # 假数据走与真实完全相同的选择流程（对称）
        fn, _, _ = _train_select_oos_net(engine, strat_cls, grid, fctx, split, allow_short)
        fake_nets.append(fn)
        cnt += 1
        if fn >= real_oos_net:
            ge += 1
    p = (ge + 1) / (cnt + 1)
    span_days = (bars[-1]["t"] - bars[0]["t"]) / 86400000
    pmax = GATE4_P_MAX_2Y if span_days >= 730 else GATE4_P_MAX_1Y
    return {
        "gate": "GATE4_FORWARD_PERM", "pass": p < pmax,
        "n_perm": int(n_perm), "block": block, "p_value": p, "p_max": pmax,
        "real_oos_net": real_oos_net, "best_params": best_params,
        "best_train_net": best_train_net,
        "selection_symmetry": "real_and_perm_both_use_train_select_oos_net (FIXED)",
        "fake_oos_net_mean": (sum(fake_nets) / len(fake_nets)) if fake_nets else None,
        "span_days": span_days, "full_run": int(n_perm) >= 1000,
        "note": "PILOT_REDUCED" if int(n_perm) < 1000 else "full",
    }


def pbo(engine, strat_cls, grid, bars, fng, split=0.72, n_boot=50, seed=20261118,
        allow_short=True, S=8, use_cscv=True):
    """PBO: 过拟合概率。

    【P0-1 缺陷修复 PBO-SIMPLIFIED】原实现是单一 72/28 split 的简化 PBO。
    修复：默认接入正式组合交叉对称验证 CSCV（Bailey & López de Prado），
    来自 gates/cscv_dsr.py（已通过独立 known-answer 数学验证）。
    保留 use_cscv=False 可回退旧算法用于对照；不改门槛 PBO_MAX。
    """
    import itertools
    idx = int(len(bars) * split)
    ctx = engine.build_context(bars, fng)
    keys = list(grid.keys())
    combos = list(itertools.product(*grid.values()))

    if not use_cscv:
        recs = []
        for combo in combos:
            p = dict(zip(keys, combo))
            r = engine.run(strat_cls, p, ctx, idx, allow_short=allow_short)
            ins = r.get("insample", {}) or {}
            oos = r.get("oos", {}) or {}
            recs.append({"p": p, "ins": ins.get("net") or 0.0,
                         "oos": oos.get("net") if oos.get("net") is not None else -1e9})
        if len(recs) < 2:
            return {"pbo": None, "note": "INSUFFICIENT_COMBOS"}
        best_train = max(recs, key=lambda r: r["ins"])
        oos_sorted = sorted(r["oos"] for r in recs)
        rank = sum(1 for v in oos_sorted if v < best_train["oos"]) / (len(oos_sorted) - 1)
        return {"pbo": 1.0 - rank, "best_train_params": best_train["p"],
                "oos_rank_percentile": rank, "n_combos": len(recs),
                "method": "single_split_legacy", "note": "对照用旧算法，非完整门"}

    # 正式 CSCV：为每个参数组合构造逐 bar 收益序列（按持仓区间分摊交易收益）
    from cscv_dsr import pbo_cscv
    matrix = []
    for combo in combos:
        p = dict(zip(keys, combo))
        r = engine.run(strat_cls, p, ctx, idx, allow_short=allow_short)
        per_bar = [0.0] * len(bars)
        for t in r.get("trades", []):
            ei = int(t.get("entry_i", 0)); xi = int(t.get("exit_i", 0))
            ret = float(t.get("ret", 0.0))
            span = max(1, xi - ei)
            for j in range(ei, min(xi, len(bars))):
                per_bar[j] += ret / span
        matrix.append(per_bar)
    result = pbo_cscv(matrix, S=S)
    result["n_combos"] = len(combos)
    result["grid_keys"] = keys
    result["note_in_run"] = ("PBO 已修复为正式 CSCV；阈值 PBO_MAX 未改。"
                             "逐bar收益由交易级收益按持仓区间分摊，为 CSCV 近似输入。")
    return result


def _return_moments(xs):
    """样本三阶/四阶中心矩 -> (skew, kurt)，定义与 cscv_dsr 文档一致。

    skew = m3 / m2**1.5, kurt = m4 / m2**2（原始定义，正态=3）。
    m2/m3/m4 为以样本均值为中心的 k 阶中心矩，除以 n（非 n-1）。
    样本数 <3 或 m2<=0 时返回 (0.0, 3.0) 正态中性矩。
    仅用于给 DSR 提供更真实的高阶矩输入；不改任何门槛。
    """
    r = [float(x) for x in xs]
    n = len(r)
    if n < 3:
        return 0.0, 3.0
    mean = sum(r) / n
    m2 = sum((x - mean) ** 2 for x in r) / n
    if m2 <= 0:
        return 0.0, 3.0
    m3 = sum((x - mean) ** 3 for x in r) / n
    m4 = sum((x - mean) ** 4 for x in r) / n
    return m3 / (m2 ** 1.5), m4 / (m2 ** 2)


def finalize_metrics(engine, strat_cls, grid, bars, fng, split=0.72,
                     allow_short=True, S=8):
    """【P0-1 缺陷修复 DSR-MISSING】把 Deflated Sharpe Ratio 正式纳入判定。

    原 pipeline 顶部注释声明 DSR 但从未实现；这里给出唯一入口：
      - 计算每个参数组合的逐bar收益 -> Sharpe；
      - 取观测最大 Sharpe 与 N 次试验下的预期最大 SR0；
      - 调用 cscv_dsr.deflated_sharpe_ratio 得 dsr；
      - pass_dsr = dsr >= DSR_MIN（0.95，新增约束，不放宽其它门）。

    不改冻结引擎、不改 GATE_RULES 既有阈值。返回 dict 含 dsr 与 pass_dsr。
    """
    import itertools
    from cscv_dsr import pbo_cscv, deflated_sharpe_ratio, sharpe

    idx = int(len(bars) * split)
    ctx = engine.build_context(bars, fng)
    keys = list(grid.keys())
    combos = list(itertools.product(*grid.values()))
    matrix = []
    for combo in combos:
        p = dict(zip(keys, combo))
        r = engine.run(strat_cls, p, ctx, idx, allow_short=allow_short)
        per_bar = [0.0] * len(bars)
        for t in r.get("trades", []):
            ei = int(t.get("entry_i", 0)); xi = int(t.get("exit_i", 0))
            ret = float(t.get("ret", 0.0))
            span = max(1, xi - ei)
            for j in range(ei, min(xi, len(bars))):
                per_bar[j] += ret / span
        matrix.append(per_bar)

    srs = [sharpe(m) for m in matrix]
    if not srs:
        return {"dsr": None, "pass_dsr": False, "reason": "NO_COMBOS"}
    best_sr = max(srs)
    mean_sr = sum(srs) / len(srs)
    sr_var = sum((s - mean_sr) ** 2 for s in srs) / len(srs)
    if sr_var <= 0:
        sr_var = 1.0  # Bailey 建议未知时保守取 1
    # [缺陷修复] 用产生 best_sr 的那个组合的逐 bar 收益估计三/四阶矩，
    # 显式传给 DSR，替代默认的正态矩(skew=0,kurt=3)；对负偏/厚尾更严，不放宽门槛。
    best_idx = srs.index(best_sr)
    skew_used, kurt_used = _return_moments(matrix[best_idx])
    dsr = deflated_sharpe_ratio(best_sr, n_trials=len(combos), T=len(bars),
                                sr_variance=sr_var, skew=skew_used, kurt=kurt_used)
    dsr["pass_dsr"] = bool((dsr.get("dsr") or 0.0) >= DSR_MIN)
    dsr["dsr_min"] = DSR_MIN
    dsr["n_trials"] = len(combos)
    dsr["skew_used"] = skew_used
    dsr["kurt_used"] = kurt_used
    dsr["moment_source"] = "best_sharpe_strategy_per_bar"
    dsr["method_note"] = ("DSR 已实现；逐bar收益为交易级按持仓区间分摊的近似输入。"
                          "偏度/峰度由与 Sharpe 相同的分摊后逐 bar 收益估计，"
                          "非精确策略日收益，方向保守（厚尾→更严）。"
                          "SYNTHETIC 自检已验证方向，真实数据结论仍受统计功效限制。")
    return dsr
