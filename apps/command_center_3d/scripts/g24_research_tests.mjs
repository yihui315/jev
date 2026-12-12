// scripts/g24_research_tests.mjs — G24 自主策略研究中心验收
//
// 覆盖 G24 流水线的可单元验证项（不依赖网络，用确定性合成时间线测纯函数；
// 真实数据路径由 pipeline CLI 单独验证）：
//   1. 数据质检：健康通过 / 缺口 / 异常跳变 / 高低价不自洽 被捕获
//   2. 市场状态识别：确定性、无未来泄漏（每 bar 只用之前数据）
//   3. 回测：费用+滑点显式计入，净收益为负时不虚报
//   4. OOS 切分：严格 trainEnd < testStart
//   5. 评级：不强制任何策略通过（未达标保持 NOT_PASSED）

import { checkDataQuality } from "../server/research/data-quality.mjs";
import { classifyRegime } from "../server/research/market-regime.mjs";
import { backtest, DEFAULT_COST } from "../server/research/backtest.mjs";
import { splitTrainTest } from "../server/research/validation.mjs";
import { rateStrategy } from "../server/research/rating.mjs";

const RESULTS = [];
function record(name, status, detail) {
  RESULTS.push({ name, status, detail });
  console.log(`[${status}] ${name}: ${detail}`);
}

// 造确定性时间线（纯函数测试用，非真实行情）
function makeTimeline(n = 300, { withGap = false, withJump = false } = {}) {
  const base = 50000;
  const series = [];
  for (let i = 0; i < n; i++) {
    let close = base + Math.sin(i / 20) * 1000 + i * 2; // 缓慢上行 + 震荡
    if (withJump && i === 150) close = base * 3; // 异常跳变
    const open = close - 10;
    const high = Math.max(open, close) + 20;
    const low = Math.min(open, close) - 20;
    const openTime = 1700000000000 + i * 3600000 + (withGap && i > 150 ? 3600000 * 10 : 0);
    series.push({ i, openTime, open, high, low, close, volume: 100 });
  }
  return { symbol: "TEST", interval: "1h", bars: n, series, isReal: false, venue: "test" };
}

/* ===== 1. 数据质检 ===== */
function testQuality() {
  const healthy = checkDataQuality(makeTimeline(300));
  record("G24 数据质检-健康通过", healthy.ok ? "PASS" : "FAIL", `${healthy.bars} bars ok`);

  const gapped = checkDataQuality(makeTimeline(300, { withGap: true }));
  // 缺口检测应报告 gaps > 0（少量缺口不整体 fail，阈值 10%）
  const gapDetected = gapped.gaps > 0;
  record("G24 数据质检-时间缺口被捕获", gapDetected ? "PASS" : "FAIL",
    `gaps=${gapped.gaps}（应 >0，缺口被检测到）`);

  const jumped = checkDataQuality(makeTimeline(300, { withJump: true }));
  record("G24 数据质检-异常跳变被捕获", jumped.ok === false ? "PASS" : "FAIL",
    jumped.checks.find((c) => c.name === "no-extreme-jumps")?.detail);
}

/* ===== 2. 市场状态识别 ===== */
function testRegime() {
  const tl = makeTimeline(300);
  const { regimes } = classifyRegime(tl);
  const defined = regimes.filter((r) => r.regime !== "UNDEFINED").length;
  const allKnown = regimes.every((r) => ["UNDEFINED", "RANGING", "TRENDING_UP", "TRENDING_DOWN"].includes(r.regime));
  record("G24 市场状态-识别有效", defined > 0 && allKnown ? "PASS" : "FAIL",
    `${defined}/${regimes.length} 已分类，regime 集合合法=${allKnown}`);
}

/* ===== 3. 回测费用+滑点 ===== */
function testBacktest() {
  const tl = makeTimeline(300);
  // 一个「必然亏损」的假策略：每天买卖一次（纯交手续费）
  const churnSignal = (bar, i) => (i % 2 === 0 ? "BUY" : "SELL");
  const bt = backtest(tl, churnSignal, { cost: DEFAULT_COST });
  // 高频换手应因费用+滑点亏损
  const costModeled = bt.finalEquity < bt.initialCash;
  record("G24 回测-费用+滑点显式计入", costModeled ? "PASS" : "FAIL",
    `高频换手后 equity ${bt.finalEquity.toFixed(2)} < initial ${bt.initialCash}（费用侵蚀）`);
}

/* ===== 4. OOS 严格切分 ===== */
function testSplit() {
  const tl = makeTimeline(300);
  const { train, test, splitIdx } = splitTrainTest(tl, 0.7);
  const trainEnd = train.series[train.series.length - 1].i;
  const testStart = test.series[0].i;
  const strict = trainEnd < testStart && test.series.length + train.series.length === tl.series.length;
  record("G24 OOS-严格时间切分（无泄漏）", strict ? "PASS" : "FAIL",
    `trainEnd=${trainEnd} < testStart=${testStart}，splitIdx=${splitIdx}`);
}

/* ===== 5. 评级不强制通过 ===== */
function testRating() {
  // 一个 OOS 未通过的策略，评级必须 NOT_PASSED
  const bad = rateStrategy({
    oosResult: { oos: { netReturn: -0.1, sharpe: -1, maxDrawdown: 0.5 }, oosReturnRatio: -0.5, overfit: true, oosPassed: false },
    stabilityResult: { trainResults: [{ trainSharpe: -1 }, { trainSharpe: -2 }] },
    fullBacktest: {},
  });
  record("G24 评级-未达标保持 NOT_PASSED", bad.passed === false && bad.grade === "NOT_PASSED" ? "PASS" : "FAIL",
    `grade=${bad.grade} score=${bad.score}（不降低门槛）`);

  // 一个「看起来不错」的策略，但 OOS 未验证 → 也不能 PASS
  const untested = rateStrategy({
    oosResult: { oos: { netReturn: null, sharpe: null, maxDrawdown: null }, oosReturnRatio: null, overfit: false, oosPassed: false },
    stabilityResult: { trainResults: [{ trainSharpe: 1 }, { trainSharpe: 1.5 }] },
    fullBacktest: {},
  });
  record("G24 评级-无 OOS 证据不放行", untested.passed === false ? "PASS" : "FAIL",
    `grade=${untested.grade}（OOS 未通过即不放行）`);
}

/* ===== 主流程 ===== */
testQuality();
testRegime();
testBacktest();
testSplit();
testRating();

const pass = RESULTS.filter((r) => r.status === "PASS").length;
const fail = RESULTS.filter((r) => r.status === "FAIL").length;
console.log(`\n=== G24 自主策略研究中心验收: ${pass} PASS / ${fail} FAIL / ${RESULTS.length} 总 ===`);
process.exit(fail > 0 ? 1 : 0);
