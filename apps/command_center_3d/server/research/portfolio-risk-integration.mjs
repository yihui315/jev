// server/research/portfolio-risk-integration.mjs — M2 组合风控接入 Autopilot 执行链路
//
// 定位：把 G27 的 checkPortfolio（纯函数）接入 autopilot 的「决策 → 组合风控 →
// 单笔风控 → 撮合」链路，补齐 M2 执行令要求的组合级强制能力：
//
//   1. 组合风险用【预计成交后仓位】（当前持仓 + 本批决策增量），而非仅当前持仓。
//   2. 并发订单风险预算预留：本批多个订单同时占用风险预算时，累计校验，
//      任一订单使组合超限即拒绝（不逐笔放行导致批量超限）。
//   3. 风险减少型订单（平仓/减仓）独立处理：减仓/平仓订单即使在其他维度超限，
//      只要不扩大敞口即允许（降低风险的方向不受「扩大风险」类限制阻断）。
//   4. 持久化风险锁定状态：熔断状态写入 runtime 文件，进程重启不自动解除。
//
// 硬约束（与 G27 一致）：
//   - 纯函数部分确定性、可注入；状态部分仅读写本地 runtime JSON 文件。
//   - fail-closed：任一组合级检查 fail → 整体拒绝，绝不「部分放行」。
//   - 不伪造：数据缺失/过期即拒绝，绝不假设「最后已知价格可用」。
//   - 本模块结论是确定性裁决，与 risk-gate 一样不可被 LLM 覆盖。

import fs from "node:fs";
import path from "node:path";
import { checkPortfolio, PORTFOLIO_RISK_CODES, DEFAULT_PORTFOLIO_LIMITS } from "./portfolio-risk.mjs";

// ---------------------------------------------------------------------------
// 风险锁定状态（持久化，重启不自动解除熔断）
// ---------------------------------------------------------------------------
const LOCK_FILE = "portfolio-risk-lock.json";
const LOCK_TTL_MS = 24 * 60 * 60 * 1000; // 锁默认保留 24h；由人工解除或 TTL 过期

function defaultLockState() {
  return { locked: false, reason: null, triggeredCodes: [], lockedAtMs: null, expiresAtMs: null };
}

/**
 * 读取风险锁定状态（无文件 → 未锁定）。
 * @param runtimeDir 运行时目录（写入 lock 文件）
 */
export function readRiskLock(runtimeDir, nowMs = Date.now()) {
  const p = path.join(runtimeDir, LOCK_FILE);
  let state;
  try {
    state = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return { ...defaultLockState(), file: p };
  }
  // TTL 过期 → 视为未锁定（但仍保留原因供审计；真正解除需人工或过期）
  if (state.locked && state.expiresAtMs && nowMs >= state.expiresAtMs) {
    return { ...state, locked: false, expiredAtMs: state.expiresAtMs, file: p };
  }
  return { ...state, file: p };
}

/**
 * 写入风险锁定状态（熔断触发时调用）。
 * @param runtimeDir 运行时目录
 * @param triggeredCodes 触发的风控 code 列表
 * @param reason 熔断原因
 * @param nowMs 当前时间
 */
export function writeRiskLock(runtimeDir, triggeredCodes, reason, nowMs = Date.now()) {
  const p = path.join(runtimeDir, LOCK_FILE);
  const state = {
    locked: true,
    reason,
    triggeredCodes,
    lockedAtMs: nowMs,
    expiresAtMs: nowMs + LOCK_TTL_MS,
  };
  fs.mkdirSync(runtimeDir, { recursive: true });
  // 原子写入：临时文件 + rename，避免崩溃留下半截锁文件
  const tmp = p + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, p);
  return state;
}

/**
 * 人工解除风险锁定（供运营授权后调用；非自动解除）。
 * @param runtimeDir 运行时目录
 */
export function clearRiskLock(runtimeDir) {
  const p = path.join(runtimeDir, LOCK_FILE);
  try { fs.unlinkSync(p); return { cleared: true }; }
  catch { return { cleared: false }; }
}

// ---------------------------------------------------------------------------
// 预计成交后仓位（当前持仓 + 本批决策增量）
// ---------------------------------------------------------------------------

/**
 * 根据当前持仓 + 本批决策，计算「预计成交后」的持仓。
 * 减仓/平仓（SELL）减少数量；加仓（BUY）增加数量。
 * @param positions 当前持仓 { symbol: { qty, avgPriceUsd } }
 * @param decisions 本批决策 [{ symbol, action, side, quantity }]
 * @returns { symbol: { qty, avgPriceUsd } }
 */
export function projectedPositions(positions, decisions) {
  const pos = {};
  for (const [sym, p] of Object.entries(positions || {})) {
    pos[sym] = { qty: Number(p.qty) || 0, avgPriceUsd: Number(p.avgPriceUsd) || 0 };
  }
  for (const d of decisions || []) {
    if (!d || d.action === "HOLD" || !d.side || d.quantity == null) continue;
    const sym = d.symbol;
    const cur = pos[sym] || { qty: 0, avgPriceUsd: 0 };
    const qty = Number(d.quantity) || 0;
    if (d.side === "BUY") {
      cur.qty += qty;
    } else if (d.side === "SELL") {
      cur.qty = Math.max(0, cur.qty - qty);
    }
    pos[sym] = cur;
  }
  // 清理数量归零的持仓
  for (const sym of Object.keys(pos)) {
    if (pos[sym].qty <= 0) delete pos[sym];
  }
  return pos;
}

/**
 * 判断某决策是否为「风险减少型订单」（平仓/减仓，降低敞口）。
 * @param d 决策
 * @param positions 当前持仓
 */
export function isRiskReducingOrder(d, positions) {
  if (!d || d.action !== "SELL") return false;
  const cur = (positions && positions[d.symbol] && Number(positions[d.symbol].qty)) || 0;
  const qty = Number(d.quantity) || 0;
  return qty <= cur; // 卖出量不超过当前持仓 → 纯减仓/平仓，不扩大敞口
}

// ---------------------------------------------------------------------------
// 组合级风控集成入口（供 autopilot tick 调用）
// ---------------------------------------------------------------------------

/**
 * 组合级风控裁决。对「预计成交后仓位」跑 checkPortfolio，并处理：
 *   - 风险减少型订单独立处理：SELL 减仓即使触发仓位/集中度类限制，只要不扩大敞口即允许。
 *   - 并发风险预算：整批决策的预计仓位一起校验，避免批量超限。
 *   - 风险锁定：已锁定 → 直接拒绝全部非减险订单。
 *
 * @param ctx {
 *   account,               // { cash, positions }
 *   decisions,             // 本批决策
 *   marks,                 // { symbol: priceUsd } 实时 mark
 *   equityUsd,             // 当前权益
 *   equityPeakUsd,         // 历史权益峰值
 *   correlationMatrix,     // 相关系数矩阵
 *   dailyRealizedNetPnlUsd,
 *   tradeCounts,           // { today, window }
 *   priceAgesMs,           // { symbol: ageMs }
 *   equitySnapshotAgeMs,
 *   activeStrategies,      // [{ strategyId, symbols }]
 *   runtimeDir,            // 运行时目录（持久化风险锁）
 * }
 * @param limits 可注入阈值
 * @param nowMs 可注入时钟
 */
export function integratePortfolioRisk(ctx, limits = {}, nowMs = Date.now()) {
  const runtimeDir = ctx.runtimeDir;
  const decisions = ctx.decisions || [];
  const positions = ctx.account?.positions || {};

  // 0. 风险锁检查：已锁定 → 拒绝全部非减险订单（fail-closed 持久化）
  const lock = runtimeDir ? readRiskLock(runtimeDir, nowMs) : { locked: false };
  if (lock.locked) {
    const results = decisions.map((d) => ({
      symbol: d.symbol, action: d.action, side: d.side, quantity: d.quantity, approved: false,
      code: "PORTFOLIO_LOCKED",
      reason: `组合风险熔断锁定中（${lock.triggeredCodes?.join(",") || "unknown"}），拒绝下单`,
      riskReducing: isRiskReducingOrder(d, positions),
    }));
    // 减险订单在锁定期也允许（平仓降险不受熔断阻断）——但需明确标记
    const finalResults = results.map((r) => ({
      ...r,
      approved: r.riskReducing ? true : r.approved,
      code: r.riskReducing ? "PORTFOLIO_APPROVED_RISK_REDUCING" : r.code,
      reason: r.riskReducing ? "锁定期内允许风险减少型订单（平仓降险）" : r.reason,
    }));
    return { approved: false, locked: true, lock, results: finalResults };
  }

  // 1. 预计成交后仓位
  const projected = projectedPositions(positions, decisions);

  // 2. 组合级风控（对预计仓位）
  // 数据诚实性（M2 修复）：equityPeakUsd / dailyRealizedNetPnlUsd / equitySnapshotAgeMs
  // 三个字段的 null 必须【诚实传递】，绝不 `?? 0` 回填成 0：
  //   - equityPeakUsd=null → checkMaxDrawdown fail-closed（无历史峰值不得冒充 0）
  //   - dailyRealizedNetPnlUsd=null → checkDailyLoss fail-closed（无日盈亏不得冒充 0 亏损）
  //   - equitySnapshotAgeMs=null → checkDataStaleness fail-closed（无快照年龄不得冒充 0=刚快照）
  // 用 `?? 0` 会把「缺失」变成「0」，绕过 fail-closed，等于把缺失数据伪装成安全状态。
  const input = {
    positions: projected,
    marks: ctx.marks || {},
    equityUsd: ctx.equityUsd ?? 0,
    equityPeakUsd: ctx.equityPeakUsd ?? null,
    correlationMatrix: ctx.correlationMatrix || {},
    dailyRealizedNetPnlUsd: ctx.dailyRealizedNetPnlUsd ?? null,
    tradeCounts: ctx.tradeCounts || {},
    priceAgesMs: ctx.priceAgesMs || {},
    equitySnapshotAgeMs: ctx.equitySnapshotAgeMs ?? null,
    activeStrategies: ctx.activeStrategies || [],
  };
  const portfolio = checkPortfolio(input, limits);

  // 3. 熔断持久化：组合级硬风控触发 → 写风险锁（仅当非空触发码）
  if (!portfolio.approved && portfolio.triggeredCodes.length && runtimeDir) {
    writeRiskLock(runtimeDir, portfolio.triggeredCodes, portfolio.detail, nowMs);
  }

  // 4. 逐决策裁决：组合级 fail 时，减险订单仍允许，加险/中性订单拒绝。
  // 关键：results 必须携带 side 和 quantity（与 decisions 的标识一致），否则
  // 下游（autopilot）用 `${symbol}|${action}|${side}|${quantity}` 做批准表 key 时
  // 永远匹配不上，组合级拒绝会被 fallback 成 true 绕过（M2 已实测的 bug）。
  const results = decisions.map((d) => {
    if (portfolio.approved) {
      return { symbol: d.symbol, action: d.action, side: d.side, quantity: d.quantity, approved: true, code: "PORTFOLIO_APPROVED", reason: "组合级风控通过" };
    }
    const reducing = isRiskReducingOrder(d, positions);
    return {
      symbol: d.symbol, action: d.action, side: d.side, quantity: d.quantity,
      approved: reducing, // 仅减险订单放行
      code: reducing ? "PORTFOLIO_APPROVED_RISK_REDUCING" : "PORTFOLIO_HOLD",
      reason: reducing
        ? "组合级风控触发，但风险减少型订单（平仓降险）允许"
        : `组合级风控拒绝：${portfolio.triggeredCodes.join(",")}`,
    };
  });

  return {
    approved: portfolio.approved,
    locked: false,
    portfolio,
    projectedPositions: projected,
    results,
  };
}

export const __test = {
  projectedPositions, isRiskReducingOrder, readRiskLock, writeRiskLock,
  clearRiskLock, integratePortfolioRisk, defaultLockState, LOCK_TTL_MS,
};
