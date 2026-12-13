// M2 数据诚实性测试：验证「缺失数据不得用 0 或当前权益冒充历史基准」
// 覆盖执行令第 3 节 M2 核心断言：equityPeak/dailyPnl/equitySnapshotAge 缺失时
// 必须 fail-closed，而非虚通过。

import { checkDailyLoss, checkMaxDrawdown, checkDataStaleness, checkPortfolio } from "../server/research/portfolio-risk.mjs";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail}`); }
}

console.log("=== M2 数据诚实性验收 ===");

// 1. 日亏损数据缺失（null）→ fail-closed，不得用 0 冒充无亏损
{
  const r = checkDailyLoss(null, 10000, {});
  check("日亏损 null → fail-closed", r.pass === false && r.code === "PORTFOLIO_DAILY_LOSS", JSON.stringify(r));
  const r2 = checkDailyLoss(undefined, 10000, {});
  check("日亏损 undefined → fail-closed", r2.pass === false, JSON.stringify(r2));
}

// 2. 权益峰值缺失（null/0）→ fail-closed，不得用当前权益冒充
{
  const r = checkMaxDrawdown(10000, null, {});
  check("回撤峰值 null → fail-closed", r.pass === false && r.code === "PORTFOLIO_MAX_DRAWDOWN", JSON.stringify(r));
  const r2 = checkMaxDrawdown(10000, 0, {});
  check("回撤峰值 0 → fail-closed", r2.pass === false, JSON.stringify(r2));
}

// 3. 权益快照年龄缺失（null）→ fail-closed，不得用 0 冒充刚快照
{
  const r = checkDataStaleness({}, null, {});
  check("权益快照年龄 null → fail-closed", r.pass === false && r.code === "PORTFOLIO_DATA_STALE", JSON.stringify(r));
}

// 4. 组合级：缺失历史基准时整体 fail-closed（不虚通过）
{
  const input = {
    positions: {}, marks: {}, equityUsd: 10000,
    equityPeakUsd: null,              // 历史峰值缺失
    dailyRealizedNetPnlUsd: null,     // 日盈亏缺失
    correlationMatrix: {},
    tradeCounts: { today: 0, window: 0 },
    priceAgesMs: {},                  // 无持仓无行情
    equitySnapshotAgeMs: null,        // 权益快照缺失
    activeStrategies: [],
  };
  const r = checkPortfolio(input, {});
  const failedCodes = r.triggeredCodes;
  check("组合级：缺失历史基准 → fail-closed", r.approved === false, `codes=${failedCodes.join(",")}`);
  check("触发码含 MAX_DRAWDOWN", failedCodes.includes("PORTFOLIO_MAX_DRAWDOWN"));
  check("触发码含 DAILY_LOSS", failedCodes.includes("PORTFOLIO_DAILY_LOSS"));
  check("触发码含 DATA_STALE", failedCodes.includes("PORTFOLIO_DATA_STALE"));
}

// 5. 有真实数据时正常通过（不误伤）
{
  const input = {
    positions: {}, marks: {}, equityUsd: 10000,
    equityPeakUsd: 10000,             // 真实峰值
    dailyRealizedNetPnlUsd: 0,        // 真实日盈亏=0（有数据）
    correlationMatrix: {},
    tradeCounts: { today: 0, window: 0 },
    priceAgesMs: {},
    equitySnapshotAgeMs: 1000,        // 1 秒前快照（有效）
    activeStrategies: [],
  };
  const r = checkPortfolio(input, {});
  check("有真实数据 → 通过", r.approved === true, JSON.stringify(r.triggeredCodes));
}

console.log(`\n=== M2 数据诚实性验收: ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
