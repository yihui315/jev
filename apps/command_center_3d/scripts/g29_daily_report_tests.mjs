// scripts/g29_daily_report_tests.mjs — G29 30 天验证逻辑单测
//
// 验证 judgeG29（30 天门槛/缺口检测）与 buildSummary（指标统计），
// 用合成日志数据，不伪造"已运行 30 天"。

import { judgeG29, buildSummary } from "./g29_daily_report.mjs";

let pass = 0, fail = 0;
function record(name, cond, detail = "") {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
}

function mkLogs(days) {
  return days.map((d) => ({ day: d, collectedAt: `${d}T00:00:00Z`, snapshot: { status: "PASS", metrics: { "1_uptimeMs": 86400000, "8_equityUsd": 10000 } } }));
}

// ---- 1. 空日志 → NOT_RUN ----
{
  const r = judgeG29([]);
  record(r.status === "NOT_RUN", "G29 空日志 → NOT_RUN", JSON.stringify(r));
}

// ---- 2. 不足 30 天 → NOT_RUN（绝不提前 PASS）----
{
  const logs = mkLogs(["2026-12-01", "2026-12-02", "2026-12-03"]);
  const r = judgeG29(logs);
  record(r.status === "NOT_RUN", "G29 3 天不足 30 → NOT_RUN", JSON.stringify(r));
  record(r.note.includes("真实时间") && r.note.includes("不加速"), "G29 不足 30 天 note 标注真实时间", r.note);
}

// ---- 3. 恰好 30 天连续 → PASS ----
{
  const days = [];
  for (let i = 1; i <= 30; i++) days.push(`2026-11-${String(i).padStart(2, "0")}`);
  const logs = mkLogs(days);
  const r = judgeG29(logs);
  record(r.status === "PASS", "G29 连续 30 天 → PASS", JSON.stringify(r));
}

// ---- 4. 30 天但有缺口 → PARTIAL ----
{
  // 覆盖 30 天，但缺了 11-15（缺口）
  const days = [];
  for (let i = 1; i <= 10; i++) days.push(`2026-11-${String(i).padStart(2, "0")}`);
  for (let i = 16; i <= 35; i++) days.push(`2026-11-${String(i).padStart(2, "0")}`);
  const logs = mkLogs(days);
  const r = judgeG29(logs);
  record(r.status === "PARTIAL", "G29 30 天有缺口 → PARTIAL", JSON.stringify(r));
  record(Array.isArray(r.gaps) && r.gaps.length >= 1, "G29 PARTIAL 含缺口明细", JSON.stringify(r.gaps));
}

// ---- 5. buildSummary：指标末值与均值正确 ----
{
  const logs = [
    { day: "2026-12-01", snapshot: { status: "PASS", metrics: { "8_equityUsd": 10000, "2_tickCount": 10 } } },
    { day: "2026-12-02", snapshot: { status: "PASS", metrics: { "8_equityUsd": 10050, "2_tickCount": 12 } } },
    { day: "2026-12-03", snapshot: { status: "PASS", metrics: { "8_equityUsd": 10020, "2_tickCount": 11 } } },
  ];
  const s = buildSummary(logs);
  record(s.distinctDays === 3, "G29 summary distinctDays=3", `got ${s.distinctDays}`);
  record(s.stats["8_equityUsd"].last === 10020, "G29 equity 末值=10020", JSON.stringify(s.stats["8_equityUsd"]));
  record(s.stats["8_equityUsd"].mean === 10023.3333, "G29 equity 均值=10023.33", JSON.stringify(s.stats["8_equityUsd"]));
  record(s.stats["2_tickCount"].max === 12 && s.stats["2_tickCount"].min === 10, "G29 tick 最大12/最小10", JSON.stringify(s.stats["2_tickCount"]));
}

// ---- 6. buildSummary：缺失指标 → count=0 不报错 ----
{
  const logs = [
    { day: "2026-12-01", snapshot: { status: "PASS", metrics: {} } },
  ];
  const s = buildSummary(logs);
  record(s.stats["8_equityUsd"].count === 0 && s.stats["8_equityUsd"].last === null, "G29 缺失指标 count=0/last=null", JSON.stringify(s.stats["8_equityUsd"]));
}

// ---- 7. 同一天重复归档去重（judgeG29 按 distinct day 计数）----
{
  const logs = [
    { day: "2026-12-01", snapshot: { status: "PASS", metrics: {} } },
    { day: "2026-12-01", snapshot: { status: "PASS", metrics: {} } }, // 重复
    { day: "2026-12-02", snapshot: { status: "PASS", metrics: {} } },
  ];
  const r = judgeG29(logs);
  record(r.status === "NOT_RUN", "G29 重复天去重（2 个不同日）→ NOT_RUN", JSON.stringify(r));
}

console.log(`\n=== G29 单测结果：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail > 0 ? 1 : 0);
