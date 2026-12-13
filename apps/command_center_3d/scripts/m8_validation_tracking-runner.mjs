// scripts/m8_validation_tracking-runner.mjs — M8 两条验证线专项验证
//
// 覆盖 M8 验收核心：
//   1. SYSTEM_VALIDATION 与 STRATEGY_VALIDATION 两条线独立计日
//   2. 不得把 HOLD 运行当盈利证明（0 成交天不计入策略有效样本天）
//   3. 无合格策略时 STRATEGY_VALIDATION = NOT_STARTED（持续 HOLD）
//   4. 停机如实记录（不伪造）
//
// 纯 node:assert + 临时目录，可纳入 CI。

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const m8 = await import("./m8_validation_tracking.mjs");

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? " | " + extra : ""}`); }
}

const tmp = mkdtempSync(path.join(os.tmpdir(), "m8-validation-test-"));
const file = path.join(tmp, "tracking.jsonl");

console.log("\n[1] 初始状态：两条线都 NOT_STARTED / 无盈利证明");
{
  const j = m8.judgeM8([]);
  check("SYSTEM NOT_STARTED", j.SYSTEM_VALIDATION.status === "NOT_STARTED");
  check("STRATEGY NOT_STARTED（无合格策略）", j.STRATEGY_VALIDATION.status === "NOT_STARTED");
  check("盈利证明 INSUFFICIENT", j.profitProof === "INSUFFICIENT");
  check("策略说明含 HOLD", j.STRATEGY_VALIDATION.note.includes("HOLD"));
}

console.log("\n[2] SYSTEM 有效运行（0 成交也算系统有效）");
{
  // 模拟 5 天系统稳定运行（0 成交）
  const lines = [];
  for (let i = 0; i < 5; i++) {
    const d = new Date(Date.UTC(2026, 11, 13 - i)).toISOString().slice(0, 10);
    lines.push({ day: d, line: "SYSTEM_VALIDATION", uptimeMs: 86400000, tickCount: 100, paperFillCount: 0 });
  }
  const j = m8.judgeM8(lines);
  check("SYSTEM IN_PROGRESS（5/30 天）", j.SYSTEM_VALIDATION.status === "IN_PROGRESS" && j.SYSTEM_VALIDATION.distinctDays === 5);
  check("STRATEGY 仍 NOT_STARTED（系统运行≠策略验证）", j.STRATEGY_VALIDATION.status === "NOT_STARTED");
}

console.log("\n[3] 关键：HOLD 天不计入策略盈利证据");
{
  // 30 天 SYSTEM 全 HOLD（0 成交）
  const lines = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(Date.UTC(2026, 11, 13 - i)).toISOString().slice(0, 10);
    lines.push({ day: d, line: "SYSTEM_VALIDATION", uptimeMs: 86400000, tickCount: 100, paperFillCount: 0 });
  }
  const j = m8.judgeM8(lines);
  check("SYSTEM PASS（30 天稳定运行）", j.SYSTEM_VALIDATION.status === "PASS");
  check("盈利证明仍 INSUFFICIENT（HOLD 不算盈利）", j.profitProof === "INSUFFICIENT");
  check("STRATEGY 仍 NOT_STARTED（0 成交）", j.STRATEGY_VALIDATION.status === "NOT_STARTED");
}

console.log("\n[4] 策略验证：仅真实成交天算有效样本");
{
  // 30 天 STRATEGY 记录，但只有 10 天有成交
  const lines = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(Date.UTC(2026, 11, 13 - i)).toISOString().slice(0, 10);
    const hasFill = i < 10; // 前 10 天有成交
    lines.push({ day: d, line: "STRATEGY_VALIDATION", paperFillCount: hasFill ? 1 : 0, riskApprovedCount: hasFill ? 1 : 0 });
  }
  const j = m8.judgeM8(lines);
  check("STRATEGY IN_PROGRESS（10/30 有效样本）", j.STRATEGY_VALIDATION.status === "IN_PROGRESS" && j.STRATEGY_VALIDATION.distinctDays === 10);
  check("HOLD 天 = 20（诚实计数）", j.STRATEGY_VALIDATION.holdDays === 20);
}

console.log("\n[5] 策略验证：30 有效样本天 → PASS");
{
  const lines = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(Date.UTC(2026, 11, 13 - i)).toISOString().slice(0, 10);
    lines.push({ day: d, line: "STRATEGY_VALIDATION", paperFillCount: 1, riskApprovedCount: 1 });
  }
  const j = m8.judgeM8(lines);
  check("STRATEGY PASS（30 有效样本）", j.STRATEGY_VALIDATION.status === "PASS");
  check("盈利证明 PENDING_FORMAL_REPORT", j.profitProof === "PENDING_FORMAL_REPORT");
}

console.log("\n[6] appendTracking 去重（同天同线覆盖）");
{
  m8.appendTracking(file, "SYSTEM_VALIDATION", { uptimeMs: 1000, paperFillCount: 0 });
  m8.appendTracking(file, "SYSTEM_VALIDATION", { uptimeMs: 2000, paperFillCount: 0 });
  const logs = m8.loadTracking(file);
  check("同天同线去重（1 条）", logs.length === 1 && logs[0].uptimeMs === 2000);
  m8.appendTracking(file, "STRATEGY_VALIDATION", { paperFillCount: 1 });
  const logs2 = m8.loadTracking(file);
  check("两条线独立（2 条）", logs2.length === 2);
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n=== M8 两条验证线专项验证: ${pass} PASS / ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
