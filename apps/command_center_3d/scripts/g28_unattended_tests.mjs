// scripts/g28_unattended_tests.mjs — G28 无人值守验收逻辑单测
//
// 验证 g28_unattended.mjs 的纯逻辑（判定/统计/重启检测），
// 用合成账本数据，不伪造"已运行 24 小时"。
// 关键诚实约束：24h 门槛、崩溃重启计数、11 项指标结构完整性。

import { analyzeRecords, computeUptime, judgeUnattended } from "./g28_unattended.mjs";

let pass = 0, fail = 0;
function record(name, cond, detail = "") {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
}
function assert(cond, name, detail) { record(name, cond, detail); }

// ---- 1. judgeUnattended：无数据 → NOT_RUN ----
{
  const r = judgeUnattended(null, 0);
  assert(r.status === "NOT_RUN", "G28 无运行数据 → NOT_RUN", JSON.stringify(r));
}

// ---- 2. judgeUnattended：运行不足 24h → NOT_RUN（绝不提前 PASS）----
{
  const r = judgeUnattended(2 * 3600000, 0); // 2 小时
  assert(r.status === "NOT_RUN", "G28 运行 2h 不足 24h → NOT_RUN", JSON.stringify(r));
  assert(r.note.includes("真实时间") && r.note.includes("不加速"), "G28 不足 24h note 标注真实时间不加速", r.note);
}

// ---- 3. judgeUnattended：恰好 24h 无重启 → PASS ----
{
  const r = judgeUnattended(24 * 3600000, 0);
  assert(r.status === "PASS", "G28 恰好 24h 无重启 → PASS", JSON.stringify(r));
}

// ---- 4. judgeUnattended：超 24h 但有重启 → PARTIAL ----
{
  const r = judgeUnattended(30 * 3600000, 2);
  assert(r.status === "PARTIAL", "G28 超 24h 有 2 次重启 → PARTIAL", JSON.stringify(r));
  assert(r.note.includes("2 次"), "G28 PARTIAL note 含重启次数", r.note);
}

// ---- 5. analyzeRecords：11 项指标来源统计正确（真实字段：action + code）----
{
  const records = [
    { type: "tick", ts: "2026-12-13T00:00:00Z", decisions: 3, errors: 0 },
    { type: "tick", ts: "2026-12-13T01:00:00Z", decisions: 2, errors: 0 },
    { type: "tick", ts: "2026-12-13T02:00:00Z", decisions: 0, errors: 1 },
    { type: "risk", ts: "2026-12-13T00:30:00Z", action: "BUY", code: "RISK_APPROVED" },
    { type: "risk", ts: "2026-12-13T01:30:00Z", action: "BUY", code: "RISK_LIMIT_EXCEEDED" },
    { type: "risk", ts: "2026-12-13T01:31:00Z", action: "HOLD", code: "RISK_HOLD_NO_ORDER" },
    { type: "fill", ts: "2026-12-13T01:35:00Z", ok: true },
    { type: "fill", ts: "2026-12-13T02:35:00Z", ok: false },
  ];
  const s = analyzeRecords(records);
  assert(s.tickCount === 3, "G28 tick 总数=3", `got ${s.tickCount}`);
  assert(s.decisionCount === 5, "G28 决策总数=5", `got ${s.decisionCount}`);
  assert(s.riskApproved === 1 && s.riskRejected === 1, "G28 风控放行1/拒绝1（HOLD 不计入）", JSON.stringify(s));
  assert(s.paperFill === 1, "G28 纸面成交1笔", `got ${s.paperFill}`);
  // 3 个 tick，1 个有 error → 成功率 (3-1)/3 = 0.6667
  assert(s.marketFetchOk === 2 / 3, "G28 行情采集成功率=0.6667", `got ${s.marketFetchOk}`);
}

// ---- 6. analyzeRecords：空记录 → 全 0，行情成功率 null ----
{
  const s = analyzeRecords([]);
  assert(s.tickCount === 0 && s.decisionCount === 0, "G28 空记录 tick/决策=0", JSON.stringify(s));
  assert(s.marketFetchOk == null, "G28 空记录行情成功率=null", `got ${s.marketFetchOk}`);
}

// ---- 7. computeUptime：首尾时间跨度正确 ----
{
  const records = [
    { type: "tick", ts: "2026-12-13T00:00:00Z" },
    { type: "risk", ts: "2026-12-13T00:30:00Z" },
    { type: "fill", ts: "2026-12-13T04:00:00Z" },
  ];
  const u = computeUptime(records);
  assert(u.spanMs === 4 * 3600000, "G28 首尾跨度=4h", `got ${u.spanMs}`);
  assert(u.firstTs === "2026-12-13T00:00:00Z", "G28 firstTs 正确", u.firstTs);
}

// ---- 8. computeUptime：无记录 → spanMs=null ----
{
  const u = computeUptime([]);
  assert(u.spanMs == null, "G28 无记录 spanMs=null", JSON.stringify(u));
}

// ---- 9. computeUptime：崩溃重启计数（error phase=tick-loop）----
{
  const records = [
    { type: "tick", ts: "2026-12-13T00:00:00Z" },
    { type: "error", ts: "2026-12-13T01:00:00Z", phase: "tick-loop" },
    { type: "error", ts: "2026-12-13T02:00:00Z", phase: "tick-loop" },
    { type: "error", ts: "2026-12-13T03:00:00Z", phase: "other" }, // 非 tick-loop 不计
  ];
  const u = computeUptime(records);
  assert(u.restartCount === 2, "G28 崩溃重启计数=2（排除非 tick-loop）", `got ${u.restartCount}`);
}

// ---- 10. 重启检测只统计 error 类型，不误伤正常记录 ----
{
  const records = [
    { type: "tick", ts: "2026-12-13T00:00:00Z" },
    { type: "fill", ts: "2026-12-13T00:30:00Z", ok: true },
  ];
  const u = computeUptime(records);
  assert(u.restartCount === 0, "G28 无 error 时重启计数=0", `got ${u.restartCount}`);
}

console.log(`\n=== G28 单测结果：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail > 0 ? 1 : 0);
