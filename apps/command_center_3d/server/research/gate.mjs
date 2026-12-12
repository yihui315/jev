// server/research/gate.mjs — G25 策略验证硬门禁
//
// 定位：策略准入的最终权威判定。整合 Walk-forward 多折 + OOS + 费用/滑点/流动性/
// 最大回撤验证，只有【全部通过】才产出策略验证清单（供 G22-1 strategy-gate 消费），
// 否则一律 HOLD。绝不降低门槛、绝不因「没有合格策略」而放行任何策略。
//
// 硬约束（G25）：
//   - Walk-forward 多折（REQUIRED_FOLDS=3，锚定扩展窗口，严格 trainEnd < testStart）
//   - OOS 验证（只验证一次，杜绝重复利用测试集）
//   - 费用 + 滑点显式计入（G24 backtest 已建模）
//   - 流动性约束：成交量过滤（流动性不足的 bar 不参与信号）
//   - 最大回撤约束：OOS 最大回撤超阈值 → 拒绝
//   - 杜绝未来数据泄漏 / 过度拟合 / 幸存者偏差（单标的、无剔除、无打乱）
//
// 复用：day14-research 的 walk-forward（REQUIRED_FOLDS=3 语义）+ G24 的 validation/backtest。

import { backtest } from "./backtest.mjs";
import { splitTrainTest, parameterStability, outOfSampleValidate } from "./validation.mjs";
import { checkDataQuality } from "./data-quality.mjs";

export const REQUIRED_FOLDS = 3; // 复用 day14-research walk-forward 语义
export const GATE_LIMITS = Object.freeze({
  minOosNetReturn: 0,        // OOS 净收益必须 > 0
  minOosSharpe: 0,           // OOS Sharpe 必须 > 0
  maxOosDrawdown: 0.30,      // OOS 最大回撤 < 30%
  minVolumeFilter: 1,        // 流动性：成交量 > 0（最小过滤，可上调）
  minTrades: 5,              // 至少 5 次完整往返（避免样本不足）
});

/**
 * Walk-forward 多折验证（锚定扩展窗口）。
 * 返回每折的 OOS 绩效 + 是否全部折通过。
 */
export function walkForwardValidate(timeline, signalFactory, { cost, limits = GATE_LIMITS } = {}) {
  const n = timeline.series.length;
  const minTrain = Math.max(1, Math.floor(n * 0.20));
  const testLen = Math.max(1, Math.floor(n * 0.10));
  if (minTrain + REQUIRED_FOLDS * testLen > n) {
    return { ok: false, reason: `WALK_FORWARD_INSUFFICIENT_BARS: ${n} bars < 需要 ${minTrain + REQUIRED_FOLDS * testLen}` };
  }

  const folds = [];
  let trainEnd = minTrain - 1;
  for (let k = 0; k < REQUIRED_FOLDS; k++) {
    const testStart = trainEnd + 1;
    const testEnd = testStart + testLen - 1;
    const trainSeries = timeline.series.slice(0, trainEnd + 1);
    const testSeries = timeline.series.slice(testStart, testEnd + 1);
    const trainTl = { ...timeline, series: trainSeries, bars: trainSeries.length };
    const testTl = { ...timeline, series: testSeries, bars: testSeries.length };

    const trainBt = backtest(trainTl, signalFactory, { cost });
    const testBt = backtest(testTl, signalFactory, { cost });
    const foldResult = {
      fold: k + 1,
      trainEnd, testStart, testEnd,
      trainEnd_lt_testStart: trainEnd < testStart,
      trainNetReturn: trainBt.metrics.net_return,
      testNetReturn: testBt.metrics.net_return,
      testSharpe: testBt.metrics.sharpe,
      testMaxDrawdown: testBt.metrics.max_drawdown,
      testTrades: testBt.tradeCount,
    };
    folds.push(foldResult);
    trainEnd = testEnd; // 扩展窗口
  }

  const allPass = folds.every((f) =>
    f.trainEnd_lt_testStart &&
    f.testNetReturn != null && f.testNetReturn > limits.minOosNetReturn &&
    f.testMaxDrawdown != null && f.testMaxDrawdown < limits.maxOosDrawdown &&
    f.testTrades >= limits.minTrades
  );
  return { ok: allPass, folds, limits };
}

/**
 * 流动性过滤：剔除成交量低于阈值的 bar（流动性不足不参与）。
 * 返回过滤后的时间线 + 剔除数量。
 */
export function applyLiquidityFilter(timeline, minVolume = GATE_LIMITS.minVolumeFilter) {
  const kept = timeline.series.filter((b) => Number.isFinite(b.volume) && b.volume > minVolume);
  return {
    timeline: { ...timeline, series: kept, bars: kept.length },
    removed: timeline.series.length - kept.length,
  };
}

/**
 * 完整硬门禁：对候选策略跑全部验证，只有全部通过才返回 ok=true + 验证清单。
 * 不通过 → 返回 ok=false + 失败原因（保持 HOLD）。
 */
export function runGate({ timeline, strategyId, strategyVersion, dataVersion, signalFactory, params, cost }) {
  const problems = [];

  // 0. 数据质检
  const quality = checkDataQuality(timeline);
  if (!quality.ok) problems.push(`data quality failed: ${quality.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`);

  // 1. 流动性过滤
  const liq = applyLiquidityFilter(timeline);
  if (liq.removed / (timeline.series.length || 1) > 0.5) problems.push(`liquidity filter removed ${liq.removed}/${timeline.series.length} bars`);

  // 2. Walk-forward 多折
  const wf = walkForwardValidate(liq.timeline, signalFactory, { cost });

  // 3. OOS 单次验证（复用 G24）
  const oos = outOfSampleValidate(liq.timeline, signalFactory, params, { cost });

  // 4. 费用 + 滑点（已在 backtest 建模，这里确认 cost 已传入）
  if (!cost || cost.feeRate == null || cost.slippageBps == null) {
    problems.push("cost model missing (fee/slippage must be explicit)");
  }

  // 5. 最大回撤约束
  if (oos.oos?.maxDrawdown != null && oos.oos.maxDrawdown >= GATE_LIMITS.maxOosDrawdown) {
    problems.push(`OOS max drawdown ${oos.oos.maxDrawdown} >= ${GATE_LIMITS.maxOosDrawdown}`);
  }

  // 6. 交易次数约束
  if (oos.oos?.trades != null && oos.oos.trades < GATE_LIMITS.minTrades) {
    problems.push(`OOS trades ${oos.oos.trades} < ${GATE_LIMITS.minTrades}`);
  }

  const ok = problems.length === 0 && wf.ok === true && oos.oosPassed === true && oos.overfit === false;

  const manifest = ok ? {
    strategyId, strategyVersion, dataVersion,
    backtest: { file: null, sha256: null }, // 证据文件由研究流水线落地后登记
    oos: { file: null, sha256: null },
    paperGate: { file: null, sha256: null },
    gate: { walkForwardFolds: REQUIRED_FOLDS, oosReturn: oos.oos.netReturn, oosSharpe: oos.oos.sharpe, oosDrawdown: oos.oos.maxDrawdown, cost },
  } : null;

  return { ok, problems, walkForward: wf, oos, manifest, limits: GATE_LIMITS };
}
