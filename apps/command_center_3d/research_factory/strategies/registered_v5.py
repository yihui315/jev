# -*- coding: utf-8 -*-
"""V5 DATA EDGE 策略池（H3 逐笔分层 / H1 资金费率 / H4 期现基差）。

由 reports/HYPOTHESIS_REGISTRY_V5.md 定义，冻结 commit a3c1c5f。
所有阈值窗口只用 i 之前（或含 i 但不被自身污染）的数据；不改冻结引擎。
接口：__init__(**params) 设 self.params/stop_pct；step(i,ctx)->LONG/SHORT/FLAT/HOLD。
"""
import math


def _win_stats(bars, i, w, key):
    """用 [i-w+1, i] 的值算均值/标准差；调用方传 i-1 可排除当前值。"""
    vals = []
    for j in range(max(0, i - w + 1), i + 1):
        x = bars[j].get(key)
        if x is not None and math.isfinite(float(x)):
            vals.append(float(x))
    if len(vals) < 2:
        return None, None
    m = sum(vals) / len(vals)
    sd = math.sqrt(sum((x - m) ** 2 for x in vals) / len(vals))
    return m, sd


class _Base:
    def __init__(self, stop_pct=0.05):
        self.stop_pct = float(stop_pct)
        self.position, self.entry_price, self.entry_i = "FLAT", 0.0, 0

    def _meta(self, one, entry, exit_, rational):
        self.one_liner = one
        self.entry_rule = entry
        self.exit_rule = exit_
        self.surrender_rule = "浮亏>%0.0f%% 止损；OOS 净转负弃用" % (self.stop_pct * 100)
        self.edge_rationale = rational
        self.counterparty = "对手方流动性"


# ---------------------------------------------------------------------------
# H3
# ---------------------------------------------------------------------------
class LargeTradeImbalanceReversal(_Base):
    """S7 大单主动失衡极端反转。lbi 只能从原始逐笔重建，V4 的 K 线字段无法计算。"""
    name = "S7_LARGE_TRADE_IMBALANCE_REVERSAL"

    def __init__(self, w=60, k=1.75, stop_pct=0.05, **kw):
        super().__init__(stop_pct)
        self.w, self.k = int(w), float(k)
        self.params = {"w": self.w, "k": self.k, "stop_pct": self.stop_pct}
        self._meta("大单主动卖压极端做多/买压极端做空",
                   "z_lbi<=-k -> LONG; z_lbi>=+k -> SHORT",
                   "z_lbi 回中轨或浮亏止损 -> 平仓",
                   "大单主动方向代表知情交易；极端一致后流动性耗尽反转")

    def step(self, i, ctx):
        bars = ctx.bars
        if i < self.w + 2:
            return "HOLD"
        m, sd = _win_stats(bars, i - 1, self.w, "lbi")
        cur = bars[i].get("lbi")
        if m is None or sd is None or not sd or cur is None:
            return "HOLD"
        z = (float(cur) - m) / sd
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or z >= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or z <= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if z <= -self.k:
            self.position, self.entry_i, self.entry_price = "LONG", i, c
            return "LONG"
        if z >= self.k:
            self.position, self.entry_i, self.entry_price = "SHORT", i, c
            return "SHORT"
        return "FLAT"


class AggressionPersistence(_Base):
    """S8 主动买入占比连续越阈顺势。"""
    name = "S8_AGGRESSION_PERSISTENCE"

    def __init__(self, n=4, t=0.05, stop_pct=0.05, **kw):
        super().__init__(stop_pct)
        self.n, self.t = int(n), float(t)
        self.params = {"n": self.n, "t": self.t, "stop_pct": self.stop_pct}
        self._meta("主动买卖失衡连续n根越阈顺势",
                   "连续n根 ofi>0.5+t -> LONG; 连续n根 ofi<0.5-t -> SHORT",
                   "ofi 回中轨或浮亏止损 -> 平仓",
                   "主动买盘持续性预示短期动量延续")

    def step(self, i, ctx):
        bars = ctx.bars
        if i < self.n + 2:
            return "HOLD"
        vals = [bars[j].get("ofi") for j in range(i - self.n + 1, i + 1)]
        if any(v is None for v in vals):
            return "HOLD"
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or float(vals[-1]) < 0.5:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or float(vals[-1]) > 0.5:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if all(float(v) > 0.5 + self.t for v in vals):
            self.position, self.entry_i, self.entry_price = "LONG", i, c
            return "LONG"
        if all(float(v) < 0.5 - self.t for v in vals):
            self.position, self.entry_i, self.entry_price = "SHORT", i, c
            return "SHORT"
        return "FLAT"


# ---------------------------------------------------------------------------
# H1
# ---------------------------------------------------------------------------
class FundingExtremeReversion(_Base):
    """S10 资金费率极端均值回归。"""
    name = "S10_FUNDING_EXTREME_REVERSION"

    def __init__(self, w=42, k=2.0, stop_pct=0.05, **kw):
        super().__init__(stop_pct)
        self.w, self.k = int(w), float(k)
        self.params = {"w": self.w, "k": self.k, "stop_pct": self.stop_pct}
        self._meta("资金费率极端回归（高费率做空/负费率做多）",
                   "z_funding>=+k -> SHORT; z_funding<=-k -> LONG",
                   "z 回中轨或浮亏止损 -> 平仓",
                   "资金费率是持仓供需价格，极端付费代表拥挤")

    def step(self, i, ctx):
        bars = ctx.bars
        if i < self.w + 2:
            return "HOLD"
        m, sd = _win_stats(bars, i - 1, self.w, "funding_rate")
        cur = bars[i].get("funding_rate")
        if m is None or sd is None or not sd or cur is None:
            return "HOLD"
        z = (float(cur) - m) / sd
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or z >= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or z <= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if z >= self.k:
            self.position, self.entry_i, self.entry_price = "SHORT", i, c
            return "SHORT"
        if z <= -self.k:
            self.position, self.entry_i, self.entry_price = "LONG", i, c
            return "LONG"
        return "FLAT"


# ---------------------------------------------------------------------------
# H4
# ---------------------------------------------------------------------------
class BasisReversion(_Base):
    """S11 期现基差偏离回归（单腿合约代理，不是套利）。"""
    name = "S11_BASIS_REVERSION"

    def __init__(self, w=84, k=2.0, stop_pct=0.05, **kw):
        super().__init__(stop_pct)
        self.w, self.k = int(w), float(k)
        self.params = {"w": self.w, "k": self.k, "stop_pct": self.stop_pct}
        self._meta("基差极端偏离回归（合约溢价做空/折价做多）",
                   "z_basis>=+k -> SHORT; z_basis<=-k -> LONG",
                   "z 回中轨或浮亏止损 -> 平仓",
                   "期现基差偏离反映合约市场情绪，均值回归先验")

    def step(self, i, ctx):
        bars = ctx.bars
        if i < self.w + 2:
            return "HOLD"
        m, sd = _win_stats(bars, i - 1, self.w, "basis")
        cur = bars[i].get("basis")
        if m is None or sd is None or not sd or cur is None:
            return "HOLD"
        z = (float(cur) - m) / sd
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or z >= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or z <= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if z >= self.k:
            self.position, self.entry_i, self.entry_price = "SHORT", i, c
            return "SHORT"
        if z <= -self.k:
            self.position, self.entry_i, self.entry_price = "LONG", i, c
            return "LONG"
        return "FLAT"


PREREGISTERED_V5 = {
    "H3": {
        "S7_LBI_REVERSAL": {"cls": LargeTradeImbalanceReversal,
                            "grid": {"w": [30, 90], "k": [1.5, 2.0]},
                            "q_values": [0.90, 0.95]},
        "S8_AGGRESSION_PERSISTENCE": {"cls": AggressionPersistence,
                                      "grid": {"n": [3, 6], "t": [0.03, 0.06]},
                                      "q_values": [0.90, 0.95]},
    },
    "H1": {
        "S10_FUNDING_REVERSION": {"cls": FundingExtremeReversion,
                                  "grid": {"w": [21, 63], "k": [1.5, 2.5]}},
    },
    "H4": {
        "S11_BASIS_REVERSION": {"cls": BasisReversion,
                                "grid": {"w": [42, 126], "k": [1.5, 2.5]}},
    },
}
