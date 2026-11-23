# -*- coding: utf-8 -*-
"""
预注册研究设计 V4 策略池（订单流不平衡，与价格技术指标正交）
=============================================================
由 reports/PREREGISTRATION_V4.md 定义，冻结 commit 663001a。
  - 信号仅来自 ctx.bars[i] 的 taker_buy_base_volume / v / quote_asset_volume / n_trades；
  - 只用 idx<=i 的数据（无前视）；冻结引擎不改（SHA 0a7288ec…）；
  - allow_short=True（预注册声明）；实盘开关关闭；仅研究用途。
  - 接口：__init__(**params) 设 self.params/stop_pct；step(i,ctx)->LONG/SHORT/FLAT/HOLD。
"""
import math


def _ofi(bars, i):
    b = bars[i]
    v = float(b.get("v") or 0)
    if v <= 0:
        return None
    return float(b.get("taker_buy_base_volume") or 0) / v


def _ofi_win(bars, i, w):
    """近 w 根（含 i）ofi 均值与标准差，只用 <=i。"""
    vals = []
    for j in range(max(0, i - w + 1), i + 1):
        x = _ofi(bars, j)
        if x is not None:
            vals.append(x)
    if len(vals) < 2:
        return None, None
    m = sum(vals) / len(vals)
    sd = math.sqrt(sum((x - m) ** 2 for x in vals) / len(vals))
    return m, sd


def _avg_sz(bars, i):
    b = bars[i]
    n = int(b.get("n_trades") or 0)
    if n <= 0:
        return None
    return float(b.get("v") or 0) / n


def _avg_sz_win(bars, i, w):
    vals = []
    for j in range(max(0, i - w + 1), i + 1):
        x = _avg_sz(bars, j)
        if x is not None:
            vals.append(x)
    if len(vals) < 2:
        return None, None
    m = sum(vals) / len(vals)
    sd = math.sqrt(sum((x - m) ** 2 for x in vals) / len(vals))
    return m, sd


class OfiReversal:
    """S4 订单流极端反转：主动卖压极端做多，主动买压极端做空。"""
    name = "S4_OFI_REVERSAL"

    def __init__(self, w=40, k=2.0, stop_pct=0.05, **kwargs):
        self.w, self.k = int(w), float(k)
        self.stop_pct = float(stop_pct)
        self.params = {"w": self.w, "k": self.k, "stop_pct": self.stop_pct}
        self.one_liner = "订单流不平衡极端反转（主动卖压极端做多/买压极端做空）"
        self.entry_rule = f"ofi<=mean-{self.k}sd -> LONG; ofi>=mean+{self.k}sd -> SHORT (w={self.w})"
        self.exit_rule = f"ofi 回中轨 或 浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损；OOS 净转负弃用"
        self.edge_rationale = "订单流不平衡极端后短期流动性回补/反转（微观结构先验）"
        self.counterparty = "追单的动量盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        bars = ctx.bars
        if i < self.w + 2:
            return "HOLD"
        m, sd = _ofi_win(bars, i - 1, self.w)  # 只用 i 之前算阈值，避免当前值污染阈值
        ofi = _ofi(bars, i)
        if m is None or sd is None or ofi is None:
            return "HOLD"
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or ofi >= m:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or ofi <= m:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        hi, lo = m + self.k * sd, m - self.k * sd
        if ofi <= lo:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c; return "LONG"
        if ofi >= hi:
            self.position = "SHORT"; self.entry_i = i; self.entry_price = c; return "SHORT"
        return "FLAT"


class OfiMomentum:
    """S5 订单流顺势：主动买/卖盘越过阈值时顺势入场。"""
    name = "S5_OFI_MOMENTUM"

    def __init__(self, t=0.05, stop_pct=0.05, **kwargs):
        self.t = float(t)
        self.stop_pct = float(stop_pct)
        self.params = {"t": self.t, "stop_pct": self.stop_pct}
        self.one_liner = "订单流主动方向转强顺势入场（买盘转强做多/卖盘转强做空）"
        self.entry_rule = f"ofi>0.5+{self.t} 且前根<= -> LONG; ofi<0.5-{self.t} 且前根>= -> SHORT"
        self.exit_rule = f"ofi 回落阈值内 或 浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损；OOS 净转负弃用"
        self.edge_rationale = "主动买盘持续性预示短期上行（订单流动量先验）"
        self.counterparty = "被动挂单方"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < 202:
            return "HOLD"
        ofi, prev = _ofi(ctx.bars, i), _ofi(ctx.bars, i - 1)
        if ofi is None or prev is None:
            return "HOLD"
        c = ctx.closes[i]
        up, dn = 0.5 + self.t, 0.5 - self.t
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or ofi < 0.5:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or ofi > 0.5:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if ofi > up and prev <= up:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c; return "LONG"
        if ofi < dn and prev >= dn:
            self.position = "SHORT"; self.entry_i = i; self.entry_price = c; return "SHORT"
        return "FLAT"


class TradeSizeDivergence:
    """S6 单笔规模背离：价跌大单进场做多（吸筹）/价涨大单进场做空（派发）。"""
    name = "S6_TRADE_SIZE_DIV"

    def __init__(self, w=40, k=2.0, stop_pct=0.05, **kwargs):
        self.w, self.k = int(w), float(k)
        self.stop_pct = float(stop_pct)
        self.params = {"w": self.w, "k": self.k, "stop_pct": self.stop_pct}
        self.one_liner = "平均单笔规模背离：价跌大单进场做多，价涨大单进场做空"
        self.entry_rule = f"价跌且 avg_sz>mean+{self.k}sd -> LONG; 价涨且同 -> SHORT (w={self.w})"
        self.exit_rule = f"背离消失 或 浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损；OOS 净转负弃用"
        self.edge_rationale = "大单在价格背离方向进场暗示机构吸筹/派发（微观结构先验）"
        self.counterparty = "跟随价格的散户单"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < self.w + 2:
            return "HOLD"
        m, sd = _avg_sz_win(ctx.bars, i - 1, self.w)
        sz = _avg_sz(ctx.bars, i)
        if m is None or sd is None or sz is None:
            return "HOLD"
        c, cw = ctx.closes[i], ctx.closes[i - self.w]
        big = sz > m + self.k * sd
        c_down, c_up = c < cw, c > cw
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or not (c_down and big):
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or not (c_up and big):
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if c_down and big:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c; return "LONG"
        if c_up and big:
            self.position = "SHORT"; self.entry_i = i; self.entry_price = c; return "SHORT"
        return "FLAT"


# 预注册 V4：与 PREREGISTRATION_V4.md 第 3 节逐字一致。
PREREGISTERED_V4 = {
    "S4_OFI_REVERSAL": {"cls": OfiReversal, "grid": {"w": [20, 60], "k": [1.5, 2.5]}},
    "S5_OFI_MOMENTUM": {"cls": OfiMomentum, "grid": {"t": [0.03, 0.06, 0.10]}},
    "S6_TRADE_SIZE_DIV": {"cls": TradeSizeDivergence, "grid": {"w": [20, 60], "k": [1.5, 2.5]}},
}
