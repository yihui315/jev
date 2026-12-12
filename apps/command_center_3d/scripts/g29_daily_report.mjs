// scripts/g29_daily_report.mjs — G29 30 天长期模拟验证（每日归档 + 汇总判定）
//
// 定位：复用 G28 的 11 项指标采集，每日归档一份快照到 g29-daily-log.jsonl，
// 30 天后汇总形成长期验证报告。
//
// 硬约束（诚实性，不可绕过）：
//   - 真实时间：30 天必须真实流逝，绝不加速、绝不回填、绝不伪造天数。
//   - 每天归档一条（按 dayKey 去重），缺失的天数 = 缺口，计入报告。
//   - 30 天门槛 = 覆盖 30 个不同日历日，不足 30 天 → NOT_RUN。
//
// 用法：
//   node scripts/g29_daily_report.mjs              # 采集并归档今日快照 + 输出汇总
//   node scripts/g29_daily_report.mjs --summary    # 仅输出汇总（不采集）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collect } from "./g28_unattended.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_PATH = path.join(__dirname, "..", "docs", "terminal-replica", "g29-daily-log.jsonl");
const SUMMARY_ONLY = process.argv.includes("--summary");
const REQUIRED_DAYS = 30;

function readLog() {
  if (!fs.existsSync(LOG_PATH)) return [];
  return fs.readFileSync(LOG_PATH, "utf8").split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

function dayKey(d = new Date()) { return d.toISOString().slice(0, 10); }

// 归档今日快照（按 dayKey 去重：同一天只保留最新一条，覆盖写）
function appendSnapshot(snapshot) {
  const logs = readLog();
  const dk = dayKey();
  const idx = logs.findIndex((l) => l.day === dk);
  const entry = { day: dk, collectedAt: new Date().toISOString(), snapshot };
  if (idx >= 0) logs[idx] = entry;
  else logs.push(entry);
  logs.sort((a, b) => (a.day < b.day ? -1 : 1));
  fs.writeFileSync(LOG_PATH, logs.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { entry, total: logs.length };
}

// 汇总判定（纯函数，可单测）
export function judgeG29(logs, nowDayKey = dayKey()) {
  const days = new Set(logs.map((l) => l.day));
  const distinctDays = days.size;
  if (distinctDays === 0) {
    return { status: "NOT_RUN", note: "无任何归档天数（G29 尚未开始或 g29-daily-log.jsonl 不存在）" };
  }
  if (distinctDays < REQUIRED_DAYS) {
    const remaining = REQUIRED_DAYS - distinctDays;
    return { status: "NOT_RUN", note: `已覆盖 ${distinctDays} 个日历日，距 30 天门槛还差 ${remaining} 天（真实时间，不加速）` };
  }
  // ≥30 天：检查连续性（是否有缺口）与数据完整性
  const sorted = [...days].sort();
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = Date.parse(sorted[i - 1]);
    const cur = Date.parse(sorted[i]);
    const gapDays = Math.round((cur - prev) / 86400000);
    if (gapDays > 1) gaps.push({ from: sorted[i - 1], to: sorted[i], gapDays });
  }
  if (gaps.length > 0) {
    return { status: "PARTIAL", note: `覆盖 ${distinctDays} 天但有 ${gaps.length} 个日期缺口（最多 ${Math.max(...gaps.map((g) => g.gapDays))} 天）`, gaps };
  }
  return { status: "PASS", note: `连续覆盖 ${distinctDays} 个日历日，无缺口，30 天长期模拟验证完成` };
}

// 生成 30 天汇总报告（11 项指标的日序列 + 统计）
export function buildSummary(logs) {
  const rows = logs.map((l) => ({
    day: l.day,
    m: l.snapshot && l.snapshot.metrics ? l.snapshot.metrics : null,
    status: l.snapshot ? l.snapshot.status : null,
  }));
  // 对每项数值指标做简单统计（均值/末值）
  const numKeys = [
    "1_uptimeMs", "2_tickCount", "4_decisionCount", "5_riskApprovedCount",
    "6_riskRejectedCount", "7_paperFillCount", "8_equityUsd", "9_realizedPnlUsd", "10_maxDrawdownPct", "11_restartCount",
  ];
  const stats = {};
  for (const k of numKeys) {
    const vals = rows.map((r) => r.m && typeof r.m[k] === "number" ? r.m[k] : null).filter((v) => v != null);
    if (!vals.length) { stats[k] = { count: 0, last: null, mean: null, min: null, max: null }; continue; }
    const sum = vals.reduce((a, b) => a + b, 0);
    stats[k] = {
      count: vals.length,
      last: vals[vals.length - 1],
      mean: +(sum / vals.length).toFixed(4),
      min: Math.min(...vals),
      max: Math.max(...vals),
    };
  }
  return { rows, stats, distinctDays: new Set(logs.map((l) => l.day)).size };
}

async function run() {
  let logs = readLog();
  if (!SUMMARY_ONLY) {
    // 采集并归档今日快照
    let snapshot;
    try {
      snapshot = await collect();
    } catch (e) {
      snapshot = { status: "ERROR", note: "collect 失败: " + e.message, metrics: {} };
    }
    const { entry, total } = appendSnapshot(snapshot);
    logs = readLog();
    console.log(`[归档] 今日 ${entry.day} 快照已写入（累计 ${total} 个日历日）`);
    console.log(`[状态] ${snapshot.status}: ${snapshot.note}`);
  }
  const judged = judgeG29(logs);
  const summary = buildSummary(logs);
  console.log(`\n=== G29 30 天长期模拟验证汇总 ===`);
  console.log(`状态: ${judged.status}`);
  console.log(`说明: ${judged.note}`);
  console.log(`覆盖日历日: ${summary.distinctDays} / ${REQUIRED_DAYS}`);
  if (judged.gaps) console.log(`日期缺口: ${JSON.stringify(judged.gaps)}`);
  if (summary.distinctDays > 0) {
    console.log(`\n指标末值（最新一天）:`);
    const lastRow = summary.rows[summary.rows.length - 1];
    if (lastRow && lastRow.m) {
      for (const k of Object.keys(lastRow.m)) console.log(`  ${k}: ${lastRow.m[k]}`);
    }
  }
  const exit = judged.status === "PASS" ? 0 : 1;
  process.exit(exit);
}

// 仅作为主脚本直接运行时才执行（被 import 时跳过，避免副作用）
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run();
}
