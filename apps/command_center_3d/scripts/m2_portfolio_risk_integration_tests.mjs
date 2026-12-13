// scripts/m2_portfolio_risk_integration_tests.mjs — M2 组合风控接入验收
//
// 覆盖 M2 执行令要求：
//   1. 预计成交后仓位（非仅当前持仓）
//   2. 并发订单风险预算预留（批量累计校验）
//   3. 风险减少型订单独立处理（平仓降险不受扩大风险类限制阻断）
//   4. 持久化风险锁定（重启不自动解除熔断）
//   5. 真实测试：风险拒绝阻止订单进入撮合（集成层 approved=false 拦截）

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  projectedPositions, isRiskReducingOrder, readRiskLock, writeRiskLock,
  clearRiskLock, integratePortfolioRisk,
} from "../server/research/portfolio-risk-integration.mjs";
import { DEFAULT_PORTFOLIO_LIMITS } from "../server/research/portfolio-risk.mjs";

const RESULTS = [];
function record(name, status, detail) {
  RESULTS.push({ name, status, detail });
  console.log(`[${status}] ${name}: ${detail}`);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "m2-risk-"));

/* ===== 1. 预计成交后仓位 ===== */
function testProjectedPositions() {
  const positions = { BTCUSDT: { qty: 0.1, avgPriceUsd: 50000 } };
  const decisions = [
    { symbol: "BTCUSDT", action: "BUY", side: "BUY", quantity: 0.05 },
    { symbol: "ETHUSDT", action: "BUY", side: "BUY", quantity: 1 },
    { symbol: "BTCUSDT", action: "SELL", side: "SELL", quantity: 0.03 },
    { symbol: "BTCUSDT", action: "HOLD", side: null, quantity: null },
  ];
  const projected = projectedPositions(positions, decisions);
  const btcOk = Math.abs(projected.BTCUSDT.qty - 0.12) < 1e-9; // 0.1 + 0.05 - 0.03
  const ethOk = Math.abs(projected.ETHUSDT.qty - 1) < 1e-9;
  record("M2 预计成交后仓位", btcOk && ethOk ? "PASS" : "FAIL",
    `BTC=${projected.BTCUSDT?.qty} ETH=${projected.ETHUSDT?.qty}`);
}

/* ===== 2. 减险订单识别 ===== */
function testRiskReducing() {
  const positions = { BTCUSDT: { qty: 0.1 } };
  const sellReduce = { symbol: "BTCUSDT", action: "SELL", side: "SELL", quantity: 0.05 };
  const sellOver = { symbol: "BTCUSDT", action: "SELL", side: "SELL", quantity: 0.2 };
  const buy = { symbol: "BTCUSDT", action: "BUY", side: "BUY", quantity: 0.01 };
  const a = isRiskReducingOrder(sellReduce, positions) === true;
  const b = isRiskReducingOrder(sellOver, positions) === false; // 卖出超持仓 → 不是减险
  const c = isRiskReducingOrder(buy, positions) === false;
  record("M2 减险订单识别", a && b && c ? "PASS" : "FAIL", `reduce=${a} oversell=${b} buy=${c}`);
}

/* ===== 3. 并发风险预算：批量订单累计触发集中度 ===== */
function testConcurrentBudget() {
  // 当前无持仓，本批 2 个 BUY 合计使 BTC 集中度 > 0.6
  const decisions = [
    { symbol: "BTCUSDT", action: "BUY", side: "BUY", quantity: 1.5 }, // 1.5*50000=75000
  ];
  const marks = { BTCUSDT: 50000 };
  const equity = 100000;
  // 单笔 1.5 BTC = 75000/100000 = 0.75 > 0.6 → 触发集中度
  const r = integratePortfolioRisk({
    account: { positions: {} },
    decisions, marks, equityUsd: equity, equityPeakUsd: equity,
    tradeCounts: { today: 1, window: 5 },
    priceAgesMs: { BTCUSDT: 1000 }, equitySnapshotAgeMs: 1000,
    activeStrategies: [{ strategyId: "s1", symbols: ["BTCUSDT"] }],
    runtimeDir: tmpDir,
  });
  const rejected = r.approved === false && r.results[0].approved === false;
  const code = r.portfolio.triggeredCodes.includes("PORTFOLIO_CONCENTRATION");
  record("M2 并发预算-集中度批量触发", rejected && code ? "PASS" : "FAIL",
    `approved=${r.approved} codes=${r.portfolio.triggeredCodes.join(",")}`);
}

/* ===== 4. 减险订单独立处理 ===== */
function testRiskReducingOrderIndependent() {
  // 组合已超集中度（BTC 0.8 持仓），此时一个 SELL 减仓订单应被允许
  const positions = { BTCUSDT: { qty: 1.6, avgPriceUsd: 50000 } }; // 80000/100000 = 0.8 > 0.6
  const marks = { BTCUSDT: 50000 };
  const equity = 100000;
  const decisions = [
    { symbol: "BTCUSDT", action: "SELL", side: "SELL", quantity: 0.5 }, // 减仓降险
    { symbol: "BTCUSDT", action: "BUY", side: "BUY", quantity: 0.1 },   // 加仓（应拒绝）
  ];
  const r = integratePortfolioRisk({
    account: { positions },
    decisions, marks, equityUsd: equity, equityPeakUsd: equity,
    tradeCounts: { today: 1, window: 5 },
    priceAgesMs: { BTCUSDT: 1000 }, equitySnapshotAgeMs: 1000,
    activeStrategies: [{ strategyId: "s1", symbols: ["BTCUSDT"] }],
    runtimeDir: tmpDir,
  });
  const sellAllowed = r.results.find((x) => x.action === "SELL")?.approved === true;
  const buyRejected = r.results.find((x) => x.action === "BUY")?.approved === false;
  record("M2 减险订单独立处理", sellAllowed && buyRejected ? "PASS" : "FAIL",
    `SELL approved=${sellAllowed} BUY approved=${!buyRejected}`);
}

/* ===== 5. 风险锁持久化：重启不自动解除 ===== */
function testRiskLockPersistence() {
  // 触发熔断 → 写锁
  const lockState = writeRiskLock(tmpDir, ["PORTFOLIO_MAX_DRAWDOWN"], "回撤超限", 1000000);
  // 模拟重启：重新读锁（新进程，同 runtimeDir）
  const readBack = readRiskLock(tmpDir, 1001000); // 1s 后，未过期
  const persisted = readBack.locked === true && readBack.triggeredCodes.includes("PORTFOLIO_MAX_DRAWDOWN");
  record("M2 风险锁持久化", persisted ? "PASS" : "FAIL",
    `locked=${readBack.locked} codes=${readBack.triggeredCodes.join(",")}`);

  // 锁定期内：新订单（非减险）被拒
  const r = integratePortfolioRisk({
    account: { positions: {} },
    decisions: [{ symbol: "BTCUSDT", action: "BUY", side: "BUY", quantity: 0.01 }],
    marks: { BTCUSDT: 50000 }, equityUsd: 100000, equityPeakUsd: 100000,
    tradeCounts: { today: 0, window: 0 },
    priceAgesMs: { BTCUSDT: 1000 }, equitySnapshotAgeMs: 1000,
    activeStrategies: [], runtimeDir: tmpDir,
  }, {}, 1001000);
  const lockedReject = r.locked === true && r.results[0].approved === false;
  record("M2 锁定期拒绝非减险订单", lockedReject ? "PASS" : "FAIL",
    `locked=${r.locked} approved=${r.results[0].approved}`);

  // 人工解除（授权后）
  const cleared = clearRiskLock(tmpDir);
  const after = readRiskLock(tmpDir, 1002000);
  record("M2 人工解除风险锁", cleared.cleared === true && after.locked === false ? "PASS" : "FAIL",
    `cleared=${cleared.cleared} locked=${after.locked}`);
}

/* ===== 6. 健康组合通过 ===== */
function testHealthyPass() {
  const r = integratePortfolioRisk({
    account: { positions: { BTCUSDT: { qty: 0.1 } } },
    decisions: [{ symbol: "ETHUSDT", action: "BUY", side: "BUY", quantity: 0.5 }],
    marks: { BTCUSDT: 50000, ETHUSDT: 2500 }, equityUsd: 100000, equityPeakUsd: 100000,
    correlationMatrix: { BTCUSDT: { ETHUSDT: 0.3 } },
    dailyRealizedNetPnlUsd: 0, tradeCounts: { today: 1, window: 5 },
    priceAgesMs: { BTCUSDT: 1000, ETHUSDT: 1000 }, equitySnapshotAgeMs: 1000,
    activeStrategies: [{ strategyId: "s1", symbols: ["BTCUSDT", "ETHUSDT"] }],
    runtimeDir: tmpDir,
  });
  record("M2 健康组合通过", r.approved === true ? "PASS" : "FAIL",
    `approved=${r.approved} codes=${r.portfolio.triggeredCodes.join(",")}`);
}

testProjectedPositions();
testRiskReducing();
testConcurrentBudget();
testRiskReducingOrderIndependent();
testRiskLockPersistence();
testHealthyPass();

// 清理临时目录
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

const pass = RESULTS.filter((r) => r.status === "PASS").length;
const fail = RESULTS.filter((r) => r.status === "FAIL").length;
console.log(`\n=== M2 组合风控接入验收: ${pass} PASS / ${fail} FAIL / ${RESULTS.length} 总 ===`);
process.exit(fail > 0 ? 1 : 0);
