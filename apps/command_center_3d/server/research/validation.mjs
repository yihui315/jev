// server/research/validation.mjs — G24/G25 样本外验证 + 参数稳定性分析
//
// 定位：把时间线切分为训练段 / 样本外段，做 OOS 验证 + 参数稳定性分析。
// 硬约束（G25 前导）：
//   - 严格时间切分：trainEnd < testStart（绝不打乱、绝不用未来数据训练）
//   - 参数稳定性：在训练段内扫参，最优参数在 OOS 段的表现与训练段的一致性
//   - 不重复利用测试集：OOS 段只用一次，扫参只在训练段内

import { backtest } from "./backtest.mjs";

/**
 * 时间切分：前 trainFraction 为训练段，后为 OOS 段。严格 trainEnd < testStart。
 */
export function splitTrainTest(timeline, trainFraction = 0.7) {
  const n = timeline.series.length;
  const splitIdx = Math.floor(n * trainFraction);
  const train = { ...timeline, series: timeline.series.slice(0, splitIdx), bars: splitIdx };
  const test = { ...timeline, series: timeline.series.slice(splitIdx), bars: n - splitIdx };
  return { train, test, splitIdx };
}

/**
 * 参数稳定性分析：在训练段内扫参，返回每个参数组合的训练段绩效 + 最优参数。
 * 只扫训练段，绝不扫测试段（防重复利用测试集）。
 */
export function parameterStability(timeline, signalFactory, paramGrid, { cost } = {}) {
  const { train } = splitTrainTest(timeline, 0.7);
  const results = [];
  for (const params of paramGrid) {
    const signal = signalFactory(params);
    const bt = backtest(train, signal, { cost });
    results.push({
      params,
      trainNetReturn: bt.metrics.net_return,
      trainSharpe: bt.metrics.sharpe,
      trainMaxDrawdown: bt.metrics.max_drawdown,
      trainTrades: bt.tradeCount,
    });
  }
  // 按训练段 Sharpe 排序（仅训练段，不碰测试段）
  const sorted = results
    .filter((r) => r.trainSharpe != null)
    .sort((a, b) => b.trainSharpe - a.trainSharpe);
  const best = sorted[0] || null;
  return { trainResults: results, best, note: "参数扫描仅在训练段内，OOS 段仅用于最终验证一次" };
}

/**
 * OOS 验证：用训练段选出的最优参数，在 OOS 段只跑一次。
 * 返回训练段 vs OOS 段绩效对比，用于判断过拟合（OOS 显著劣于训练段 → 过拟合）。
 */
export function outOfSampleValidate(timeline, signalFactory, bestParams, { cost } = {}) {
  const { train, test } = splitTrainTest(timeline, 0.7);
  const signal = signalFactory(bestParams);
  const trainBt = backtest(train, signal, { cost });
  const testBt = backtest(test, signal, { cost });

  const trainReturn = trainBt.metrics.net_return;
  const testReturn = testBt.metrics.net_return;
  const trainSharpe = trainBt.metrics.sharpe;
  const testSharpe = testBt.metrics.sharpe;

  // 过拟合判定：OOS 净收益或 Sharpe 显著劣于训练段
  const oosReturnRatio = (trainReturn != null && testReturn != null && trainReturn > 0)
    ? testReturn / trainReturn : null;
  const overfit = oosReturnRatio != null && oosReturnRatio < 0.5; // OOS 收益不足训练段一半 → 疑似过拟合

  return {
    train: { netReturn: trainReturn, sharpe: trainSharpe, maxDrawdown: trainBt.metrics.max_drawdown, trades: trainBt.tradeCount },
    oos: { netReturn: testReturn, sharpe: testSharpe, maxDrawdown: testBt.metrics.max_drawdown, trades: testBt.tradeCount },
    oosReturnRatio,
    overfit,
    oosPassed: testReturn != null && testReturn > 0 && testSharpe != null && testSharpe > 0 && !overfit,
    note: "OOS 段仅验证一次（选参后），杜绝重复利用测试集",
  };
}
