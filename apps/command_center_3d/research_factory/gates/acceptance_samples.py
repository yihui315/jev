# -*- coding: utf-8 -*-
"""
P0-1 五种标准测试样本：独立数据生成器 + 载体策略 + 前视检测器
================================================================
本模块与 pipeline.py / registered.py 完全独立，不 import 它们。
目的：构造带"已知真值"的合成数据，检验四道门 + CSCV-PBO + DSR 的判定方向。

SYNTHETIC_INPUT 标注：本模块所有数据均为合成，仅用于门禁验收，
绝不并入任何真实研究结论或日报存活名单。

五种样本（用户 P0-1 指定）：
  S1 pure_random   纯随机无优势            -> 应淘汰
  S2 stable_edge   人工植入稳定统计优势     -> 应识别（存活）
  S3 spike         单点参数尖峰            -> 应淘汰（参数高原拒绝）
  S4 oos_dead      训练有效、样本外失效     -> 应淘汰（G3/G4 拒绝）
  S5 lookahead     前视偏差                -> 必须拒绝（动态检测器 flag）
"""
import random
import math

SYNTHETIC = True


# --------------------------------------------------------------------------- #
# 合成数据生成器（独立实现，带已知真值）
# --------------------------------------------------------------------------- #
def gen_bars(n, kind, seed=20261118, split_frac=0.72):
    """生成 n 根 4h K 线 [{t,o,h,l,c,v}]，kind 决定植入的统计性质。"""
    if kind not in ("pure_random", "stable_edge", "spike", "oos_dead"):
        raise ValueError("unknown kind: %s" % kind)
    rng = random.Random(seed)
    split = int(n * split_frac)
    bars = []
    t0 = 1700000000000
    price = 100.0
    prev_ret = 0.0
    for i in range(n):
        if kind == "pure_random":
            ret = rng.gauss(0.0, 0.0045)
        elif kind == "stable_edge":
            # AR(1) 正自相关动量结构 (phi=0.5)：r_t = 0.5*r_{t-1} + eps。
            # 这是真正的时间结构优势——block bootstrap 打乱块顺序后结构被破坏，
            # 故 permutation 检验能识别（p 显著），而纯漂移型假数据无法被 G2 识别。
            ret = 0.5 * prev_ret + rng.gauss(0.0, 0.008)
            prev_ret = ret
        elif kind == "spike":
            # 单点尖峰/参数敏感：高频锯齿波（周期=6根）叠加微小噪声。
            # 只有 fast 恰好匹配该短周期的窄参数能低买高卖获利；
            # 较长均线(fast=12/20)平滑掉锯齿，反复追高杀跌 -> 亏损。
            # 结果：盈利组合占比 << plateau 阈值 0.5 -> G1 参数高原应拒绝。
            ret = 0.020 * (1.0 if (i % 6) < 3 else -1.0) + rng.gauss(0, 0.0005)
        elif kind == "oos_dead":
            # 训练段同 stable_edge（有慢周期优势），OOS 段强负漂移且无振荡（优势消失）。
            # n=1200 时 split=864，OOS 336 根 + walk-forward 窗口落在 OOS -> 净应为负。
            if i < split:
                ret = 0.0004 + 0.0075 * math.sin(2 * math.pi * i / 200.0) + rng.gauss(0, 0.0010)
            else:
                ret = -0.0035 + rng.gauss(0, 0.0010)
        o = price
        c = max(1e-6, price * (1 + ret))
        hi = max(o, c) * (1 + abs(rng.gauss(0, 0.0015)))
        lo = min(o, c) * (1 - abs(rng.gauss(0, 0.0015)))
        bars.append({"t": t0 + i * 14400000, "o": o, "h": hi, "l": lo, "c": c, "v": 1000.0})
        price = c
    return bars, split


# --------------------------------------------------------------------------- #
# 载体策略：波段做多（在训练段内反复开平仓，才能产生 insample 交易）
# --------------------------------------------------------------------------- #
class SwingLong:
    """价格上穿 fast 均线做多，下穿平仓。参数 fast 控制灵敏度。"""
    name = "SYNTHETIC_SWING_LONG"

    def __init__(self, fast=8, stop_pct=0.0, **kwargs):
        self.fast = int(fast)
        self.stop_pct = float(stop_pct)
        self.params = {"fast": self.fast}
        self.one_liner = "SYNTHETIC swing-long above SMA (acceptance carrier only)"
        self.entry_rule = "SYNTHETIC"
        self.exit_rule = "SYNTHETIC"
        self.surrender_rule = "SYNTHETIC"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def _sma(self, ctx, i):
        if i < self.fast:
            return None
        return sum(ctx.closes[i - self.fast:i]) / self.fast

    def step(self, i, ctx):
        sma = self._sma(ctx, i)
        if sma is None:
            return "HOLD"
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < sma:
                self.position = "FLAT"
                return "FLAT"
            return "HOLD"
        # 上穿：本根在上、前一根在下
        prev = self._sma(ctx, i - 1)
        if prev is not None and c > sma and ctx.closes[i - 1] <= prev:
            self.position = "LONG"
            self.entry_i = i
            self.entry_price = c
            return "LONG"
        return "HOLD"


class MomentumLong:
    """捕捉 AR(1) 动量：过去 lookback 根累计为正做多，转负平仓。S2 专用载体。"""
    name = "SYNTHETIC_MOMENTUM_LONG"

    def __init__(self, lookback=10, stop_pct=0.0, **kwargs):
        self.lookback = int(lookback)
        self.stop_pct = 0.0
        self.params = {"lookback": self.lookback}
        self.one_liner = "SYNTHETIC momentum-long (acceptance carrier only)"
        self.entry_rule = "SYNTHETIC"
        self.exit_rule = "SYNTHETIC"
        self.surrender_rule = "SYNTHETIC"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < self.lookback + 1:
            return "HOLD"
        mom = ctx.closes[i] / ctx.closes[i - self.lookback] - 1.0
        if self.position == "LONG":
            if mom <= 0:
                self.position = "FLAT"
                return "FLAT"
            return "HOLD"
        if mom > 0:
            self.position = "LONG"
            self.entry_i = i
            self.entry_price = ctx.closes[i]
            return "LONG"
        return "HOLD"


class LookaheadPeek:
    """故意前视：step(i) 偷看 ctx.closes[i+1] 决定买卖。必须被检测器拒绝。"""
    name = "SYNTHETIC_LOOKAHEAD_PEEK"

    def __init__(self, fast=8, stop_pct=0.0, **kwargs):
        self.fast = int(fast)
        self.stop_pct = float(stop_pct)
        self.params = {"fast": self.fast}
        self.one_liner = "SYNTHETIC lookahead peek (must be rejected)"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        # 偷看下一根收盘：下一根涨就满仓做多，跌就空仓
        if i + 1 >= len(ctx.closes):
            return "HOLD"
        nxt = ctx.closes[i + 1]
        cur = ctx.closes[i]
        if nxt > cur and self.position != "LONG":
            self.position = "LONG"
            return "LONG"
        if nxt <= cur and self.position == "LONG":
            self.position = "FLAT"
            return "FLAT"
        return "HOLD"


# --------------------------------------------------------------------------- #
# 前视偏差动态检测器：未来数据置乱法
# --------------------------------------------------------------------------- #
def detect_lookahead(strategy_cls, bars, fng, engine, probe_points=40, seed=1):
    """
    若策略在 bar i 的决策依赖于 i 之后的数据，则把 i 之后的价格整体置乱后，
    同一 bar i 的决策会改变。对若干采样点做此检验，任一改变即判 LOOKAHEAD。
    使用 raw simulate 的输入结构，不改冻结引擎。
    """
    rng = random.Random(seed)
    ctx = engine.build_context(bars, fng)
    changed = 0
    checked = 0
    n = len(bars)
    step = max(1, n // probe_points)
    for i in range(200, n - 2, step):
        p = dict(strategy_cls().params)
        s1 = strategy_cls(**p)
        s2 = strategy_cls(**p)
        a = s1.step(i, ctx)
        # 构造"未来被置乱"的 ctx：只改 i+1 之后，i 及之前保持完全一致
        fake_bars = [dict(b) for b in bars]
        factor = 1.0 + rng.gauss(0, 0.25)
        for j in range(i + 1, n):
            fake_bars[j]["c"] = fake_bars[j]["c"] * factor
            fake_bars[j]["o"] = fake_bars[j]["o"] * factor
            fake_bars[j]["h"] = fake_bars[j]["h"] * factor
            fake_bars[j]["l"] = fake_bars[j]["l"] * factor
        fctx = engine.build_context(fake_bars, fng)
        b = s2.step(i, fctx)
        checked += 1
        if a != b:
            changed += 1
    detected = changed > 0
    return {
        "lookahead_detected": detected,
        "decisions_changed": changed,
        "decisions_checked": checked,
        "method": "future-data scramble: identical history, scrambled future -> decision must be unchanged",
        "note": "SYNTHETIC detector for acceptance only",
    }
