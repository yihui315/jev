# -*- coding: utf-8 -*-
"""
预注册研究设计 V2 策略池（双向趋势 + 空仓择时）
================================================
重要事实标注（不得改写）：
  - 本文件由 reports/PREREGISTRATION_V2.md 预注册定义，冻结锚点见
    reports/PREREGISTRATION_V2.freeze.json（commit be4c1e0）。
  - 设计在任何新 OOS 结果产生之前冻结；不得看 OOS 后改参数/网格/策略。
  - 严格复用冻结引擎 Context 指标（ema50/ema200/rsi14/atr14/fng_at/regime_at），
    不引入新指标，不改成本模型，不改门禁。
  - 本轮 allow_short=True（预注册已声明）；实盘开关仍关闭。
  - 策略类接口与冻结引擎一致：__init__(**params) 设 self.params/stop_pct；
    step(i,ctx)->LONG/SHORT/FLAT/HOLD。
  - 仅用于研究，不构成投资建议，不接任何交易 API。
"""
# 纯 stdlib；指标由冻结引擎 Context 预计算。


def _ema_at(ctx, which, i):
    seq = getattr(ctx, "ema50", None) if which == "fast" else getattr(ctx, "ema200", None)
    if not seq or i < 0 or i >= len(seq):
        return None
    return seq[i]


class EmaCrossBi:
    """S1 双向 EMA 交叉 + 空仓带：ratio>band 做多，<-band 做空，带内空仓。"""
    name = "S1_EMA_CROSS_BI"

    def __init__(self, band=0.005, stop_pct=0.05, **kwargs):
        self.band = float(band)
        self.stop_pct = float(stop_pct)
        self.params = {"band": self.band, "stop_pct": self.stop_pct}
        self.one_liner = "EMA50/200 比值偏离空仓带：上破做多、下破做空、带内空仓"
        self.entry_rule = f"ema50/ema200-1 > {self.band} -> LONG; < -{self.band} -> SHORT"
        self.exit_rule = f"回到空仓带内 或 浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损；OOS 净转负弃用"
        self.edge_rationale = "双向趋势延续；空仓带抑制震荡期无效交易与成本"
        self.counterparty = "震荡假突破盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < 202:  # 等 ema200 预热
            return "HOLD"
        ef, es = _ema_at(ctx, "fast", i), _ema_at(ctx, "slow", i)
        if ef is None or es is None or es == 0:
            return "HOLD"
        ratio = ef / es - 1.0
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or ratio <= self.band * 0.5:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or ratio >= -self.band * 0.5:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if ratio > self.band:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c
            return "LONG"
        if ratio < -self.band:
            self.position = "SHORT"; self.entry_i = i; self.entry_price = c
            return "SHORT"
        return "FLAT" if self.position == "FLAT" else "HOLD"


class RsiRegimeBi:
    """S2 双向 regime + RSI 极值：上涨+超卖出端做多，下跌+超买反弹做空。"""
    name = "S2_RSI_REGIME_BI"

    def __init__(self, rsi_buy=30, rsi_sell=70, stop_pct=0.05, **kwargs):
        self.rsi_buy = int(rsi_buy)
        self.rsi_sell = int(rsi_sell)
        self.stop_pct = float(stop_pct)
        self.params = {"rsi_buy": self.rsi_buy, "rsi_sell": self.rsi_sell,
                       "stop_pct": self.stop_pct}
        self.one_liner = "regime 上涨且 RSI 超卖出端做多；regime 下跌且 RSI 超买做空"
        self.entry_rule = f"regime=上涨 & rsi14<={self.rsi_buy} -> LONG; regime=下跌 & rsi14>={self.rsi_sell} -> SHORT"
        self.exit_rule = f"regime 切换/RSI 回归 或 浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损；OOS 净转负弃用"
        self.edge_rationale = "趋势 regime 内的 RSI 极值反转；下跌 regime 的做空腿捕获下行"
        self.counterparty = "无 regime 过滤的裸 RSI 反转盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < 202 or not getattr(ctx, "rsi14", None):
            return "HOLD"
        rsi = ctx.rsi14[i]
        if rsi is None:
            return "HOLD"
        regime = ctx.regime_at(i)
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or regime != "上涨":
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or regime != "下跌":
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if regime == "上涨" and rsi <= self.rsi_buy:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c
            return "LONG"
        if regime == "下跌" and rsi >= self.rsi_sell:
            self.position = "SHORT"; self.entry_i = i; self.entry_price = c
            return "SHORT"
        return "FLAT"


class FngContrarianBi:
    """S3 恐贪极值 + 趋势过滤，双向：恐慌中趋势未破做多，贪婪中趋势已破做空。"""
    name = "S3_FNG_CONTRARIAN_BI"

    def __init__(self, fng_low=20, fng_high=80, stop_pct=0.05, **kwargs):
        self.fng_low = int(fng_low)
        self.fng_high = int(fng_high)
        self.stop_pct = float(stop_pct)
        self.params = {"fng_low": self.fng_low, "fng_high": self.fng_high,
                       "stop_pct": self.stop_pct}
        self.one_liner = "FNG 恐慌且 EMA50>200 做多；FNG 贪婪且 EMA50<200 做空"
        self.entry_rule = f"fng<={self.fng_low} & ratio>0 -> LONG; fng>={self.fng_high} & ratio<0 -> SHORT"
        self.exit_rule = f"FNG 回归中性 或 ratio 翻向 或 浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损；OOS 净转负弃用"
        self.edge_rationale = "极端情绪下的均值回归，趋势过滤避免逆势接刀"
        self.counterparty = "无趋势过滤的纯恐贪逆向盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < 202:
            return "HOLD"
        ef, es = _ema_at(ctx, "fast", i), _ema_at(ctx, "slow", i)
        if ef is None or es is None or es == 0:
            return "HOLD"
        ratio = ef / es - 1.0
        f = ctx.fng_at(i)
        if f is None:
            return "HOLD"
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or ratio <= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if self.position == "SHORT":
            if c > self.entry_price * (1 + self.stop_pct) or ratio >= 0:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if f <= self.fng_low and ratio > 0:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c
            return "LONG"
        if f >= self.fng_high and ratio < 0:
            self.position = "SHORT"; self.entry_i = i; self.entry_price = c
            return "SHORT"
        return "FLAT"


# 预注册 V2：策略名 -> (类, 参数网格)。与 PREREGISTRATION_V2.md 第 3 节逐字一致。
PREREGISTERED_V2 = {
    "S1_EMA_CROSS_BI": {"cls": EmaCrossBi, "grid": {"band": [0.0, 0.005, 0.01], "stop_pct": [0.03, 0.06]}},
    "S2_RSI_REGIME_BI": {"cls": RsiRegimeBi, "grid": {"rsi_buy": [30, 35], "rsi_sell": [65, 70]}},
    "S3_FNG_CONTRARIAN_BI": {"cls": FngContrarianBi, "grid": {"fng_low": [20, 25], "fng_high": [75, 80]}},
}
