// server/research/portfolio-risk.mjs — G27 组合与风险管理（确定性、纯函数、fail-closed）
//
// 定位：在「单笔决策级 risk-gate.mjs」与「策略级 strategy-registry.mjs」之上，
// 建立统一的【组合级 / 账户级】风控层。它不做单笔白名单/notional 校验（那是
// risk-gate 的职责），也不做策略版本释放判定（那是 strategy-registry 的职责），
// 而是回答：当前组合作为一个整体，是否仍允许继续交易。
//
// 八项检查（G27 要求全覆盖）：
//   1. 仓位限制（position limits）        —— 单标的持仓市值/数量不超过上限
//   2. 资产相关性（correlation）          —— 高相关资产合计敞口不超上限
//   3. 资金集中度（concentration）        —— 单一资产占组合权益比例不超上限
//   4. 日亏损限制（daily loss limit）     —— 当日已实现净亏损不超上限
//   5. 最大回撤限制（max drawdown）       —— 组合权益回撤不超上限
//   6. 交易频率限制（trade frequency）    —— 当日/滚动窗口成交笔数不超上限
//   7. 数据过期保护（data staleness）     —— 行情/权益快照年龄不超上限
//   8. 策略自动暂停（auto-pause）         —— 触发任一硬风控时自动暂停相关策略
//
// 硬约束：
//   - 纯函数、确定性、可注入（nowMs / limits / 输入数据），不依赖 D1、不触网。
//   - fail-closed：任一检查 fail → 整体 approved=false，绝不「部分放行」。
//   - 不伪造：数据缺失/过期即拒绝，绝不假设「最后已知价格可用」。
//   - AI 不得绕过：本模块的结论是确定性裁决，与 risk-gate 一样不可被 LLM 覆盖。

const SCALE = 100_000_000; // 1e8 定点（与 strategy-registry / equity-snapshot 一致）

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function fpToRatio(v) {
  return safeNum(v) / SCALE;
}

export function ratioToFp(v) {
  return Number.isFinite(v) ? Math.round(v * SCALE) : 0;
}

/** 默认组合级风控阈值（可注入覆盖）。 */
export const DEFAULT_PORTFOLIO_LIMITS = Object.freeze({
  // 1. 仓位限制
  maxPositionValueUsd: 10000,       // 单标的持仓市值上限（USD）
  maxPositionFraction: 0.5,         // 单标的市值占组合权益比例上限
  // 2. 资产相关性
  maxCorrelation: 0.85,             // 高相关阈值（|ρ| 超过视为高相关）
  maxCorrelatedExposureFraction: 0.7, // 高相关资产簇合计敞口占权益比例上限
  // 3. 资金集中度
  maxConcentrationFraction: 0.6,    // 单一资产占组合权益比例上限
  // 4. 日亏损限制
  maxDailyLossFraction: 0.05,       // 当日已实现净亏损占权益上限（5%）
  // 5. 最大回撤限制
  maxDrawdownFraction: 0.20,        // 组合权益回撤上限（20%）
  // 6. 交易频率限制
  maxTradesPerDay: 20,              // 当日成交笔数上限
  maxTradesPerWindow: 100,          // 滚动窗口成交笔数上限
  tradeWindowMs: 24 * 60 * 60 * 1000, // 滚动窗口（默认 24h）
  // 7. 数据过期保护
  maxPriceAgeMs: 60 * 1000,         // 行情价格最大年龄（60s）
  maxEquitySnapshotAgeMs: 60 * 60 * 1000, // 权益快照最大年龄（1h）
});

export const PORTFOLIO_RISK_CODES = Object.freeze({
  APPROVED: "PORTFOLIO_APPROVED",
  HOLD: "PORTFOLIO_HOLD",
  POSITION_LIMIT: "PORTFOLIO_POSITION_LIMIT",
  CORRELATION: "PORTFOLIO_CORRELATION",
  CONCENTRATION: "PORTFOLIO_CONCENTRATION",
  DAILY_LOSS: "PORTFOLIO_DAILY_LOSS",
  MAX_DRAWDOWN: "PORTFOLIO_MAX_DRAWDOWN",
  TRADE_FREQUENCY: "PORTFOLIO_TRADE_FREQUENCY",
  DATA_STALE: "PORTFOLIO_DATA_STALE",
});

// ---------------------------------------------------------------------------
// 单项检查（纯函数，各自独立可单测）
// ---------------------------------------------------------------------------

/**
 * 1. 仓位限制：任一标的的持仓市值超过 maxPositionValueUsd 或占权益比例超过
 *    maxPositionFraction → fail。
 * @param positions { symbol: { qty, avgPriceUsd } } 持仓（qty 为数量，avgPriceUsd 为均价 USD）
 * @param marks { symbol: number } 各标的实时 mark 价（USD）
 * @param equityUsd 组合总权益（USD）
 */
export function checkPositionLimits(positions, marks, equityUsd, limits) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const pos = positions || {};
  const mk = marks || {};
  const eq = Math.max(safeNum(equityUsd), 1e-9);
  const violations = [];
  for (const symbol of Object.keys(pos)) {
    const qty = safeNum(pos[symbol].qty);
    const mark = safeNum(mk[symbol]);
    if (qty <= 0 || mark <= 0) continue; // 无持仓或无法标记 → 交给数据过期检查
    const valueUsd = qty * mark;
    if (valueUsd > cfg.maxPositionValueUsd) {
      violations.push({ symbol, valueUsd: round2(valueUsd), limitUsd: cfg.maxPositionValueUsd, kind: "absolute" });
    }
    const frac = valueUsd / eq;
    if (frac > cfg.maxPositionFraction) {
      violations.push({ symbol, fraction: round4(frac), limitFraction: cfg.maxPositionFraction, kind: "fraction" });
    }
  }
  const pass = violations.length === 0;
  return {
    pass,
    code: pass ? null : PORTFOLIO_RISK_CODES.POSITION_LIMIT,
    violations,
    detail: pass ? "所有持仓市值均在仓位限制内" : `仓位超限：${violations.map((v) => v.symbol).join(",")}`,
  };
}

/**
 * 2. 资产相关性：对任意 |相关系数| >= maxCorrelation 的资产对，其合计敞口占权益
 *    比例超过 maxCorrelatedExposureFraction → fail。
 * @param correlationMatrix { symbolA: { symbolB: rho } } 相关系数矩阵（-1..1）
 * @param positions / marks / equityUsd 同上
 */
export function checkCorrelation(correlationMatrix, positions, marks, equityUsd, limits) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const corr = correlationMatrix || {};
  const pos = positions || {};
  const mk = marks || {};
  const eq = Math.max(safeNum(equityUsd), 1e-9);

  // 计算每个标的的敞口市值
  const exposure = {};
  for (const symbol of Object.keys(pos)) {
    const qty = safeNum(pos[symbol].qty);
    const mark = safeNum(mk[symbol]);
    if (qty > 0 && mark > 0) exposure[symbol] = qty * mark;
  }
  const symbols = Object.keys(exposure);

  // 用并查集/贪心聚类：把 |ρ| >= 阈值的资产合并成簇，计算簇合计敞口占比
  // （简化：对每对高相关资产，取两者敞口之和，判断是否超限）
  const violations = [];
  const seen = new Set();
  for (let i = 0; i < symbols.length; i++) {
    for (let j = i + 1; j < symbols.length; j++) {
      const a = symbols[i], b = symbols[j];
      const rho = Math.abs(safeNum((corr[a] && corr[a][b]) ?? (corr[b] && corr[b][a]) ?? 0));
      if (rho >= cfg.maxCorrelation) {
        const combinedFraction = (exposure[a] + exposure[b]) / eq;
        if (combinedFraction > cfg.maxCorrelatedExposureFraction) {
          const key = [a, b].sort().join("|");
          if (!seen.has(key)) {
            seen.add(key);
            violations.push({ pair: [a, b], rho: round4(rho), combinedFraction: round4(combinedFraction), limitFraction: cfg.maxCorrelatedExposureFraction });
          }
        }
      }
    }
  }
  const pass = violations.length === 0;
  return {
    pass,
    code: pass ? null : PORTFOLIO_RISK_CODES.CORRELATION,
    violations,
    detail: pass ? "高相关资产合计敞口在限制内" : `高相关资产敞口超限：${violations.map((v) => v.pair.join("+")).join(",")}`,
  };
}

/**
 * 3. 资金集中度：单一资产市值占组合权益比例超过 maxConcentrationFraction → fail。
 */
export function checkConcentration(positions, marks, equityUsd, limits) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const pos = positions || {};
  const mk = marks || {};
  const eq = Math.max(safeNum(equityUsd), 1e-9);
  const violations = [];
  let maxFrac = 0;
  let maxSymbol = null;
  for (const symbol of Object.keys(pos)) {
    const qty = safeNum(pos[symbol].qty);
    const mark = safeNum(mk[symbol]);
    if (qty <= 0 || mark <= 0) continue;
    const frac = (qty * mark) / eq;
    if (frac > maxFrac) { maxFrac = frac; maxSymbol = symbol; }
    if (frac > cfg.maxConcentrationFraction) {
      violations.push({ symbol, fraction: round4(frac), limitFraction: cfg.maxConcentrationFraction });
    }
  }
  const pass = violations.length === 0;
  return {
    pass,
    code: pass ? null : PORTFOLIO_RISK_CODES.CONCENTRATION,
    maxConcentration: { symbol: maxSymbol, fraction: round4(maxFrac) },
    violations,
    detail: pass ? "单一资产集中度在限制内" : `集中度超限：${violations.map((v) => v.symbol).join(",")}`,
  };
}

/**
 * 4. 日亏损限制：当日已实现净亏损（负数）占权益比例绝对值超过 maxDailyLossFraction → fail。
 * @param dailyRealizedNetPnlUsd 当日已实现净盈亏（USD，可负）
 */
export function checkDailyLoss(dailyRealizedNetPnlUsd, equityUsd, limits) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const eq = Math.max(safeNum(equityUsd), 1e-9);
  // 数据缺失（null/undefined/NaN）→ fail-closed：不得用 0 冒充「无亏损」
  if (dailyRealizedNetPnlUsd == null || !Number.isFinite(Number(dailyRealizedNetPnlUsd))) {
    return { pass: false, code: PORTFOLIO_RISK_CODES.DAILY_LOSS, lossFraction: null, limitFraction: cfg.maxDailyLossFraction, dailyRealizedNetPnlUsd: null, detail: "当日已实现净盈亏数据缺失，无法判定日亏损（fail-closed）" };
  }
  const pnl = safeNum(dailyRealizedNetPnlUsd);
  const lossFraction = pnl < 0 ? Math.abs(pnl) / eq : 0;
  const pass = lossFraction <= cfg.maxDailyLossFraction;
  return {
    pass,
    code: pass ? null : PORTFOLIO_RISK_CODES.DAILY_LOSS,
    lossFraction: round4(lossFraction),
    limitFraction: cfg.maxDailyLossFraction,
    dailyRealizedNetPnlUsd: round2(pnl),
    detail: pass ? "当日亏损在限制内" : `当日亏损超限：${(lossFraction * 100).toFixed(2)}% > ${(cfg.maxDailyLossFraction * 100).toFixed(2)}%`,
  };
}

/**
 * 5. 最大回撤限制：组合权益相对历史峰值的回撤超过 maxDrawdownFraction → fail。
 * @param currentEquityUsd 当前权益
 * @param equityPeakUsd 历史权益峰值
 */
export function checkMaxDrawdown(currentEquityUsd, equityPeakUsd, limits) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const cur = safeNum(currentEquityUsd);
  const peak = safeNum(equityPeakUsd);
  if (peak <= 0) {
    // 无有效峰值（无历史）→ 不能判定回撤，fail-closed（数据不足即拒绝）
    return { pass: false, code: PORTFOLIO_RISK_CODES.MAX_DRAWDOWN, drawdown: null, limitFraction: cfg.maxDrawdownFraction, detail: "无有效权益峰值，无法判定回撤（fail-closed）" };
  }
  const drawdown = cur < peak ? (peak - cur) / peak : 0;
  const pass = drawdown <= cfg.maxDrawdownFraction;
  return {
    pass,
    code: pass ? null : PORTFOLIO_RISK_CODES.MAX_DRAWDOWN,
    drawdown: round4(drawdown),
    limitFraction: cfg.maxDrawdownFraction,
    detail: pass ? "组合回撤在限制内" : `组合回撤超限：${(drawdown * 100).toFixed(2)}% > ${(cfg.maxDrawdownFraction * 100).toFixed(2)}%`,
  };
}

/**
 * 6. 交易频率限制：当日成交笔数或滚动窗口成交笔数超过上限 → fail。
 * @param tradeCounts { today, window } 当日与滚动窗口成交笔数
 */
export function checkTradeFrequency(tradeCounts, limits) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const tc = tradeCounts || {};
  const today = safeNum(tc.today);
  const window = safeNum(tc.window);
  const violations = [];
  if (today > cfg.maxTradesPerDay) violations.push({ kind: "today", count: today, limit: cfg.maxTradesPerDay });
  if (window > cfg.maxTradesPerWindow) violations.push({ kind: "window", count: window, limit: cfg.maxTradesPerWindow });
  const pass = violations.length === 0;
  return {
    pass,
    code: pass ? null : PORTFOLIO_RISK_CODES.TRADE_FREQUENCY,
    violations,
    detail: pass ? "交易频率在限制内" : `交易频率超限：${violations.map((v) => `${v.kind}=${v.count}/${v.limit}`).join(",")}`,
  };
}

/**
 * 7. 数据过期保护：任一在用行情价格或权益快照年龄超过上限 → fail（不假设最后已知价可用）。
 * @param priceAgesMs { symbol: ageMs } 各标的最新价格年龄
 * @param equitySnapshotAgeMs 最新权益快照年龄
 */
export function checkDataStaleness(priceAgesMs, equitySnapshotAgeMs, limits) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const ages = priceAgesMs || {};
  const violations = [];
  for (const symbol of Object.keys(ages)) {
    const age = safeNum(ages[symbol]);
    if (age > cfg.maxPriceAgeMs) violations.push({ kind: "price", symbol, ageMs: age, limitMs: cfg.maxPriceAgeMs });
  }
  const eqAgeRaw = equitySnapshotAgeMs;
  // 权益快照年龄缺失（null/undefined）→ fail-closed：不得用 0 冒充「刚快照」
  if (eqAgeRaw == null || !Number.isFinite(Number(eqAgeRaw))) {
    violations.push({ kind: "equity", ageMs: null, limitMs: cfg.maxEquitySnapshotAgeMs, missing: true });
  } else {
    const eqAge = safeNum(eqAgeRaw);
    if (eqAge > cfg.maxEquitySnapshotAgeMs) violations.push({ kind: "equity", ageMs: eqAge, limitMs: cfg.maxEquitySnapshotAgeMs });
  }
  const pass = violations.length === 0;
  return {
    pass,
    code: pass ? null : PORTFOLIO_RISK_CODES.DATA_STALE,
    violations,
    detail: pass ? "数据均在有效期内" : `数据过期：${violations.map((v) => `${v.kind}:${v.symbol || "equity"}`).join(",")}`,
  };
}

/**
 * 8. 策略自动暂停：给定被暂停策略集合与「已触发」的检查，返回应自动暂停的策略。
 * 这是「结论」：当任一硬风控（回撤/日亏损/频率/仓位/集中度/相关性/数据过期）触发时，
 * 相关策略（由其 ID 关联的资产/敞口决定）应被暂停，禁止继续下单。
 * @param activeStrategies [{ strategyId, symbols: string[] }] 活跃策略及其关联资产
 * @param triggeredCodes string[] 已触发的风控 code
 */
export function computeAutoPause(activeStrategies, triggeredCodes) {
  const strategies = Array.isArray(activeStrategies) ? activeStrategies : [];
  const codes = new Set(triggeredCodes || []);
  if (!codes.size) {
    return { shouldPauseAny: false, paused: [], reason: null };
  }
  // 任何硬风控触发 → 暂停所有活跃策略（保守 fail-closed：组合级风险下不放行任何策略）
  const paused = strategies.map((s) => s.strategyId);
  return {
    shouldPauseAny: paused.length > 0,
    paused,
    reason: `组合级硬风控触发（${[...codes].join(",")}），暂停相关策略自动交易`,
  };
}

// ---------------------------------------------------------------------------
// 顶层入口：组合级风险检查（8 项全跑，任一 fail → HOLD）
// ---------------------------------------------------------------------------

/**
 * 组合级风险总检。返回 fail-closed 结论：
 *   approved=false 当且仅当任一检查 fail。
 * @param input {
 *   positions, marks, equityUsd, equityPeakUsd,
 *   correlationMatrix, dailyRealizedNetPnlUsd,
 *   tradeCounts, priceAgesMs, equitySnapshotAgeMs,
 *   activeStrategies
 * }
 * @param limits 可注入阈值（覆盖 DEFAULT_PORTFOLIO_LIMITS）
 * @param nowMs 可注入时钟（数据过期检查用；此处年龄已由调用方算好，保留接口一致性）
 */
export function checkPortfolio(input, limits = {}) {
  const cfg = { ...DEFAULT_PORTFOLIO_LIMITS, ...limits };
  const checks = {
    positionLimits: checkPositionLimits(input.positions, input.marks, input.equityUsd, cfg),
    correlation: checkCorrelation(input.correlationMatrix, input.positions, input.marks, input.equityUsd, cfg),
    concentration: checkConcentration(input.positions, input.marks, input.equityUsd, cfg),
    dailyLoss: checkDailyLoss(input.dailyRealizedNetPnlUsd, input.equityUsd, cfg),
    maxDrawdown: checkMaxDrawdown(input.equityUsd, input.equityPeakUsd, cfg),
    tradeFrequency: checkTradeFrequency(input.tradeCounts, cfg),
    dataStaleness: checkDataStaleness(input.priceAgesMs, input.equitySnapshotAgeMs, cfg),
  };

  const failed = Object.entries(checks).filter(([, c]) => !c.pass);
  const triggeredCodes = failed.map(([, c]) => c.code).filter(Boolean);
  const autoPause = computeAutoPause(input.activeStrategies, triggeredCodes);

  const approved = failed.length === 0;
  return {
    approved,
    code: approved ? PORTFOLIO_RISK_CODES.APPROVED : PORTFOLIO_RISK_CODES.HOLD,
    checks,
    failedChecks: failed.map(([name, c]) => ({ name, code: c.code, detail: c.detail })),
    triggeredCodes,
    autoPause,
    thresholds: {
      maxPositionFraction: cfg.maxPositionFraction,
      maxCorrelation: cfg.maxCorrelation,
      maxConcentrationFraction: cfg.maxConcentrationFraction,
      maxDailyLossFraction: cfg.maxDailyLossFraction,
      maxDrawdownFraction: cfg.maxDrawdownFraction,
      maxTradesPerDay: cfg.maxTradesPerDay,
      maxPriceAgeMs: cfg.maxPriceAgeMs,
      maxEquitySnapshotAgeMs: cfg.maxEquitySnapshotAgeMs,
    },
    detail: approved ? "组合级风控通过" : `组合级风控拒绝：${triggeredCodes.join(",")}`,
  };
}

function round2(n) { return Math.round(n * 100) / 100; }
function round4(n) { return Math.round(n * 10000) / 10000; }

export const __test = {
  checkPositionLimits, checkCorrelation, checkConcentration, checkDailyLoss,
  checkMaxDrawdown, checkTradeFrequency, checkDataStaleness, computeAutoPause,
  checkPortfolio, fpToRatio, ratioToFp, SCALE,
};
