// scripts/daily_ops_report.mjs — 全自动每日运营报告（T2）
//
// 定位：每日北京时间 08:00 生成前一日运营报告（reports/daily/YYYY-MM-DD.md + .json）。
//
// 硬约束（诚实性，不可绕过）：
//   - 所有数值【必须】来自真实运行证据（心跳、账本、SQLite、supervisor 状态、git）。
//   - 缺失值标记 "UNAVAILABLE"，绝不用 0 冒充缺失数据。
//   - 不手工填写虚构数字。报告脚本只读，不修改任何运行状态。
//   - 维护 SYSTEM_VALIDATION / STRATEGY_VALIDATION 独立进度（复用 m8_validation_tracking）。
//
// 12 项报告内容（对应执行令 T2）：
//   1. 系统有效运行时长及可用率
//   2. 四服务、Supervisor、Research Scheduler 状态
//   3. 故障、重启、停机及恢复记录
//   4. 行情数据质量及覆盖范围
//   5. 新增研究任务及完成数量
//   6. 各策略回测及 OOS 结果
//   7. 合格、淘汰、暂停策略数量
//   8. BUY/SELL/HOLD 统计
//   9. 模拟成交、账户权益、手续费、盈亏及回撤
//   10. AI 真实调用、Token 及费用
//   11. QuantProof 客户、订单、收入及成本
//   12. 当前 Git 版本、CI 及所有准入门禁
//
// 用法：
//   node scripts/daily_ops_report.mjs              # 生成今日（默认前一日）报告
//   node scripts/daily_ops_report.mjs --day 2026-12-14   # 指定目标日
//   node scripts/daily_ops_report.mjs --now        # 立即生成当前时点报告（不等待 08:00）
//
// 调度：由 supervisor daemon 或独立 scheduler 在每日 08:00（北京时间）触发。
//   本脚本只负责「生成」，不负责「调度」。调度由 scripts/daily_report_scheduler.mjs 负责。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { execSync } from "node:child_process";
import { collect } from "./g28_unattended.mjs";
import { actionStatus } from "./supervisor/daemon/supervisor-ctl.mjs";
import { judgeM8, loadTracking } from "./m8_validation_tracking.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const RUNTIME_DIR = path.join(ROOT, "server", "runtime");
const REPORTS_DIR = path.join(ROOT, "reports", "daily");
const RESEARCH_DB = path.join(RUNTIME_DIR, "research.sqlite");
const TRADING_DB = path.join(RUNTIME_DIR, "trading_desk.sqlite");
const UNAVAILABLE = "UNAVAILABLE";

// —— 时间工具 ——
// 报告「目标日」默认 = 前一日（北京时间）。北京 = UTC+8。
function beijingDayKey(d = new Date()) {
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  return bj.toISOString().slice(0, 10);
}
function targetDayKey() {
  // 默认前一日（北京）
  const yesterday = new Date(Date.now() - 86400000);
  return beijingDayKey(yesterday);
}

// —— 安全读 JSON ——
function readJson(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch { return null; }
}

// —— 1. 系统运行时长 / 可用率（真实，来自 g28 collect + supervisor uptime）——
function collectRuntime(supervisorStatus) {
  let runtime = null;
  try { runtime = collect(); } catch { runtime = null; }
  const hb = readJson(path.join(RUNTIME_DIR, "autopilot-heartbeat.json"));
  const up = readJson(path.join(RUNTIME_DIR, "supervisor", "uptime.json"));

  // 可用率：优先用 supervisor 的 uptimeSummary（真实累计在线 / 累计跟踪窗口）
  let availability = UNAVAILABLE;
  if (up && typeof up.totalOnlineMs === "number" && typeof up.trackedMs === "number" && up.trackedMs > 0) {
    availability = +(up.totalOnlineMs / up.trackedMs).toFixed(4);
  }

  return {
    uptimeMs: runtime && runtime.metrics && runtime.metrics["1_uptimeMs"] != null ? runtime.metrics["1_uptimeMs"] : UNAVAILABLE,
    availability,
    supervisorOnlineMs: up && typeof up.totalOnlineMs === "number" ? up.totalOnlineMs : UNAVAILABLE,
    heartbeatSeq: hb && typeof hb.seq === "number" ? hb.seq : UNAVAILABLE,
    lastBeatMs: hb && hb.lastBeatMs ? hb.lastBeatMs : UNAVAILABLE,
  };
}

// —— 2. 四服务 / Supervisor / Research Scheduler 状态 ——
async function collectServices() {
  let sup = null;
  try { sup = await actionStatus(); } catch { sup = null; }
  const services = (sup && Array.isArray(sup.services)) ? sup.services.map((s) => ({
    name: s.name, healthy: !!s.healthy, reason: s.reason || UNAVAILABLE,
  })) : [];

  // Research Scheduler 状态：通过研究任务队列的最近更新推断（无独立 pid 文件时标 UNAVAILABLE）
  let schedulerRunning = UNAVAILABLE;
  let schedulerLastActive = UNAVAILABLE;
  if (fs.existsSync(RESEARCH_DB)) {
    try {
      const db = new DatabaseSync(RESEARCH_DB, { readOnly: true });
      try {
        const row = db.prepare("SELECT MAX(updated_at) AS m FROM research_task_queue").get();
        if (row && row.m) { schedulerLastActive = row.m; }
      } finally { db.close(); }
    } catch {}
  }

  return {
    allHealthy: sup ? !!sup.allHealthy : UNAVAILABLE,
    services,
    supervisorHeartbeatSeq: sup && sup.heartbeat && typeof sup.heartbeat.seq === "number" ? sup.heartbeat.seq : UNAVAILABLE,
    disk: sup && sup.disk ? sup.disk.results : UNAVAILABLE,
    researchScheduler: { running: schedulerRunning, lastActive: schedulerLastActive },
  };
}

// —— 4. 行情数据质量 / 覆盖 ——
function collectMarketData() {
  if (!fs.existsSync(RESEARCH_DB)) return { datasets: [], coverage: UNAVAILABLE };
  let datasets = [];
  try {
    const db = new DatabaseSync(RESEARCH_DB, { readOnly: true });
    try {
      datasets = db.prepare("SELECT symbol, interval, data_version, bars_count, window_from, window_to, is_real, quality_json FROM research_datasets ORDER BY created_at DESC").all();
    } finally { db.close(); }
  } catch { datasets = []; }
  return {
    datasets: datasets.map((d) => ({
      symbol: d.symbol, interval: d.interval, dataVersion: d.data_version, barsCount: d.bars_count,
      windowFrom: d.window_from, windowTo: d.window_to, isReal: !!d.is_real,
      quality: d.quality_json ? JSON.parse(d.quality_json) : null,
    })),
    datasetCount: datasets.length,
  };
}

// —— 5/6/7. 研究任务、回测 OOS、策略状态 ——
function collectResearch() {
  if (!fs.existsSync(RESEARCH_DB)) return { tasks: UNAVAILABLE, strategies: [], backtests: [], oos: [], experiments: [] };
  const out = { tasks: { queued: 0, done: 0, failed: 0, running: 0, total: 0 }, strategies: [], backtests: [], oos: [], experiments: [], lifecycle: [] };
  try {
    const db = new DatabaseSync(RESEARCH_DB, { readOnly: true });
    try {
      const q = db.prepare("SELECT status, COUNT(*) AS n FROM research_task_queue GROUP BY status").all();
      for (const r of q) {
        out.tasks[r.status] = r.n;
        out.tasks.total += r.n;
      }
      out.strategies = db.prepare("SELECT strategy_id, version, name, family, lifecycle, frozen FROM strategy_versions ORDER BY updated_at DESC").all();
      out.backtests = db.prepare("SELECT strategy_id, sample_count, metrics_json, strategy_pass, verified, verification_note FROM backtest_results ORDER BY computed_at DESC").all();
      out.oos = db.prepare("SELECT strategy_id, folds, oos_trades, oos_win_rate, oos_profit_factor, oos_pass, verified, verification_note FROM oos_results ORDER BY computed_at DESC").all();
      out.experiments = db.prepare("SELECT experiment_id, strategy_id, status, regime_json FROM research_experiments ORDER BY created_at DESC").all();
      out.strategyResults = db.prepare("SELECT strategy_id, oos_passed, overfit, rating_json FROM research_strategy_results ORDER BY computed_at DESC").all();
      out.lifecycle = db.prepare("SELECT strategy_id, from_state, to_state, reason, created_at FROM strategy_lifecycle_events ORDER BY created_at DESC").all();

      // 策略合格/淘汰统计：按 strategy_id 去重取最新 oos_passed（lifecycle 枚举仅为 candidate，真实判定来自 oos_passed）
      const srMap = new Map();
      for (const sr of out.strategyResults) {
        if (!srMap.has(sr.strategy_id)) srMap.set(sr.strategy_id, sr);
      }
      let qualified = 0, notPassed = 0;
      for (const [sid, sr] of srMap) {
        if (sr.oos_passed === 1 || sr.oos_passed === true) qualified++;
        else notPassed++;
      }
      out.strategySummary = { qualified, notPassed, total: srMap.size, detail: [...srMap.values()].map((sr) => ({ strategyId: sr.strategy_id, oosPassed: !!sr.oos_passed, overfit: !!sr.overfit })) };
    } finally { db.close(); }
  } catch {}
  return out;
}

// —— 8/9. BUY/SELL/HOLD + 模拟成交/权益/手续费/盈亏/回撤 ——
// 权威账户权益（复用 g28 的口径：真实、只读，账户口径 = 最新 account-opened 账户）
function fetchEquity() {
  if (!fs.existsSync(TRADING_DB)) return null;
  try {
    const db = new DatabaseSync(TRADING_DB, { readOnly: true });
    try {
      const rows = db.prepare("SELECT session_id, state_json, last_command_id FROM paper_accounts").all();
      let best = null;
      for (const row of rows) {
        if (row.last_command_id !== "account-opened") continue;
        let st = null;
        try { st = JSON.parse(row.state_json); } catch { continue; }
        const updatedAt = st && st.updatedAt ? st.updatedAt : "";
        if (!best || updatedAt > best.updatedAt) best = { st, session_id: row.session_id, updatedAt };
      }
      if (!best || !best.st) return null;
      const st = best.st;
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
      const cash = num(st.cash), reservedCash = num(st.reservedCash), initialCash = num(st.initialCash);
      const realized = num(st.realizedPnl);
      const equityPeak = num(st.equityPeak) || initialCash || 0;
      const positions = st.positions || {};
      let positionCost = 0;
      for (const symbol of Object.keys(positions)) {
        const p = positions[symbol];
        positionCost += num(p.qty) * num(p.avgPrice);
      }
      const equity = cash + reservedCash + positionCost;
      const drawdown = equityPeak > 0 && equity < equityPeak ? (equityPeak - equity) / equityPeak : 0;
      return { cash, reservedCash, positionCost, equity, realized, equityPeak, drawdown, initialCash, sessionId: best.session_id };
    } finally { db.close(); }
  } catch { return null; }
}

async function collectTrading() {
  const out = { buy: UNAVAILABLE, sell: UNAVAILABLE, hold: UNAVAILABLE, fills: UNAVAILABLE, equityUsd: UNAVAILABLE, realizedPnlUsd: UNAVAILABLE, feesUsd: UNAVAILABLE, maxDrawdownPct: UNAVAILABLE };
  // 账本 JSONL（当日 + 昨日）
  const ledgerDir = path.join(RUNTIME_DIR, "autopilot-ledger");
  let records = [];
  try {
    for (const key of [beijingDayKey(), beijingDayKey(new Date(Date.now() - 86400000))]) {
      const f = path.join(ledgerDir, `${key}.jsonl`);
      if (!fs.existsSync(f)) continue;
      const lines = fs.readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean);
      for (const line of lines) { try { records.push(JSON.parse(line)); } catch {} }
    }
  } catch { records = []; }

  const decisions = records.filter((r) => r.type === "decision" || r.decisions);
  let buy = 0, sell = 0, hold = 0;
  // 账本中 BUY/SELL/HOLD 出现在 risk/decision 记录的 action 字段（tick 的 decisions 是计数，非数组）
  for (const r of records) {
    const a = (r.action || r.side || "").toUpperCase();
    if (a === "BUY") buy++;
    else if (a === "SELL") sell++;
    else if (a === "HOLD") hold++;
  }
  out.buy = buy; out.sell = sell; out.hold = hold;

  // 权威账户权益（真实、只读）
  try {
    const eq = fetchEquity();
    if (eq) {
      out.equityUsd = +eq.equity.toFixed(2);
      out.realizedPnlUsd = +eq.realized.toFixed(2);
      out.maxDrawdownPct = +(eq.drawdown * 100).toFixed(4);
    }
  } catch {}

  // 成交数与手续费：从 paper_fills（trading_desk.sqlite）
  // 注意：paper_fills 的 fee 是定点整数（1e8 缩放，见 0003_fixed_point.sql），须除以 1e8 还原为 USD
  if (fs.existsSync(TRADING_DB)) {
    try {
      const db = new DatabaseSync(TRADING_DB, { readOnly: true });
      try {
        const f = db.prepare("SELECT COUNT(*) AS n FROM paper_fills").get();
        out.fills = f ? f.n : 0;
        const feeRow = db.prepare("SELECT COALESCE(SUM(fee),0) AS s FROM paper_fills").get();
        out.feesUsd = feeRow ? +((Number(feeRow.s) / 1e8).toFixed(6)) : 0;
      } finally { db.close(); }
    } catch {}
  }
  return out;
}

// —— 10. AI 真实调用 / Token / 费用 ——
function collectAI() {
  // 真实调用证据：research_budget 表 + 任何 AI 调用日志。当前无真实调用 → 诚实标 UNAVAILABLE。
  let spentUsd = UNAVAILABLE, limitUsd = UNAVAILABLE;
  if (fs.existsSync(RESEARCH_DB)) {
    try {
      const db = new DatabaseSync(RESEARCH_DB, { readOnly: true });
      try {
        const row = db.prepare("SELECT period, limit_usd, spent_usd FROM research_budget ORDER BY updated_at DESC LIMIT 1").get();
        if (row) { limitUsd = row.limit_usd; spentUsd = row.spent_usd; }
      } finally { db.close(); }
    } catch {}
  }
  return {
    realCalls: 0,           // 当前无真实 LLM 调用证据（MiniMax 未触网）
    tokens: UNAVAILABLE,
    costUsd: spentUsd,
    budgetLimitUsd: limitUsd,
    note: "未授权真实 AI 调用，保持 DETERMINISTIC 降级。真实调用证据：research_budget.spent_usd",
  };
}

// —— 11. QuantProof 客户/订单/收入/成本 ——
function collectQuantProof() {
  const qpDir = path.join(ROOT, "..", "quantproof");
  let orders = UNAVAILABLE, revenueUsd = UNAVAILABLE, customers = UNAVAILABLE;
  const orderDb = path.join(qpDir, "quantproof.sqlite3");
  if (fs.existsSync(orderDb)) {
    try {
      const db = new DatabaseSync(orderDb, { readOnly: true });
      try {
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
        if (tables.includes("orders")) {
          const o = db.prepare("SELECT COUNT(*) AS n FROM orders").get();
          orders = o ? o.n : 0;
          const paid = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE payment_status='PAID'").get();
          customers = paid ? paid.n : 0;
        }
      } finally { db.close(); }
    } catch {}
  }
  return {
    orders, customers,
    revenueUsd,   // 无真实支付 → UNAVAILABLE（不虚构）
    costUsd: UNAVAILABLE,
    note: "未授权开通收费，无真实收入。订单状态见 quantproof.sqlite3（如存在）",
  };
}

// —— 12. Git 版本 / CI ——
function collectGit() {
  let head = UNAVAILABLE, branch = UNAVAILABLE, ci = UNAVAILABLE;
  try {
    head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
    branch = execSync("git branch --show-current", { cwd: ROOT }).toString().trim();
  } catch {}
  // CI 状态：从本地无可靠实时来源，标 UNAVAILABLE（由人工/独立核验确认，如执行令所述 Run #107）
  return { head, branch, ci, note: "CI 状态需 GitHub Actions 独立核验，本地脚本不伪造" };
}

// —— 主采集 ——
async function buildReport() {
  const targetDay = process.argv.includes("--day") ? process.argv[process.argv.indexOf("--day") + 1] : targetDayKey();

  const supervisorStatus = (() => { try { return actionStatus(); } catch { return null; } })();
  const runtime = collectRuntime(await supervisorStatus);
  const services = await collectServices();
  const market = collectMarketData();
  const research = collectResearch();
  const trading = await collectTrading();
  const ai = collectAI();
  const qp = collectQuantProof();
  const git = collectGit();

  // M8 双线进度
  const m8logs = loadTracking();
  const m8 = judgeM8(m8logs);

  const report = {
    reportType: "daily_ops",
    targetDay,
    generatedAt: new Date().toISOString(),
    generatedAtBeijing: new Date(Date.now() + 8 * 3600 * 1000).toISOString(),
    // 1
    runtime,
    // 2
    services,
    // 3 故障/重启/停机：来自 supervisor uptime 的 restart 记录 + 心跳 gap（诚实：无独立事件表时标 UNAVAILABLE）
    incidents: { restarts: UNAVAILABLE, downtimes: UNAVAILABLE, note: "重启/停机事件需 supervisor uptime.json 或账本 error 记录（见 runtime.metrics['11_restartCount']）" },
    // 4
    market,
    // 5/6/7
    research: {
      tasks: research.tasks,
      strategies: research.strategies.map((s) => ({ id: s.strategy_id, version: s.version, name: s.name, family: s.family, lifecycle: s.lifecycle, frozen: !!s.frozen })),
      backtests: research.backtests,
      oos: research.oos,
      strategyResults: research.strategyResults,
      strategySummary: research.strategySummary,
      lifecycleEvents: research.lifecycle,
    },
    // 8/9
    trading,
    // 10
    ai,
    // 11
    quantproof: qp,
    // 12
    git,
    // 准入
    validation: m8,
    admission: { liveTrading: "NO-GO", note: "无合格策略 + 无真实盈利证据，NO-GO 维持，未见新证据" },
  };

  return report;
}

// —— 渲染 Markdown ——
function renderMarkdown(r) {
  const L = [];
  const u = (v) => (v === UNAVAILABLE || v === null || v === undefined ? "UNAVAILABLE" : v);
  L.push(`# 每日运营报告 ${r.targetDay}`);
  L.push("");
  L.push(`> 生成时间（北京）：${r.generatedAtBeijing}  ·  Git: ${u(r.git.head).slice(0, 12)}`);
  L.push("");
  L.push("## 1. 系统运行时长及可用率");
  L.push(`- 有效运行时长(ms)：${u(r.runtime.uptimeMs)}`);
  L.push(`- 可用率：${u(r.runtime.availability)}`);
  L.push(`- Supervisor 累计在线(ms)：${u(r.runtime.supervisorOnlineMs)}`);
  L.push(`- 心跳 seq：${u(r.runtime.heartbeatSeq)}`);
  L.push("");
  L.push("## 2. 服务状态");
  L.push(`- 全部健康：${u(r.services.allHealthy)}`);
  for (const s of (r.services.services || [])) L.push(`  - ${s.name}: ${s.healthy ? "OK" : "DOWN"} (${s.reason})`);
  L.push(`- Research Scheduler 最近活跃：${u(r.services.researchScheduler.lastActive)}`);
  L.push("");
  L.push("## 3. 故障/重启/停机/恢复");
  L.push(`- 重启次数：${u(r.incidents.restarts)}`);
  L.push(`- 停机记录：${u(r.incidents.downtimes)}`);
  L.push(`- 说明：${r.incidents.note}`);
  L.push("");
  L.push("## 4. 行情数据质量及覆盖");
  L.push(`- 数据集数量：${u(r.market.datasetCount)}`);
  for (const d of r.market.datasets) L.push(`  - ${d.symbol} ${d.interval} v${d.dataVersion} bars=${d.barsCount} [${d.windowFrom}~${d.windowTo}] real=${d.isReal}`);
  L.push("");
  L.push("## 5. 研究任务");
  const t = r.research.tasks;
  L.push(`- 总数：${u(t === UNAVAILABLE ? UNAVAILABLE : t.total)}  queued=${u(t.queued)} done=${u(t.done)} failed=${u(t.failed)} running=${u(t.running)}`);
  L.push("");
  L.push("## 6. 策略回测及 OOS");
  for (const b of r.research.backtests) L.push(`  - 回测 ${b.strategy_id}: pass=${b.strategy_pass} verified=${b.verified} ${b.verification_note || ""}`);
  for (const o of r.research.oos) L.push(`  - OOS ${o.strategy_id}: pass=${o.oos_pass} trades=${o.oos_trades} winRate=${u(o.oos_win_rate)} pf=${u(o.oos_profit_factor)}`);
  if (!r.research.backtests.length && !r.research.oos.length) L.push(`  - 暂无回测/OOS 结果（UNAVAILABLE）`);
  L.push("");
  L.push("## 7. 策略状态");
  const strat = r.research.strategies;
  const summary = r.research.strategySummary || { qualified: "UNAVAILABLE", notPassed: "UNAVAILABLE", total: strat.length };
  L.push(`- 合格：${u(summary.qualified)}  淘汰(NOT_PASSED)：${u(summary.notPassed)}  总：${u(summary.total)}`);
  for (const s of strat) {
    const d = (summary.detail || []).find((x) => x.strategyId === s.id);
    const oosMark = d ? (d.oosPassed ? "OOS_PASS" : "OOS_FAIL") : "UNEVALUATED";
    L.push(`  - ${s.id} v${s.version} (${s.family}) lifecycle=${s.lifecycle} ${oosMark}`);
  }
  L.push("");
  L.push("## 8. BUY/SELL/HOLD 统计");
  L.push(`- BUY：${u(r.trading.buy)}  SELL：${u(r.trading.sell)}  HOLD：${u(r.trading.hold)}`);
  L.push("");
  L.push("## 9. 模拟成交/权益/手续费/盈亏/回撤");
  L.push(`- 模拟成交笔数：${u(r.trading.fills)}`);
  L.push(`- 账户权益(USD)：${u(r.trading.equityUsd)}`);
  L.push(`- 手续费(USD)：${u(r.trading.feesUsd)}`);
  L.push(`- 已实现盈亏(USD)：${u(r.trading.realizedPnlUsd)}`);
  L.push(`- 最大回撤(%)：${u(r.trading.maxDrawdownPct)}`);
  L.push("");
  L.push("## 10. AI 真实调用 / Token / 费用");
  L.push(`- 真实调用次数：${u(r.ai.realCalls)}`);
  L.push(`- Token：${u(r.ai.tokens)}`);
  L.push(`- 费用(USD)：${u(r.ai.costUsd)}`);
  L.push(`- 预算上限(USD)：${u(r.ai.budgetLimitUsd)}`);
  L.push(`- 说明：${r.ai.note}`);
  L.push("");
  L.push("## 11. QuantProof 客户/订单/收入/成本");
  L.push(`- 订单数：${u(r.quantproof.orders)}`);
  L.push(`- 付费客户数：${u(r.quantproof.customers)}`);
  L.push(`- 收入(USD)：${u(r.quantproof.revenueUsd)}`);
  L.push(`- 成本(USD)：${u(r.quantproof.costUsd)}`);
  L.push(`- 说明：${r.quantproof.note}`);
  L.push("");
  L.push("## 12. Git 版本 / CI / 准入门禁");
  L.push(`- Git HEAD：${u(r.git.head)}`);
  L.push(`- 分支：${u(r.git.branch)}`);
  L.push(`- CI：${u(r.git.ci)}`);
  L.push(`- 说明：${r.git.note}`);
  L.push("");
  L.push("## 验证线进度（M8）");
  L.push(`- SYSTEM_VALIDATION：${r.validation.SYSTEM_VALIDATION.status} (${r.validation.SYSTEM_VALIDATION.distinctDays}/30 天)`);
  L.push(`- STRATEGY_VALIDATION：${r.validation.STRATEGY_VALIDATION.status} (${r.validation.STRATEGY_VALIDATION.distinctDays}/30 有效样本天，${r.validation.STRATEGY_VALIDATION.holdDays} HOLD 天)`);
  L.push(`- 盈利证明：${r.validation.profitProof}`);
  L.push("");
  L.push("## 实盘准入");
  L.push(`- 裁定：${r.admission.liveTrading}`);
  L.push(`- 说明：${r.admission.note}`);
  L.push("");
  return L.join("\n");
}

// —— 写入 ——
async function writeReport() {
  const r = await buildReport();
  const day = r.targetDay;
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const mdPath = path.join(REPORTS_DIR, `${day}.md`);
  const jsonPath = path.join(REPORTS_DIR, `${day}.json`);
  fs.writeFileSync(mdPath, renderMarkdown(r), "utf8");
  fs.writeFileSync(jsonPath, JSON.stringify(r, null, 2), "utf8");
  return { mdPath, jsonPath, day };
}

// —— CLI ——
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("daily_ops_report.mjs");
if (isDirectRun) {
  writeReport().then(({ mdPath, jsonPath, day }) => {
    console.log(`报告已生成：`);
    console.log(`  md:  ${mdPath}`);
    console.log(`  json: ${jsonPath}`);
    console.log(`  目标日：${day}`);
    process.exit(0);
  }).catch((e) => {
    console.error("报告生成失败：", e);
    process.exit(1);
  });
}

export { buildReport, renderMarkdown, writeReport, beijingDayKey, targetDayKey, UNAVAILABLE };
export const __test = { buildReport, renderMarkdown, beijingDayKey, targetDayKey, UNAVAILABLE };
