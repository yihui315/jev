// server/research/strategies/index.mjs — G24 首批 5 类策略（纯信号函数）
//
// 每类策略输出一个信号函数 signal(bar, i, ctx) => "BUY" | "SELL" | "HOLD"。
// 信号函数只用 [0..i] 的数据（无未来泄漏）。全部确定性，无随机、无 LLM。
// 这些是「研究候选」，不是「已验证策略」——是否通过由 G25 硬门禁决定，绝不默认放行。

// 1. 趋势跟踪：SMA 金叉买入 / 死叉卖出（复用 day14-research trend 思想，纯信号）
export function trendSmaSignal(fast = 5, slow = 20) {
  return (bar, i, ctx) => {
    const closes = ctx.closes;
    if (i < slow) return "HOLD";
    const sma = (end, len) => {
      let s = 0;
      for (let k = end - len + 1; k <= end; k++) s += closes[k];
      return s / len;
    };
    const fastNow = sma(i, fast), slowNow = sma(i, slow);
    const fastPrev = sma(i - 1, fast), slowPrev = sma(i - 1, slow);
    if (fastPrev <= slowPrev && fastNow > slowNow) return "BUY";   // 金叉
    if (fastPrev >= slowPrev && fastNow < slowNow) return "SELL";  // 死叉
    return "HOLD";
  };
}

// 2. 均值回归：价格偏离均线超过 z 阈值 → 反向（超卖买入 / 超买卖出）
export function meanReversionSignal(lookback = 20, zThreshold = 2.0) {
  return (bar, i, ctx) => {
    const closes = ctx.closes;
    if (i < lookback) return "HOLD";
    const window = closes.slice(i - lookback + 1, i + 1);
    const mean = window.reduce((a, b) => a + b, 0) / lookback;
    const sd = Math.sqrt(window.reduce((a, b) => a + (b - mean) ** 2, 0) / lookback);
    if (sd === 0) return "HOLD";
    const z = (bar.close - mean) / sd;
    if (z <= -zThreshold) return "BUY";   // 超卖 → 买入
    if (z >= zThreshold) return "SELL";   // 超买 → 卖出
    return "HOLD";
  };
}

// 3. 波动率突破：价格突破 N 日高/低（Donchian 通道）→ 突破买入 / 破位卖出
export function volatilityBreakoutSignal(channelLen = 20) {
  return (bar, i, ctx) => {
    const closes = ctx.closes;
    if (i < channelLen) return "HOLD";
    let high = -Infinity, low = Infinity;
    for (let k = i - channelLen; k < i; k++) { // 不含当前 bar，避免未来泄漏
      if (closes[k] > high) high = closes[k];
      if (closes[k] < low) low = closes[k];
    }
    if (bar.close > high) return "BUY";   // 突破上轨
    if (bar.close < low) return "SELL";   // 跌破下轨
    return "HOLD";
  };
}

// 4. 跨资产相对强弱：双标的动量差值（强弱切换）
//    这里用「标的 A 相对标的 B 的动量」——A 更强买入，A 转弱卖出。
export function relativeStrengthSignal(momentumLen = 20, ctxA, ctxB) {
  // 简化：用单一 timeline 的动量（跨资产需双 timeline，由调用方提供 ctx.closesA / closesB）
  return (bar, i, ctx) => {
    const closesA = ctx.closesA || ctx.closes;
    const closesB = ctx.closesB || ctx.closes;
    if (i < momentumLen) return "HOLD";
    const mom = (arr, idx) => arr[idx] / arr[idx - momentumLen] - 1;
    const rel = mom(closesA, i) - mom(closesB, i);
    if (rel > 0.01) return "BUY";   // A 强于 B
    if (rel < -0.01) return "SELL"; // A 弱于 B
    return "HOLD";
  };
}

// 5. 市场状态切换：趋势状态用趋势策略，震荡状态用均值回归（用 market-regime 分类）
export function regimeSwitchSignal(regimes, { trendFast = 5, trendSlow = 20, mrLookback = 20, mrZ = 2.0 } = {}) {
  const trend = trendSmaSignal(trendFast, trendSlow);
  const mr = meanReversionSignal(mrLookback, mrZ);
  return (bar, i, ctx) => {
    const r = regimes[i]?.regime;
    if (r === "TRENDING_UP" || r === "TRENDING_DOWN") return trend(bar, i, ctx);
    if (r === "RANGING") return mr(bar, i, ctx);
    return "HOLD";
  };
}

export const STRATEGIES = Object.freeze([
  { id: "trend-sma", name: "趋势跟踪（SMA 金叉死叉）", signal: trendSmaSignal, params: { fast: 5, slow: 20 } },
  { id: "mean-reversion", name: "均值回归（z-score）", signal: meanReversionSignal, params: { lookback: 20, zThreshold: 2.0 } },
  { id: "volatility-breakout", name: "波动率突破（Donchian）", signal: volatilityBreakoutSignal, params: { channelLen: 20 } },
  { id: "relative-strength", name: "跨资产相对强弱", signal: relativeStrengthSignal, params: { momentumLen: 20 } },
  { id: "regime-switch", name: "市场状态切换", signal: regimeSwitchSignal, params: { needsRegime: true } },
]);
