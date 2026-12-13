// server/autopilot.mjs — 100% 自主运行中枢（纸面全闭环）
//
// 定位：一个纯 Node 常驻进程（零新依赖，仅 node: 内置 + 复用既有 risk-gate.mjs），
// 在合规边界内把「行情采集 → 策略决策 → 风控闸 → 纸面下单 → 账本读取 → 每日复盘 →
// 看门狗心跳」串成一条无需人工干预的闭环。
//
// 硬约束（不可绕过）：
//   1. FAIL-CLOSED：默认 JEV_AUTOPILOT_MODE=OFF，不显式置 PAPER 则不启动。
//   2. 只走 PAPER（server-authoritative-paper），绝不发真实交易所订单。
//   3. 绝不触碰真实资金 / 付费 / 权限扩大 / 生产发布 —— 这些仍需人工独立授权。
//   4. 风控闸（risk-gate.mjs 的 riskCheck）是唯一 BINDING 权威；策略只是 untrusted input，
//      绝不读取 decision.confidence 做放行判断。
//   5. 策略为确定性规则（非 LLM），产出标准 decision 对象；无真实行情 → 产出 HOLD，不伪造。
//
// 端口：4793（健康检查 /health + 指标 /metrics + 手动 tick /tick）。
// 心跳：写 server/runtime/autopilot-heartbeat.json，供 service-manager watchdog 检测。

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { riskCheck, RISK_ALLOWED_SYMBOLS, RISK_CODES } from "./ai/risk-gate.mjs";
import { validateStrategyManifest } from "./strategy-gate.mjs";
import { verifySchemaVersion } from "./engine/_lib/schema-version.mjs";
import { integratePortfolioRisk, readRiskLock } from "./research/portfolio-risk-integration.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// 配置（全部环境变量驱动，安全默认值）
// ---------------------------------------------------------------------------
const MODE = (process.env.JEV_AUTOPILOT_MODE || "OFF").toUpperCase(); // OFF | PAPER
const JEV_BACKEND = process.env.JEV_BACKEND || "http://127.0.0.1:4791";
const TICK_INTERVAL_MS = Number(process.env.AUTOPILOT_TICK_MS || 60000); // 默认 60s 一个 tick
const PORT = Number(process.env.AUTOPILOT_PORT || 4793);
const RUNTIME_DIR = path.join(__dirname, "runtime");
const LEDGER_DIR = path.join(RUNTIME_DIR, "autopilot-ledger");
const HEARTBEAT_PATH = path.join(RUNTIME_DIR, "autopilot-heartbeat.json");

// 策略参数（确定性均值回归）
const STRATEGY_ID = "autopilot-mean-reversion-v1";
const LOOKBACK_MIN = 60;          // 回看 klines 根数
const ENTRY_ZSCORE = 1.5;         // 价格偏离 z 阈值
const EXIT_ZSCORE = 0.2;          // 平仓 z 阈值
const MAX_POSITION_SYMBOLS = 2;   // 最多同时持仓标的数
const ORDER_QUANTITY = 0.001;     // 每笔固定数量（BTC/ETH 的小数单位，notional 需 ≥ $5）
const MIN_NOTIONAL_USD = 5;       // 风控下限（与 risk-gate 默认一致）

// 服务版本（G23：服务版本核验）
const SERVICE_VERSION = "jev-autopilot/1.0.0";
// 期望的账本 schema 版本（paper 引擎迁移版本，供启动时核验）
const EXPECTED_SCHEMA_VERSION = 3;

// ---------------------------------------------------------------------------
// 策略硬门禁（G21-P3 → G22-1 升级）：从「布尔环境变量放行」升级为「证据清单校验」。
//
// G22-1 硬约束：策略准入【绝不】仅凭环境变量 JEV_STRATEGY_VALIDATED=1 放行。
// 一个策略只有在 server/runtime/strategy-validation.json 登记了真实回测 + 样本外 +
// PAPER Gate 证据，且证据文件存在、内容 SHA256 与登记值一致、策略/数据版本齐全时，
// 才判定为「已验证」。否则一律 HOLD（fail-closed），绝不自动下单。
//
// 当前均值回归策略【未经历史回测 / 未经样本外验证】，清单不存在 → HOLD-only。
// 本实现【绝不】把均值回归描述为"已验证盈利策略"。
// ---------------------------------------------------------------------------
const _gate = validateStrategyManifest();
const STRATEGY_VALIDATED = _gate.validated;
const STRATEGY_VALIDATION_NOTE = STRATEGY_VALIDATED
  ? `strategy validated (evidence manifest: ${_gate.manifest.strategyId}@${_gate.manifest.strategyVersion}, data ${_gate.manifest.dataVersion})`
  : `strategy NOT validated (${_gate.problems[0] || "no evidence manifest"}) → HOLD-only per G22-1 evidence gate`;

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------
function nowIso() { return new Date().toISOString(); }
function dayKey(d = new Date()) { return d.toISOString().slice(0, 10); }
function sha256(s) { return crypto.createHash("sha256").update(String(s), "utf8").digest("hex"); }
function round2(n) { return Math.round(n * 100) / 100; }

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }

function log(level, msg, extra = {}) {
  const line = { ts: nowIso(), level, msg, ...extra };
  console.log(JSON.stringify(line));
  return line;
}

function writeHeartbeat(meta = {}) {
  ensureDir(RUNTIME_DIR);
  let prev = null;
  try {
    prev = fs.existsSync(HEARTBEAT_PATH)
      ? JSON.parse(fs.readFileSync(HEARTBEAT_PATH, "utf8")) : null;
  } catch {
    prev = null; // 心跳文件损坏 → 从 seq 1 重新开始，不阻塞主流程
  }
  const seq = prev && typeof prev.seq === "number" ? prev.seq + 1 : 1;
  const hb = { lastBeatMs: Date.now(), seq, mode: MODE, ...meta };
  // G23：原子写入——先写临时文件再 rename，避免崩溃时留下半截心跳文件，
  // 让 watchdog 读到的是「完整的上一次心跳」或「完整的新心跳」，绝不读到半截。
  const tmp = HEARTBEAT_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(hb, null, 2));
  fs.renameSync(tmp, HEARTBEAT_PATH);
  return hb;
}

// JSONL 账本（append-only）
function appendRecord(type, payload) {
  ensureDir(LEDGER_DIR);
  const file = path.join(LEDGER_DIR, `${dayKey()}.jsonl`);
  const rec = { ts: nowIso(), type, ...payload };
  fs.appendFileSync(file, JSON.stringify(rec) + "\n");
  return rec;
}

// ---------------------------------------------------------------------------
// JEV 后端真实链路（行情 / 账户 / 下单）
// ---------------------------------------------------------------------------
let sessionCookie = null;

async function ensureSession() {
  if (sessionCookie) return sessionCookie;
  const res = await fetch(`${JEV_BACKEND}/api/jev/paper/session`, { method: "POST" });
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const cookie = setCookies[0] ? setCookies[0].split(";")[0] : null;
  if (cookie) sessionCookie = cookie;
  return cookie;
}

async function jevFetch(pathname, opts = {}) {
  await ensureSession();
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (sessionCookie) headers.Cookie = sessionCookie;
  // G21-P3：所有上游请求加超时 + 取消（AbortController）
  const timeoutMs = opts.timeoutMs || 10000;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${JEV_BACKEND}${pathname}`, { ...opts, headers, signal: ac.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    return { status: res.status, json, text };
  } catch (e) {
    if (ac.signal.aborted) {
      return { status: 0, json: null, text: "", error: `upstream timeout after ${timeoutMs}ms`, timedOut: true };
    }
    return { status: 0, json: null, text: "", error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

// 真实行情：ticker（多标的 24hr）
async function fetchTickers(symbols) {
  const symbolsJson = encodeURIComponent(JSON.stringify(symbols));
  const r = await jevFetch(`/api/jev/market/ticker?symbols=${symbolsJson}`);
  // JEV 后端返回 data 信封或直接数组，两种都兼容
  const arr = Array.isArray(r.json) ? r.json
    : (r.json && Array.isArray(r.json.data)) ? r.json.data
    : (r.json && Array.isArray(r.json.tickers)) ? r.json.tickers : [];
  return arr;
}

// 真实行情：klines（收盘价序列，用于 z-score）
// 返回 { closes: number[], lastOpenTimeMs: number|null }，其中 lastOpenTimeMs 是
// 最后一根 kline 的真实开盘时间（非"获取时间"），用于新鲜度校验，绝不重新标记为当前时间。
async function fetchKlines(symbol, interval = "1m", limit = LOOKBACK_MIN) {
  const r = await jevFetch(`/api/jev/market/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`);
  const arr = Array.isArray(r.json) ? r.json
    : (r.json && Array.isArray(r.json.data)) ? r.json.data
    : (r.json && Array.isArray(r.json.klines)) ? r.json.klines : [];
  // Binance kline: [openTime, open, high, low, close, volume, ...]
  const closes = arr.map((k) => (Array.isArray(k) ? Number(k[4]) : Number(k.close || k.c || k))).filter((v) => Number.isFinite(v) && v > 0);
  const lastOpenTime = arr.length && Array.isArray(arr[arr.length - 1]) ? Number(arr[arr.length - 1][0]) : null;
  return { closes, lastOpenTimeMs: lastOpenTime };
}

// 权威账户（server-authoritative-paper，只读）
// 返回归一化后的 account 对象（含 cash/positions/equity/realizedPnl），无账户时返回 null
async function fetchAccount() {
  const r = await jevFetch("/api/jev/paper/account");
  const data = r.json && r.json.data ? r.json.data : r.json;
  // data 可能是 { account, summary, ... } 信封，也可能是 account 本体
  const account = data && data.account ? data.account : data;
  if (!account || typeof account !== "object") return null;
  const summary = data && data.summary ? data.summary : {};
  return {
    cash: typeof account.cash === "number" ? account.cash : Number(account.cash || 0),
    positions: account.positions || {},
    equity: summary.equity != null ? Number(summary.equity)
      : (account.equity != null ? Number(account.equity)
      : (account.cash != null ? Number(account.cash) : null)),
    realizedPnl: summary.realizedPnl != null ? Number(summary.realizedPnl)
      : (account.realizedPnl != null ? Number(account.realizedPnl) : 0),
    dailyPnl: summary.dailyPnl != null ? Number(summary.dailyPnl)
      : (account.dailyPnl != null ? Number(account.dailyPnl)
      : (summary.dailyRealizedNetPnl != null ? Number(summary.dailyRealizedNetPnl) : null)),
    equityPeak: summary.equityPeak != null ? Number(summary.equityPeak)
      : (account.equityPeak != null ? Number(account.equityPeak) : null),
    // 日初权益（dayStartEquity）：账户状态持久化字段，用于日亏损计算的真实基准。
    // 缺失时不回填 initialCash（那是初始入金，不是当日基准），交给上层 fail-closed。
    dayStartEquity: account.dayStartEquity != null ? Number(account.dayStartEquity) : null,
    // 账户状态最后更新时间（ISO 字符串 → ms）。用于计算权益数据时效性
    // （equitySnapshotAgeMs），缺失时返回 null（fail-closed，不得用 0 冒充「刚更新」）。
    updatedAtMs: (() => {
      const t = account.updatedAt != null ? Date.parse(account.updatedAt) : NaN;
      return Number.isFinite(t) ? t : null;
    })(),
    orders: account.orders || [],
    trades: account.trades || [],
  };
}

// 纸面下单（走引擎 handlePaperOrders，clientOrderId 幂等）
async function placePaperOrder(order) {
  const r = await jevFetch("/api/jev/paper/orders", {
    method: "POST",
    body: JSON.stringify(order),
  });
  return r;
}

// ---------------------------------------------------------------------------
// 确定性策略（非 LLM，产出标准 decision 对象）
// ---------------------------------------------------------------------------
function computeZScore(closes) {
  if (!closes || closes.length < 10) return null;
  const n = closes.length;
  const mean = closes.reduce((a, b) => a + b, 0) / n;
  const variance = closes.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
  const std = Math.sqrt(variance);
  if (!Number.isFinite(std) || std <= 0) return null;
  const last = closes[closes.length - 1];
  return { z: (last - mean) / std, mean, std, last };
}

function makeHoldDecision(symbol, reason) {
  return {
    schemaVersion: "jev.ai.decision/v1",
    strategyId: STRATEGY_ID,
    symbol,
    action: "HOLD",
    side: null,
    orderType: null,
    quantity: null,
    limitPrice: null,
    confidence: 0,
    reason,
    riskFlags: [],
    marketContextId: `ctx-${symbol.toLowerCase()}-${dayKey()}-${sha256(reason).slice(0, 6)}`,
    validForSeconds: 60,
  };
}

function makeTradeDecision(symbol, action, quantity, limitPrice, reason, marketContextId) {
  return {
    schemaVersion: "jev.ai.decision/v1",
    strategyId: STRATEGY_ID,
    symbol,
    action,
    side: action,
    orderType: limitPrice == null ? "MARKET" : "LIMIT",
    quantity,
    limitPrice,
    confidence: 0.5, // 策略自报，风控闸不读
    reason,
    riskFlags: [],
    marketContextId,
    validForSeconds: 60,
  };
}

// 决策主函数：输入真实行情 + 账户，产出 decision
function decide(tickers, closesBySymbol, account) {
  const decisions = [];
  const positions = (account && account.positions) || {};

  // G21-P3 硬门禁：策略未经回测/样本外/PAPER Gate 验证 → 全部 HOLD，绝不下单
  if (!STRATEGY_VALIDATED) {
    for (const symbol of RISK_ALLOWED_SYMBOLS) {
      decisions.push(makeHoldDecision(symbol, `${STRATEGY_VALIDATION_NOTE}`));
    }
    return decisions;
  }

  for (const symbol of RISK_ALLOWED_SYMBOLS) {
    const closes = closesBySymbol[symbol];
    const zResult = computeZScore(closes);
    if (!zResult) {
      decisions.push(makeHoldDecision(symbol, `no usable kline series for ${symbol}; HOLD (no fabricated signal)`));
      continue;
    }
    const { z } = zResult;
    const hasPosition = positions[symbol] && Number(positions[symbol].qty) > 0;
    const marketContextId = `ctx-${symbol.toLowerCase()}-${dayKey()}-${sha256(String(zResult.last)).slice(0, 6)}`;

    if (!hasPosition && z <= -ENTRY_ZSCORE) {
      // 超卖 → 试探性买入（均值回归多头）
      decisions.push(makeTradeDecision(symbol, "BUY", ORDER_QUANTITY, null,
        `mean-reversion entry: z=${round2(z)} <= -${ENTRY_ZSCORE} (oversold)`, marketContextId));
    } else if (hasPosition && Math.abs(z) <= EXIT_ZSCORE) {
      // 回到均值 → 平仓
      decisions.push(makeTradeDecision(symbol, "SELL", Number(positions[symbol].qty), null,
        `mean-reversion exit: |z|=${round2(Math.abs(z))} <= ${EXIT_ZSCORE} (mean-reverted)`, marketContextId));
    } else {
      decisions.push(makeHoldDecision(symbol, hasPosition
        ? `holding; z=${round2(z)} not yet mean-reverted` : `no entry; z=${round2(z)} not oversold`));
    }
  }
  return decisions;
}

// ---------------------------------------------------------------------------
// 单次 tick：行情 → 决策 → 风控 → 下单 → 记账
// ---------------------------------------------------------------------------
async function tick() {
  const tickStart = Date.now();
  const out = { ts: nowIso(), mode: MODE, decisions: [], fills: [], risk: [], errors: [] };

  // 1. 行情（真实 Binance via JEV），记录真实 kline 时间戳
  let tickers = [];
  const closesBySymbol = {};
  const lastOpenTimeBySymbol = {};
  for (const symbol of RISK_ALLOWED_SYMBOLS) {
    const k = await fetchKlines(symbol);
    closesBySymbol[symbol] = k.closes;
    lastOpenTimeBySymbol[symbol] = k.lastOpenTimeMs;
  }
  try { tickers = await fetchTickers(RISK_ALLOWED_SYMBOLS); } catch (e) {
    out.errors.push(`ticker fetch failed: ${e.message}`);
  }

  // 2. 权威账户（只读）
  let account = null;
  try { account = await fetchAccount(); } catch (e) {
    out.errors.push(`account fetch failed: ${e.message}`);
  }

  // 3. 策略决策（确定性，untrusted input）
  const decisions = account ? decide(tickers, closesBySymbol, account) : [];
  out.decisions = decisions.map((d) => ({ symbol: d.symbol, action: d.action, side: d.side, quantity: d.quantity, reason: d.reason }));

  // 3.5. 组合级风控（M2 接入）：在单笔 riskCheck 之前，对「预计成交后仓位」
  //      做组合级检查，拦截超限决策（减险订单除外）。fail-closed。
  const portfolioResult = account ? integratePortfolioRisk({
    account,
    decisions,
    marks: (() => {
      const m = {};
      for (const symbol of RISK_ALLOWED_SYMBOLS) {
        const closes = closesBySymbol[symbol];
        if (closes && closes.length) m[symbol] = closes[closes.length - 1];
      }
      return m;
    })(),
    equityUsd: account.equity ?? account.cash,
    // 数据缺失诚实传递：equityPeak 拿不到就传 null（checkMaxDrawdown 会 fail-closed），
    // 绝不把当前权益冒充成历史峰值（否则回撤检查永远虚通过）。
    equityPeakUsd: account.equityPeak ?? null,
    // 当日已实现净盈亏：从账户 summary 的 dailyPnl 取；缺失传 null（checkDailyLoss fail-closed），
    // 绝不把累计 realizedPnl 冒充成当日盈亏，也不用 0 冒充「无亏损」。
    dailyRealizedNetPnlUsd: (() => {
      const v = account.dailyPnl;
      return v == null ? null : Number(v);
    })(),
    tradeCounts: { today: (account.trades || []).length, window: (account.trades || []).length },
    priceAgesMs: (() => {
      const a = {};
      for (const symbol of RISK_ALLOWED_SYMBOLS) {
        const t = lastOpenTimeBySymbol[symbol];
        if (t != null) a[symbol] = Date.now() - t;
      }
      return a;
    })(),
    // 权益快照年龄：账户状态最后更新时间（updatedAtMs）是权益数据时效性的诚实来源。
    // updatedAtMs 缺失（账户从未下单/无时间戳）→ null，让数据过期检查 fail-closed；
    // 绝不传 0 冒充「刚快照」，也绝不把「当前权益实时算」冒充成「快照刚写」。
    equitySnapshotAgeMs: account.updatedAtMs != null ? Math.max(0, Date.now() - account.updatedAtMs) : null,
    activeStrategies: STRATEGY_VALIDATED
      ? [{ strategyId: STRATEGY_ID, symbols: RISK_ALLOWED_SYMBOLS.slice() }] : [],
    runtimeDir: RUNTIME_DIR,
  }) : { approved: true, results: [] };

  // 组合风控结果 → 逐决策批准表（decision -> 是否允许进入单笔风控/下单）
  const portfolioDecisionApproved = new Map();
  for (const pr of portfolioResult.results || []) {
    portfolioDecisionApproved.set(`${pr.symbol}|${pr.action}|${pr.side}|${pr.quantity}`, pr.approved);
  }
  if (portfolioResult.approved === false || (portfolioResult.results || []).some((r) => !r.approved)) {
    out.risk.push({
      phase: "portfolio", approved: portfolioResult.approved,
      code: portfolioResult.portfolio?.code || "PORTFOLIO_HOLD",
      failed: portfolioResult.portfolio?.triggeredCodes || [],
      locked: portfolioResult.locked || false,
      projectedPositions: portfolioResult.projectedPositions || {},
    });
    appendRecord("risk", {
      phase: "portfolio", approved: portfolioResult.approved,
      code: portfolioResult.portfolio?.code || "PORTFOLIO_HOLD",
      failed: portfolioResult.portfolio?.triggeredCodes || [],
    });
  }

  // 4. 风控闸（BINDING 权威）+ 下单
  for (const d of decisions) {
    // 组合级风控裁决：非减险且组合级拒绝 → 不进入单笔风控/下单
    const pKey = `${d.symbol}|${d.action}|${d.side}|${d.quantity}`;
    const pApproved = portfolioDecisionApproved.has(pKey) ? portfolioDecisionApproved.get(pKey) : true;
    if (!pApproved) {
      out.risk.push({ symbol: d.symbol, action: d.action, code: "PORTFOLIO_HOLD", approved: false, reason: "组合级风控拒绝，阻止进入撮合" });
      appendRecord("risk", { symbol: d.symbol, action: d.action, code: "PORTFOLIO_HOLD", reason: "组合级风控拒绝" });
      continue;
    }

    // 构造风控闸需要的 market context（mark_quality=verified，真实出网 klines）
    const closes = closesBySymbol[d.symbol];
    const lastPrice = closes && closes.length ? closes[closes.length - 1] : null;
    // G21-P3：用真实 kline 开盘时间戳，而非"获取时间"；新鲜度校验见下
    const lastOpenTime = lastOpenTimeBySymbol[d.symbol];
    const klineAgeMs = lastOpenTime ? Date.now() - lastOpenTime : null;
    const context = lastPrice && klineAgeMs != null ? {
      market_context_id: d.marketContextId,
      symbol: d.symbol,
      mark_price: Math.round(lastPrice * 1e8), // 1e8 整数缩放（DB shape）
      price_ts: new Date(lastOpenTime).toISOString(), // 真实 kline 开盘时间
      mark_quality: "verified",
      expires_at: new Date(Date.now() + 60000).toISOString(),
      networkContext: null, // 未声明 → 维持现状（非 synthetic）
      kline_age_ms: klineAgeMs,
    } : null;

    // G21-P3：新鲜度校验——旧 kline（超过 5 分钟）不得当作当前市场行情下单
    const STALE_KLINES_MS = 5 * 60 * 1000;
    if (d.action !== "HOLD" && (!context || klineAgeMs == null || klineAgeMs > STALE_KLINES_MS)) {
      out.risk.push({ symbol: d.symbol, action: d.action, code: "STALE_KLINES_REJECTED", approved: false, reason: `kline age ${klineAgeMs}ms > ${STALE_KLINES_MS}ms; refuse to trade on stale data` });
      appendRecord("risk", { symbol: d.symbol, action: d.action, code: "STALE_KLINES_REJECTED", reason: "stale klines" });
      continue;
    }

    const gate = riskCheck({ decision: d, context, nowMs: Date.now() });
    out.risk.push({ symbol: d.symbol, action: d.action, code: gate.code, approved: gate.approved, reason: gate.reason });

    if (!gate.approved || gate.code !== RISK_CODES.APPROVED) {
      // 拒绝或 HOLD → 不执行，仅记账
      appendRecord("risk", { symbol: d.symbol, action: d.action, code: gate.code, reason: gate.reason });
      continue;
    }

    // 5. 纸面下单（clientOrderId 幂等）
    const clientOrderId = `ap-${d.symbol.toLowerCase()}-${Date.now()}-${sha256(JSON.stringify(d)).slice(0, 8)}`;
    const confirmationId = `cf-${sha256(clientOrderId).slice(0, 16)}`;
    try {
      const r = await placePaperOrder({
        clientOrderId, confirmationId,
        symbol: d.symbol, side: d.side, type: d.orderType,
        quantity: d.quantity, limitPrice: d.limitPrice,
      });
      const ok = r.status === 200 || r.status === 201 || (r.json && r.json.ok === true);
      const fill = { symbol: d.symbol, side: d.side, quantity: d.quantity, status: r.status, ok };
      out.fills.push(fill);
      appendRecord("fill", { ...fill, clientOrderId });
      log("info", `paper ${d.side} ${d.quantity} ${d.symbol} -> HTTP ${r.status}`, fill);
    } catch (e) {
      out.errors.push(`place order failed for ${d.symbol}: ${e.message}`);
      appendRecord("error", { symbol: d.symbol, error: e.message });
    }
  }

  // 6. 记账 + 心跳
  appendRecord("tick", { decisions: out.decisions.length, fills: out.fills.length, errors: out.errors.length, durationMs: Date.now() - tickStart });
  writeHeartbeat({ lastTickMs: Date.now(), decisions: out.decisions.length, fills: out.fills.length });

  return out;
}

// ---------------------------------------------------------------------------
// 并发锁（G22-3）：内部自动 tick 与 HTTP /tick 共用【同一把】锁。
// 之前 tickInFlight 只在 HTTP handler 内检查，runLoop 直接调 tick() 绕过锁，
// 导致内部 tick 与手动 /tick 可能并发执行（双重下单/双重记账风险）。
// 现在统一走 withTickLock()：锁被占用时返回 { conflict: true }（HTTP → 409，
// 内部循环 → 跳过本次 tick 等下一轮）。
// ---------------------------------------------------------------------------
let tickInFlight = false;

async function withTickLock(fn) {
  if (tickInFlight) return { conflict: true };
  tickInFlight = true;
  try {
    return { conflict: false, result: await fn() };
  } finally {
    tickInFlight = false;
  }
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  const send = (code, obj) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(obj));
  };

  if (u.pathname === "/health") {
    send(200, { ok: true, mode: MODE, channel: "PAPER", websocket: "BLOCKED", uptimeMs: process.uptime() * 1000, strategyValidated: STRATEGY_VALIDATED, serviceVersion: SERVICE_VERSION, schemaVersion: EXPECTED_SCHEMA_VERSION });
    return;
  }
  if (u.pathname === "/metrics") {
    const hb = fs.existsSync(HEARTBEAT_PATH) ? JSON.parse(fs.readFileSync(HEARTBEAT_PATH, "utf8")) : null;
    send(200, { mode: MODE, heartbeat: hb, tickIntervalMs: TICK_INTERVAL_MS, riskWhitelist: RISK_ALLOWED_SYMBOLS.slice(), strategyValidated: STRATEGY_VALIDATED, strategyValidationNote: STRATEGY_VALIDATION_NOTE });
    return;
  }
  if (u.pathname === "/tick" && req.method === "POST") {
    const locked = await withTickLock(tick);
    if (locked.conflict) { send(409, { ok: false, error: "tick in flight" }); return; }
    send(200, { ok: true, ...locked.result });
    return;
  }
  send(404, { ok: false, error: "not found" });
});

// ---------------------------------------------------------------------------
// 主循环（fail-closed）
// ---------------------------------------------------------------------------
function main() {
  if (MODE !== "PAPER") {
    // FAIL-CLOSED：非 PAPER 不启动常驻循环，也不监听交易
    log("error", "autopilot refused to start: JEV_AUTOPILOT_MODE must be PAPER (got " + MODE + ")", {});
    console.error("FAIL-CLOSED: set JEV_AUTOPILOT_MODE=PAPER to enable paper autopilot.");
    process.exit(1);
  }

  ensureDir(RUNTIME_DIR);
  ensureDir(LEDGER_DIR);

  // G23：服务版本核验——启动时核验账本 schema 版本，不匹配则 FAIL-CLOSED。
  // 防止「代码版本与账本 schema 版本脱节」导致的静默数据损坏。
  try {
    const v = verifySchemaVersion();
    if (!v.ok) {
      log("error", "schema version mismatch — refusing to start", v);
      console.error(`FAIL-CLOSED: schema version mismatch: ${v.reason}`);
      process.exit(1);
    }
    log("info", "schema version verified", { serviceVersion: SERVICE_VERSION, ...v });
  } catch (e) {
    // 版本核验模块异常时【不阻塞】启动（向后兼容），但记录警告
    log("warn", "schema version check unavailable (continuing)", { error: e.message });
  }

  writeHeartbeat({ startedAt: nowIso(), serviceVersion: SERVICE_VERSION });

  server.listen(PORT, "127.0.0.1", () => {
    log("info", `autopilot listening on 127.0.0.1:${PORT} (PAPER)`, { tickIntervalMs: TICK_INTERVAL_MS });
  });

  // 首个 tick 立即执行，之后按 TICK_INTERVAL_MS 循环。
  // G22-3：内部 tick 也走 withTickLock，与 HTTP /tick 共用同一把锁。
  // AUTOPILOT_DISABLE_AUTO_TICK=1 时完全禁用内部自动 tick（仅保留手动 /tick），
  // 供确定性测试 / 研究模式完全控制 tick 时序，不改变锁的共享语义。
  const DISABLE_AUTO_TICK = process.env.AUTOPILOT_DISABLE_AUTO_TICK === "1";
  const runLoop = async () => {
    while (true) {
      try {
        const locked = await withTickLock(tick);
        if (locked.conflict) {
          // 已有 tick 在飞行（例如手动 /tick），跳过本轮，等下一间隔
          appendRecord("tick", { skipped: true, reason: "tick-in-flight (shared lock)" });
        }
      } catch (e) {
        log("error", "tick crashed (will retry next interval)", { error: e.message });
        appendRecord("error", { error: e.message, phase: "tick-loop" });
      }
      await new Promise((r) => setTimeout(r, TICK_INTERVAL_MS));
    }
  };
  if (!DISABLE_AUTO_TICK) runLoop();
  else log("info", "auto tick disabled (AUTOPILOT_DISABLE_AUTO_TICK=1); manual /tick only", {});

  // 优雅退出
  const shutdown = () => { writeHeartbeat({ stoppedAt: nowIso() }); server.close(() => process.exit(0)); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// ---------------------------------------------------------------------------
// 导出（供 E2E 单测真实函数，避免测试脚本自造决策冒充）
// 仅当被 import 时导出；直接 `node server/autopilot.mjs` 执行时走 main()。
// ---------------------------------------------------------------------------
export { decide, computeZScore, tick, withTickLock, STRATEGY_VALIDATED, STRATEGY_VALIDATION_NOTE, RISK_ALLOWED_SYMBOLS };

// 仅直接执行（非 import）时启动常驻循环。
// 判断标准：process.argv[1] 是脚本路径且以 autopilot.mjs 结尾。
// import 时（如 e2e 测试）argv[1] 是测试脚本，不会触发 main()。
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("autopilot.mjs");
if (isDirectRun) {
  main();
}
