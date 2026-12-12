// scripts/g27_portfolio_risk_tests.mjs — G27 组合与风险管理验收
//
// 覆盖 8 项组合级风控检查（纯函数、确定性、不依赖网络）：
//   1. 仓位限制   2. 资产相关性   3. 资金集中度   4. 日亏损限制
//   5. 最大回撤   6. 交易频率     7. 数据过期     8. 策略自动暂停
// 并验证 fail-closed：任一检查 fail → 整体 HOLD，且自动暂停触发。

import {
  checkPositionLimits, checkCorrelation, checkConcentration, checkDailyLoss,
  checkMaxDrawdown, checkTradeFrequency, checkDataStaleness, computeAutoPause,
  checkPortfolio,
} from "../server/research/portfolio-risk.mjs";

const RESULTS = [];
function record(name, status, detail) {
  RESULTS.push({ name, status, detail });
  console.log(`[${status}] ${name}: ${detail}`);
}

/* ===== 1. 仓位限制 ===== */
function testPositionLimits() {
  const positions = { BTCUSDT: { qty: 0.1, avgPriceUsd: 50000 }, ETHUSDT: { qty: 1, avgPriceUsd: 2500 } };
  const marks = { BTCUSDT: 50000, ETHUSDT: 2500 };
  const eq = 100000;
  // 正常：BTC 0.1*50000=5000（< maxPositionValueUsd=10000，fraction 0.05 < 0.5），ETH 1*2500=2500
  const ok = checkPositionLimits(positions, marks, eq, {});
  record("G27 仓位限制-正常通过", ok.pass ? "PASS" : "FAIL", `violations=${ok.violations.length}`);

  // 超限：BTC 100 枚 = 500万 > maxPositionValueUsd=10000，且 fraction 超 0.5
  const big = checkPositionLimits({ BTCUSDT: { qty: 100, avgPriceUsd: 50000 } }, { BTCUSDT: 50000 }, 100000, {});
  record("G27 仓位限制-超限被拒", big.pass === false && big.code ? "PASS" : "FAIL",
    `violations=${big.violations.length}（${big.violations.map((v) => v.kind).join(",")}）`);
}

/* ===== 2. 资产相关性 ===== */
function testCorrelation() {
  const positions = { BTCUSDT: { qty: 1 }, ETHUSDT: { qty: 10 } };
  const marks = { BTCUSDT: 50000, ETHUSDT: 4000 }; // BTC=50000, ETH=40000
  const eq = 100000;
  // 高相关 0.95 >= 0.85，合 90000/100000 = 0.9 > 0.7 → fail
  const corr = { BTCUSDT: { ETHUSDT: 0.95 } };
  const fail = checkCorrelation(corr, positions, marks, eq, {});
  record("G27 相关性-高相关敞口超限被拒", fail.pass === false ? "PASS" : "FAIL",
    `pair=${fail.violations[0]?.pair?.join("+")} combined=${fail.violations[0]?.combinedFraction}`);

  // 低相关 0.3 < 0.85 → 不触发
  const low = checkCorrelation({ BTCUSDT: { ETHUSDT: 0.3 } }, positions, marks, eq, {});
  record("G27 相关性-低相关不触发", low.pass === true ? "PASS" : "FAIL", `pass=${low.pass}`);
}

/* ===== 3. 资金集中度 ===== */
function testConcentration() {
  const positions = { BTCUSDT: { qty: 2 } };
  const marks = { BTCUSDT: 50000 }; // 100000 / 100000 = 1.0 > 0.6
  const eq = 100000;
  const fail = checkConcentration(positions, marks, eq, {});
  record("G27 集中度-超限被拒", fail.pass === false ? "PASS" : "FAIL",
    `fraction=${fail.maxConcentration?.fraction} > 0.6`);

  const ok = checkConcentration({ BTCUSDT: { qty: 0.5 } }, { BTCUSDT: 50000 }, 100000, {});
  record("G27 集中度-正常通过", ok.pass === true ? "PASS" : "FAIL", `fraction=${ok.maxConcentration?.fraction}`);
}

/* ===== 4. 日亏损限制 ===== */
function testDailyLoss() {
  const ok = checkDailyLoss(-1000, 100000, {}); // 1% < 5%
  record("G27 日亏损-正常通过", ok.pass === true ? "PASS" : "FAIL", `loss=${ok.lossFraction}`);

  const fail = checkDailyLoss(-8000, 100000, {}); // 8% > 5%
  record("G27 日亏损-超限被拒", fail.pass === false ? "PASS" : "FAIL", `loss=${fail.lossFraction} > 0.05`);

  const profit = checkDailyLoss(5000, 100000, {}); // 盈利不触发
  record("G27 日亏损-盈利不触发", profit.pass === true ? "PASS" : "FAIL", `pnl=+5000`);
}

/* ===== 5. 最大回撤 ===== */
function testMaxDrawdown() {
  const ok = checkMaxDrawdown(95000, 100000, {}); // 5% < 20%
  record("G27 回撤-正常通过", ok.pass === true ? "PASS" : "FAIL", `dd=${ok.drawdown}`);

  const fail = checkMaxDrawdown(70000, 100000, {}); // 30% > 20%
  record("G27 回撤-超限被拒", fail.pass === false ? "PASS" : "FAIL", `dd=${fail.drawdown} > 0.2`);

  // 无有效峰值 → fail-closed
  const noPeak = checkMaxDrawdown(100000, 0, {});
  record("G27 回撤-无峰值fail-closed", noPeak.pass === false ? "PASS" : "FAIL", `detail=${noPeak.detail}`);
}

/* ===== 6. 交易频率 ===== */
function testTradeFrequency() {
  const ok = checkTradeFrequency({ today: 5, window: 30 }, {});
  record("G27 频率-正常通过", ok.pass === true ? "PASS" : "FAIL", `today=5 window=30`);

  const fail = checkTradeFrequency({ today: 25, window: 150 }, {});
  record("G27 频率-超限被拒", fail.pass === false ? "PASS" : "FAIL",
    `violations=${fail.violations.map((v) => `${v.kind}=${v.count}`).join(",")}`);
}

/* ===== 7. 数据过期保护 ===== */
function testDataStaleness() {
  const ok = checkDataStaleness({ BTCUSDT: 10000 }, 60000, {}); // 10s < 60s, 60s <= 1h
  record("G27 数据过期-正常通过", ok.pass === true ? "PASS" : "FAIL", `violations=${ok.violations.length}`);

  const fail = checkDataStaleness({ BTCUSDT: 90000 }, 200000, {}); // 90s > 60s, 200s > 3600? no
  record("G27 数据过期-价格过期被拒", fail.pass === false ? "PASS" : "FAIL",
    `violations=${fail.violations.map((v) => v.kind).join(",")}`);
}

/* ===== 8. 策略自动暂停 ===== */
function testAutoPause() {
  const strategies = [{ strategyId: "s1", symbols: ["BTCUSDT"] }, { strategyId: "s2", symbols: ["ETHUSDT"] }];
  const none = computeAutoPause(strategies, []);
  record("G27 自动暂停-无触发不暂停", none.shouldPauseAny === false ? "PASS" : "FAIL",
    `shouldPauseAny=${none.shouldPauseAny}`);

  const pause = computeAutoPause(strategies, ["PORTFOLIO_MAX_DRAWDOWN"]);
  const allPaused = pause.shouldPauseAny === true && pause.paused.length === 2;
  record("G27 自动暂停-硬风控触发暂停全部", allPaused ? "PASS" : "FAIL",
    `paused=${pause.paused.join(",")}`);
}

/* ===== 9. 顶层 checkPortfolio fail-closed ===== */
function testCheckPortfolio() {
  const healthy = {
    positions: { BTCUSDT: { qty: 0.1 }, ETHUSDT: { qty: 1 } },
    marks: { BTCUSDT: 50000, ETHUSDT: 2500 },
    equityUsd: 100000, equityPeakUsd: 100000,
    correlationMatrix: { BTCUSDT: { ETHUSDT: 0.3 } },
    dailyRealizedNetPnlUsd: 0,
    tradeCounts: { today: 1, window: 5 },
    priceAgesMs: { BTCUSDT: 10000, ETHUSDT: 10000 }, equitySnapshotAgeMs: 60000,
    activeStrategies: [{ strategyId: "s1", symbols: ["BTCUSDT"] }],
  };
  const ok = checkPortfolio(healthy);
  record("G27 组合风控-健康组合通过", ok.approved === true ? "PASS" : "FAIL",
    `approved=${ok.approved} failed=${ok.failedChecks.length}`);

  // 触发回撤 + 数据过期 → 整体 HOLD + 自动暂停
  const risky = { ...healthy, equityUsd: 70000, priceAgesMs: { BTCUSDT: 90000 } };
  const fail = checkPortfolio(risky);
  const hold = fail.approved === false && fail.code === "PORTFOLIO_HOLD";
  const paused = fail.autoPause.shouldPauseAny === true && fail.autoPause.paused.includes("s1");
  record("G27 组合风控-多触发整体HOLD+自动暂停", hold && paused ? "PASS" : "FAIL",
    `failed=${fail.triggeredCodes.join(",")} paused=${fail.autoPause.paused.join(",")}`);
}

/* ===== 主流程 ===== */
testPositionLimits();
testCorrelation();
testConcentration();
testDailyLoss();
testMaxDrawdown();
testTradeFrequency();
testDataStaleness();
testAutoPause();
testCheckPortfolio();

const pass = RESULTS.filter((r) => r.status === "PASS").length;
const fail = RESULTS.filter((r) => r.status === "FAIL").length;
console.log(`\n=== G27 组合与风险管理验收: ${pass} PASS / ${fail} FAIL / ${RESULTS.length} 总 ===`);
process.exit(fail > 0 ? 1 : 0);
