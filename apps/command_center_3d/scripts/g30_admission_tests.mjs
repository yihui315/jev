// scripts/g30_admission_tests.mjs — G30 运营准入判定逻辑单测

import { judgeAdmission } from "./g30_admission.mjs";

let pass = 0, fail = 0;
function record(name, cond, detail = "") {
  if (cond) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}  ${detail}`); }
}

const FULL_PASS = [
  { id: "G22", status: "PASS" }, { id: "G23", status: "PASS" },
  { id: "G24", status: "PASS" }, { id: "G25", status: "PASS" },
  { id: "G26", status: "PASS" }, { id: "G27", status: "PASS" },
  { id: "G28", status: "PASS" }, { id: "G29", status: "PASS" },
];

// ---- 1. 全 PASS 且 G29 满 30 天 → CONDITIONAL（准入 ≠ 保证盈利）----
{
  const r = judgeAdmission(FULL_PASS, "PASS", 30);
  record(r.status === "CONDITIONAL", "G30 全 PASS + 30 天 → CONDITIONAL", JSON.stringify(r));
  record(r.hardBlockers.length === 0, "G30 CONDITIONAL 无硬阻断", JSON.stringify(r.hardBlockers));
}

// ---- 2. G29 未满 30 天 → BLOCKED（当前真实状态）----
{
  const stages = FULL_PASS.map((s) => s.id === "G29" ? { ...s, status: "NOT_RUN" } : s);
  const r = judgeAdmission(stages, "NOT_RUN", 1);
  record(r.status === "BLOCKED", "G30 G29 未满 30 天 → BLOCKED", JSON.stringify(r));
  record(r.hardBlockers.some((b) => b.includes("G29")), "G30 BLOCKED 含 G29 阻断项", JSON.stringify(r.hardBlockers));
}

// ---- 3. G28 未 PASS → BLOCKED ----
{
  const stages = FULL_PASS.map((s) => s.id === "G28" ? { ...s, status: "PARTIAL" } : s);
  const r = judgeAdmission(stages, "PASS", 30);
  record(r.status === "BLOCKED" && r.hardBlockers.some((b) => b.includes("G28")), "G30 G28 未过 → BLOCKED", JSON.stringify(r));
}

// ---- 4. G25 未过（硬门禁缺失）→ BLOCKED ----
{
  const stages = FULL_PASS.map((s) => s.id === "G25" ? { ...s, status: "FAIL" } : s);
  const r = judgeAdmission(stages, "PASS", 30);
  record(r.status === "BLOCKED" && r.hardBlockers.some((b) => b.includes("G25")), "G30 G25 未过 → BLOCKED", JSON.stringify(r));
}

// ---- 5. G27 未过 → BLOCKED ----
{
  const stages = FULL_PASS.map((s) => s.id === "G27" ? { ...s, status: "FAIL" } : s);
  const r = judgeAdmission(stages, "PASS", 30);
  record(r.status === "BLOCKED" && r.hardBlockers.some((b) => b.includes("G27")), "G30 G27 未过 → BLOCKED", JSON.stringify(r));
}

// ---- 6. G24/G26 未过 → 不阻断（软提示）----
{
  const stages = FULL_PASS.map((s) => (s.id === "G24" || s.id === "G26") ? { ...s, status: "FAIL" } : s);
  const r = judgeAdmission(stages, "PASS", 30);
  record(r.status === "CONDITIONAL", "G30 G24/G26 未过不阻断 → CONDITIONAL", JSON.stringify(r));
  record(r.softNotes.length >= 2, "G30 G24/G26 未过记入软提示", JSON.stringify(r.softNotes));
}

// ---- 7. 多硬阻断同时命中 ----
{
  const stages = FULL_PASS.map((s) => (s.id === "G28" || s.id === "G29") ? { ...s, status: "NOT_RUN" } : s);
  const r = judgeAdmission(stages, "NOT_RUN", 5);
  record(r.status === "BLOCKED" && r.hardBlockers.length >= 2, "G30 多硬阻断（G28+G29）→ BLOCKED", JSON.stringify(r.hardBlockers));
}

console.log(`\n=== G30 单测结果：${pass} PASS / ${fail} FAIL ===`);
process.exit(fail > 0 ? 1 : 0);
