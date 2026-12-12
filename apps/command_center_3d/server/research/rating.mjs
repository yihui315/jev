// server/research/rating.mjs — G24 策略评级（诚实，不强制通过）
//
// 定位：综合回测 + OOS + 参数稳定性，给策略一个评级。评级是「研究结论」，不是「准入」。
// 准入由 G25 硬门禁决定（需要 Walk-forward + OOS + 费用/滑点/流动性/回撤全过）。
//
// 评级维度（每项 0-1）：
//   - oos_consistency：OOS 段与训练段收益一致性（越低越可能过拟合）
//   - return_quality：OOS 净收益是否为正
//   - risk_quality：最大回撤是否可控
//   - stability：参数稳定性（最优参数邻域的绩效是否平滑）

export function rateStrategy({ oosResult, stabilityResult, fullBacktest }) {
  const dims = {};

  // OOS 一致性：oosReturnRatio 越接近 1 越好（0.5 是过拟合线）
  const ratio = oosResult.oosReturnRatio;
  dims.oos_consistency = ratio == null ? 0 : Math.max(0, Math.min(1, ratio));

  // 收益质量：OOS 净收益为正 → 1，否则 0
  const oosReturn = oosResult.oos?.netReturn;
  dims.return_quality = oosReturn != null && oosReturn > 0 ? 1 : 0;

  // 风险质量：最大回撤 < 30% → 1，30%-50% → 0.5，>50% → 0
  const mdd = oosResult.oos?.maxDrawdown;
  dims.risk_quality = mdd == null ? 0 : (mdd < 0.3 ? 1 : mdd < 0.5 ? 0.5 : 0);

  // 稳定性：训练段结果中 Sharpe 为正的比例
  const trainResults = stabilityResult?.trainResults || [];
  const positiveCount = trainResults.filter((r) => (r.trainSharpe ?? 0) > 0).length;
  dims.stability = trainResults.length ? positiveCount / trainResults.length : 0;

  const score = (dims.oos_consistency + dims.return_quality + dims.risk_quality + dims.stability) / 4;
  const passed = oosResult.oosPassed === true && score >= 0.6;

  return {
    score: +score.toFixed(3),
    dims,
    passed,
    grade: passed ? "CANDIDATE" : "NOT_PASSED",
    note: passed
      ? "候选策略（进入 G25 硬门禁复核）"
      : "未通过研究评级（保持 HOLD，继续研究，不降低门槛）",
  };
}
