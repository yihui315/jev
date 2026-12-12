// server/research/market-regime.mjs — G24 市场状态识别
//
// 定位：把历史时间线分类为市场状态（趋势/震荡/波动率），供「市场状态切换策略」与
// 「数据分段回测」使用。纯确定性计算，不引入未来信息（每根 bar 只用该 bar 及之前的数据）。
//
// 识别方法：
//   - 趋势：价格相对 SMA 的偏离（ADX 简化版）——|close - sma| / sma 超过阈值判定趋势
//   - 波动率：收益率的滚动标准差（历史波动率）
//   - 状态分类：TRENDING_UP / TRENDING_DOWN / RANGING（震荡）
//
// 输出：每根 bar 标注 regime（只依赖该 bar 之前的数据，无未来泄漏）。

export function sma(values, end, len) {
  if (end < 0 || end + 1 < len) return null;
  let s = 0;
  for (let i = end - len + 1; i <= end; i++) s += values[i];
  return s / len;
}

export function rollingStd(values, end, len) {
  if (end < 0 || end + 1 < len) return null;
  const window = values.slice(end - len + 1, end + 1);
  const mean = window.reduce((a, b) => a + b, 0) / len;
  const variance = window.reduce((a, b) => a + (b - mean) ** 2, 0) / len;
  return Math.sqrt(variance);
}

/**
 * 对时间线标注市场状态。每个 bar 的 regime 只用该 bar 及之前的数据（无未来泄漏）。
 * 返回 { regimes: [{ i, regime, trend_strength, volatility }] }
 */
export function classifyRegime(timeline, { trendLen = 50, volLen = 20, trendThreshold = 0.02 } = {}) {
  const closes = timeline.series.map((b) => b.close);
  const regimes = [];
  for (let i = 0; i < closes.length; i++) {
    const s = sma(closes, i, trendLen);
    const v = rollingStd(closes.map((c, j) => j === 0 ? 0 : (closes[j] - closes[j - 1]) / closes[j - 1]), i, volLen);
    if (s === null) {
      regimes.push({ i, regime: "UNDEFINED", trend_strength: null, volatility: v });
      continue;
    }
    const deviation = (closes[i] - s) / s; // 相对 SMA 偏离
    const trendStrength = Math.abs(deviation);
    let regime;
    if (trendStrength < trendThreshold) regime = "RANGING";
    else regime = deviation > 0 ? "TRENDING_UP" : "TRENDING_DOWN";
    regimes.push({ i, regime, trend_strength: trendStrength, volatility: v });
  }
  return { regimes, params: { trendLen, volLen, trendThreshold } };
}

/**
 * 汇总整段时间线的状态分布（用于策略评级参考，非下单依据）。
 */
export function regimeSummary(regimes) {
  const counts = {};
  for (const r of regimes) {
    if (r.regime === "UNDEFINED") continue;
    counts[r.regime] = (counts[r.regime] || 0) + 1;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  return { counts, distribution: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v / total])) };
}
