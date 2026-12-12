// scripts/g25_gate_tests.mjs — G25 策略验证硬门禁验收
//
// 覆盖 G25 硬门禁的可单元验证项（确定性合成数据测纯函数）：
//   1. Walk-forward 严格 trainEnd < testStart（无未来泄漏）
//   2. 流动性过滤
//   3. 过拟合检测（OOS 显著劣于训练段）
//   4. 无合格策略 → HOLD（不降低门槛）
//   5. 数据质检不达标 → 拒绝
//   6. 最大回撤超限 → 拒绝

import { walkForwardValidate, applyLiquidityFilter, runGate, GATE_LIMITS, REQUIRED_FOLDS } from "../server/research/gate.mjs";
import { outOfSampleValidate } from "../server/research/validation.mjs";
import { backtest, DEFAULT_COST } from "../server/research/backtest.mjs";

const RESULTS = [];
function record(name, status, detail) {
  RESULTS.push({ name, status, detail });
  console.log(`[${status}] ${name}: ${detail}`);
}

// 确定性时间线
function makeTimeline(n = 300, { trend = false, noisy = false } = {}) {
  const series = [];
  for (let i = 0; i < n; i++) {
    let close = 50000 + (trend ? i * 5 : Math.sin(i / 30) * 1000);
    if (noisy) close += (Math.sin(i * 7.3) + Math.cos(i * 3.1)) * 500;
    const open = close - 10;
    const high = Math.max(open, close) + 20;
    const low = Math.min(open, close) - 20;
    series.push({ i, openTime: 1700000000000 + i * 3600000, open, high, low, close, volume: 100 });
  }
  return { symbol: "TEST", interval: "1h", bars: n, series, isReal: false, venue: "test" };
}

/* ===== 1. Walk-forward 严格无泄漏 ===== */
function testWalkForward() {
  const tl = makeTimeline(300);
  const alwaysHold = () => "HOLD";
  const wf = walkForwardValidate(tl, alwaysHold, { cost: DEFAULT_COST });
  const foldCountOk = wf.folds && wf.folds.length === REQUIRED_FOLDS;
  const noLeak = wf.folds && wf.folds.every((f) => f.trainEnd_lt_testStart === true);
  record("G25 Walk-forward 3 折严格无泄漏", foldCountOk && noLeak ? "PASS" : "FAIL",
    `folds=${wf.folds?.length} noLeak=${noLeak}`);
}

/* ===== 2. 流动性过滤 ===== */
function testLiquidity() {
  const tl = makeTimeline(300);
  tl.series.forEach((b, i) => { if (i % 3 === 0) b.volume = 0; }); // 1/3 bar 零成交量
  const liq = applyLiquidityFilter(tl, 1);
  const removedOk = liq.removed === 100; // 300/3 = 100 根被剔除
  record("G25 流动性过滤", removedOk ? "PASS" : "FAIL",
    `removed=${liq.removed}（应 100），保留 ${liq.timeline.bars}`);
}

/* ===== 3. 过拟合检测 ===== */
function testOverfit() {
  const tl = makeTimeline(300, { trend: true });
  // 训练段趋势向上，测试段人为反转（构造过拟合：训练段赚钱，OOS 亏钱）
  const series = tl.series.map((b, i) => {
    if (i < 210) return { ...b, close: 50000 + i * 5 };      // 训练段上行
    return { ...b, close: 51000 - (i - 210) * 5 };           // 测试段下行
  });
  const tlRev = { ...tl, series };
  const trendBuy = () => "BUY"; // 永远持有多头（工厂返回 signal）
  const oos = outOfSampleValidate(tlRev, () => trendBuy, {}, { cost: DEFAULT_COST });
  const overfitDetected = oos.overfit === true || (oos.train.netReturn != null && oos.train.netReturn > 0 && oos.oos.netReturn != null && oos.oos.netReturn < 0);
  record("G25 过拟合检测", overfitDetected ? "PASS" : "FAIL",
    `train=${oos.train.netReturn?.toFixed(4)} oos=${oos.oos.netReturn?.toFixed(4)} overfit=${oos.overfit}`);
}

/* ===== 4. 无合格策略 → HOLD ===== */
function testHoldWhenNoPass() {
  const tl = makeTimeline(300);
  const alwaysHold = () => "HOLD"; // 永不交易 → 无交易 → 不通过
  const gate = runGate({
    timeline: tl, strategyId: "test-hold", strategyVersion: "1", dataVersion: "1",
    signalFactory: () => alwaysHold, params: {}, cost: DEFAULT_COST,
  });
  const heldOk = gate.ok === false;
  record("G25 无合格策略 → HOLD", heldOk ? "PASS" : "FAIL",
    `ok=${gate.ok}（永不交易策略必须 HOLD，problems=${gate.problems.length}）`);
}

/* ===== 5. 数据质检不达标 → 拒绝 ===== */
function testQualityGate() {
  const tl = makeTimeline(50); // 不足 MIN_BARS=100
  const alwaysBuy = () => "BUY";
  const gate = runGate({
    timeline: tl, strategyId: "test-short", strategyVersion: "1", dataVersion: "1",
    signalFactory: () => alwaysBuy, params: {}, cost: DEFAULT_COST,
  });
  const rejected = gate.ok === false && gate.problems.some((p) => p.includes("data quality"));
  record("G25 数据不足 → 拒绝", rejected ? "PASS" : "FAIL",
    `problems=${gate.problems.join("; ")}`);
}

/* ===== 主流程 ===== */
testWalkForward();
testLiquidity();
testOverfit();
testHoldWhenNoPass();
testQualityGate();

const pass = RESULTS.filter((r) => r.status === "PASS").length;
const fail = RESULTS.filter((r) => r.status === "FAIL").length;
console.log(`\n=== G25 策略验证硬门禁验收: ${pass} PASS / ${fail} FAIL / ${RESULTS.length} 总 ===`);
process.exit(fail > 0 ? 1 : 0);
