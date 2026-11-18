# -*- coding: utf-8 -*-
"""
预注册候选策略池 (research_factory, R2 Phase 2)
================================================
重要事实标注（不得改写）：
  - 这些策略是"人工预注册"的确定性信号函数，不是 AI 生成的（本机无 Provider 凭证/无本地模型）。
  - 每条策略先登记假设、参数范围、失效环境，再编码；参数范围在 gates 之前冻结。
  - 仅用于研究，不构成投资建议；不给买卖指令；不接任何交易 API。
  - 策略类接口与冻结引擎一致：__init__(**params) 设 self.params/stop_pct/规则声明；step(i,ctx)->LONG/SHORT/FLAT/HOLD。
  - 现货场景请用 engine.run(..., allow_short=False) 把 SHORT 信号约束为 HOLD。
"""
# 纯 stdlib；指标由冻结引擎 Context 预计算（ctx.ema50/ema200/rsi14/atr14）。


class TrendFollow:
    """M1 多周期趋势跟踪：价格上穿 EMA50 且 EMA50>EMA200 做多，跌破 EMA50 平仓。"""
    name = "M1_TREND_FOLLOW"

    def __init__(self, fast=50, slow=200, stop_pct=0.05, **kwargs):
        self.fast, self.slow = int(fast), int(slow)
        self.stop_pct = float(stop_pct)
        self.params = {"fast": self.fast, "slow": self.slow, "stop_pct": self.stop_pct}
        self.one_liner = "EMA 多周期趋势跟踪（快线上穿慢线做多，跌破快线平仓）"
        self.entry_rule = f"c 上穿 EMA{self.fast} 且 EMA{self.fast}>EMA{self.slow} -> 做多"
        self.exit_rule = f"c 跌破 EMA{self.fast} 或持仓浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损；OOS 净收益转负弃用"
        self.edge_rationale = "趋势延续与动量效应；慢线过滤震荡噪音"
        self.counterparty = "逆势抢反弹盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < self.slow + 2:
            return "HOLD"
        c = ctx.closes[i]
        ef, es = _ema_at(ctx, "fast", i), _ema_at(ctx, "slow", i)
        if ef is None or es is None:
            return "HOLD"
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or c < ef:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        # 上穿：本根收盘>EMA_fast，且上一根收盘<=上一根 EMA_fast
        ef_prev = _ema_at(ctx, "fast", i - 1)
        if ef_prev is None:
            return "HOLD"
        cross_up = c > ef and ctx.closes[i - 1] <= ef_prev
        if cross_up and ef > es:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c
            return "LONG"
        return "HOLD"


class VolBreakout:
    """M2 波动率收缩突破：价格突破前 N 根高点且 ATR 处于近期低分位 -> 做多。"""
    name = "M2_VOL_BREAKOUT"

    def __init__(self, lookback=20, atr_window=14, atr_pct=0.6, stop_pct=0.05, **kwargs):
        self.lookback, self.atr_window = int(lookback), int(atr_window)
        self.atr_pct, self.stop_pct = float(atr_pct), float(stop_pct)
        self.params = {"lookback": self.lookback, "atr_window": self.atr_window,
                       "atr_pct": self.atr_pct, "stop_pct": self.stop_pct}
        self.one_liner = "波动率收缩后的区间突破做多"
        self.entry_rule = f"c > 前{lookback}根最高 且 ATR 处于近{lookback}根低{int(atr_pct*100)}%分位 -> 做多"
        self.exit_rule = f"跌破突破位或浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损"
        self.edge_rationale = "波动率聚集：收缩后往往跟随扩张，突破方向延续"
        self.counterparty = "区间震荡的止损盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < self.lookback + self.atr_window + 2:
            return "HOLD"
        c = ctx.closes[i]
        atrs = ctx.atr14
        a = atrs[i] if atrs and len(atrs) > i else None
        if a is None or a <= 0:
            return "HOLD"
        recent_atr = [x for x in atrs[i - self.lookback:i] if x is not None]
        if not recent_atr:
            return "HOLD"
        q = sorted(recent_atr)[int(len(recent_atr) * self.atr_pct)]
        prior_high = max(ctx.highs[i - self.lookback:i])
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct):
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if c > prior_high and a <= q:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c
            return "LONG"
        return "HOLD"


class RegimeRSI:
    """M3 市场状态识别：上涨状态只做多 RSI 回调，下跌/震荡状态空仓。"""
    name = "M3_REGIME_RSI"

    def __init__(self, rsi_entry=35, lookback=120, stop_pct=0.05, **kwargs):
        self.rsi_entry, self.lookback = int(rsi_entry), int(lookback)
        self.stop_pct = float(stop_pct)
        self.params = {"rsi_entry": self.rsi_entry, "lookback": self.lookback,
                       "stop_pct": self.stop_pct}
        self.one_liner = "市场状态过滤的 RSI 回调做多"
        self.entry_rule = f"regime=上涨 且 RSI14<{rsi_entry} -> 做多"
        self.exit_rule = f"RSI14>=50 或 regime 转下跌 或 浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损"
        self.edge_rationale = "顺势中的回调比纯逆势均值回归胜率更高"
        self.counterparty = "趋势中获利回吐盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < max(self.lookback, 14) + 2:
            return "HOLD"
        rsi_v = ctx.rsi14[i]
        if rsi_v is None:
            return "HOLD"
        regime = ctx.regime_at(i, self.lookback)
        c = ctx.closes[i]
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or rsi_v >= 50 or regime == "下跌":
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if regime == "上涨" and rsi_v < self.rsi_entry:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c
            return "LONG"
        return "HOLD"


class RelativeStrengthRot:
    """M4 跨资产相对强弱轮动（单标的近似）：本币强于基准(买入持有斜率)时做多。"""
    name = "M4_REL_STRENGTH"

    def __init__(self, window=72, threshold=0.0, stop_pct=0.05, **kwargs):
        self.window, self.threshold = int(window), float(threshold)
        self.stop_pct = float(stop_pct)
        self.params = {"window": self.window, "threshold": self.threshold,
                       "stop_pct": self.stop_pct}
        self.one_liner = "相对强弱动量轮动（近窗收益为正做多）"
        self.entry_rule = f"近{window}根收益>{threshold:.2%} -> 做多"
        self.exit_rule = f"近窗收益转负或浮亏>{self.stop_pct:.0%} -> 平仓"
        self.surrender_rule = f"浮亏>{self.stop_pct:.0%} 止损"
        self.edge_rationale = "截面/时序动量：强势资产短期延续"
        self.counterparty = "弱势资产的接盘盘"
        self.position, self.entry_i, self.entry_price = "FLAT", 0, 0.0

    def step(self, i, ctx):
        if i < self.window + 2:
            return "HOLD"
        c = ctx.closes[i]
        mom = c / ctx.closes[i - self.window] - 1.0
        if self.position == "LONG":
            if c < self.entry_price * (1 - self.stop_pct) or mom < self.threshold:
                self.position = "FLAT"; return "FLAT"
            return "HOLD"
        if mom > self.threshold:
            self.position = "LONG"; self.entry_i = i; self.entry_price = c
            return "LONG"
        return "HOLD"


def _ema_at(ctx, which, i):
    seq = getattr(ctx, "ema50", None) if which == "fast" else getattr(ctx, "ema200", None)
    if not seq or i < 0 or i >= len(seq):
        return None
    return seq[i]


# 预注册：策略名 -> (类, 参数网格)。参数范围在跑 gates 之前冻结，不得看 OOS 后修改。
PREREGISTERED = {
    "M1_TREND_FOLLOW": {"cls": TrendFollow, "grid": {"fast": [30, 50, 80], "slow": [150, 200]}},
    "M2_VOL_BREAKOUT": {"cls": VolBreakout, "grid": {"lookback": [15, 20, 30], "atr_pct": [0.4, 0.6]}},
    "M3_REGIME_RSI": {"cls": RegimeRSI, "grid": {"rsi_entry": [30, 35, 40], "lookback": [80, 120]}},
    "M4_REL_STRENGTH": {"cls": RelativeStrengthRot, "grid": {"window": [48, 72, 120], "threshold": [0.0, 0.02]}},
}
