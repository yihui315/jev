// server/research/pipeline.mjs — G24 自主策略研究流水线（编排）
//
// 定位：把「行情采集 → 数据质检 → 市场状态识别 → 策略生成 → 回测 → 参数稳定性 →
// 样本外验证 → 策略评级」串成一条自动研究流水线。
//
// 硬约束：
//   - 数据质检不达标 → 该标的跳过（fail-closed，垃圾进垃圾出）
//   - 不强制任何策略通过：评级 PASS 也只是「候选」，准入由 G25 硬门禁决定
//   - 全程确定性、可复现、诚实标注数据来源

import { collectKlines } from "./data-collector.mjs";
import { checkDataQuality } from "./data-quality.mjs";
import { classifyRegime, regimeSummary } from "./market-regime.mjs";
import { backtest } from "./backtest.mjs";
import { parameterStability, outOfSampleValidate } from "./validation.mjs";
import { rateStrategy } from "./rating.mjs";
import { STRATEGIES } from "./strategies/index.mjs";

/**
 * 对单个标的跑完整研究流水线。
 * @param symbol 标的（如 BTCUSDT）
 * @param interval kline 周期
 * @param limit 根数
 */
export async function runResearchPipeline(symbol = "BTCUSDT", interval = "1h", limit = 500) {
  // 1. 行情采集（真实数据）
  const timeline = await collectKlines(symbol, interval, limit);

  // 2. 数据质检
  const quality = checkDataQuality(timeline);
  if (!quality.ok) {
    return {
      symbol, interval, status: "DATA_QUALITY_FAILED",
      quality, strategies: [],
      note: `数据质检未通过，跳过研究（${quality.checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}）`,
    };
  }

  // 3. 市场状态识别
  const { regimes } = classifyRegime(timeline);
  const regimeDist = regimeSummary(regimes);

  // 4-8. 逐策略：回测 → 参数稳定性 → OOS → 评级
  const strategyResults = [];
  for (const s of STRATEGIES) {
    let signal;
    if (s.params.needsRegime) {
      signal = s.signal(regimes);
    } else {
      signal = s.signal(s.params);
    }

    // 全量回测（参考）
    const fullBt = backtest(timeline, signal);

    // 参数稳定性（只在训练段扫参）——对需要扫参的策略做简单网格
    let stability = null;
    let oos = null;
    if (s.id === "trend-sma") {
      const grid = [{ fast: 5, slow: 20 }, { fast: 10, slow: 40 }, { fast: 15, slow: 60 }];
      stability = parameterStability(timeline, (p) => s.signal(p), grid);
      oos = outOfSampleValidate(timeline, (p) => s.signal(p), stability.best?.params || s.params);
    } else if (s.id === "mean-reversion") {
      const grid = [{ lookback: 10, zThreshold: 2 }, { lookback: 20, zThreshold: 2 }, { lookback: 30, zThreshold: 2 }];
      stability = parameterStability(timeline, (p) => s.signal(p), grid);
      oos = outOfSampleValidate(timeline, (p) => s.signal(p), stability.best?.params || s.params);
    } else {
      // 其他策略：不做参数网格，直接 OOS 单次验证
      oos = outOfSampleValidate(timeline, (p) => s.signal(p), s.params);
    }

    const rating = rateStrategy({ oosResult: oos, stabilityResult: stability, fullBacktest: fullBt });

    strategyResults.push({
      strategyId: s.id,
      name: s.name,
      params: s.params,
      fullBacktest: {
        netReturn: fullBt.metrics.net_return,
        sharpe: fullBt.metrics.sharpe,
        maxDrawdown: fullBt.metrics.max_drawdown,
        trades: fullBt.tradeCount,
      },
      oos: oos.oos,
      oosPassed: oos.oosPassed,
      overfit: oos.overfit,
      rating,
    });
  }

  return {
    schema: "jev.research.pipeline/v1",
    symbol, interval,
    generated_utc: new Date().toISOString(),
    timeline: { bars: timeline.bars, isReal: timeline.isReal, source: timeline.source, sha256: timeline.timeline_sha256 },
    quality,
    regimeDistribution: regimeDist,
    strategies: strategyResults,
    status: "COMPLETE",
    note: "研究结论不构成准入；准入由 G25 硬门禁决定",
  };
}

// CLI 入口：node server/research/pipeline.mjs [symbol] [interval] [limit]
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("pipeline.mjs");
if (isDirectRun) {
  const [,, symbol = "BTCUSDT", interval = "1h", limit = "500"] = process.argv;
  runResearchPipeline(symbol, interval, Number(limit))
    .then((r) => {
      console.log(JSON.stringify({
        symbol: r.symbol, interval: r.interval, status: r.status,
        qualityOk: r.quality?.ok, regime: r.regimeDistribution,
        strategies: r.strategies?.map((s) => ({
          id: s.strategyId, oosPassed: s.oosPassed, overfit: s.overfit,
          oosReturn: s.oos.netReturn, oosSharpe: s.oos.sharpe, grade: s.rating.grade, score: s.rating.score,
        })),
      }, null, 2));
      process.exit(0);
    })
    .catch((e) => { console.error("PIPELINE ERROR:", e.message); process.exit(1); });
}
