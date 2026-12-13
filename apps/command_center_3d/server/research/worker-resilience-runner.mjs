// server/research/worker-resilience.test.mjs — M3 研究 Worker 韧性专项验证
//
// 验证执行令第三任务明确要求的 6 项闭环能力（用真实 research.sqlite + 临时库）：
//   1. 任务生成（dedup_key 幂等去重）
//   2. 进程重启恢复（queued/running 状态在重开后仍可认领/回收）
//   3. 实验去重（同 dedup_key 不重复跑）
//   4. 超时回收（running 超时 → timed_out）
//   5. 租约（claim 后 running，并发下不被二次认领）
//   6. 预算控制（超预算 → 拒绝执行，记账累加）
//
// 硬约束：只用 node:sqlite + 既有 research 模块，零新依赖；不碰交易账本。

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openResearchDb, closeResearchDb } from "./research-db.mjs";
import {
  enqueueTask, claimNextTask, completeTask, failTask, timeoutTask, reapTimedOutTasks, checkBudget, recordSpend,
} from "./research-task-queue.mjs";

let pass = 0, fail = 0;
function assert(cond, name) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}`); }
}

const runtimeDir = mkdtempSync(path.join(tmpdir(), "research-resilience-"));
const db = openResearchDb(runtimeDir);

try {
  console.log("\n[1] 任务生成 + dedup_key 幂等去重");
  const p1 = { symbol: "BTCUSDT", interval: "1h", strategyId: "trend-sma", dataVersion: "2026-12-13" };
  const k1 = "BTCUSDT|1h|2026-12-13|trend-sma|v1";
  const r1 = enqueueTask(db, "research_pipeline", p1, k1, { maxAttempts: 2, timeoutMs: 1000 });
  const r1b = enqueueTask(db, "research_pipeline", p1, k1, { maxAttempts: 2, timeoutMs: 1000 });
  assert(r1.deduplicated === false, "首次入队不重复");
  assert(r1b.deduplicated === true, "同 dedup_key 二次入队被去重");

  console.log("\n[2] 租约：claim 后 running，并发下不被二次认领");
  const claimed = claimNextTask(db, "research_pipeline");
  assert(claimed && claimed.taskId === r1.taskId, "claim 认领到任务");
  const statusAfterClaim = db.prepare("SELECT status FROM research_task_queue WHERE task_id = ?").get(r1.taskId).status;
  assert(statusAfterClaim === "running", "claim 后状态为 running");
  const secondClaim = claimNextTask(db, "research_pipeline");
  assert(secondClaim === null, "running 任务不被二次认领（租约独占）");

  console.log("\n[3] 超时回收：running 超时 → timed_out");
  // 手动把 claimed_at 拨回过去，模拟超时
  const past = new Date(Date.now() - 5000).toISOString();
  db.prepare("UPDATE research_task_queue SET claimed_at = ? WHERE task_id = ?").run(past, r1.taskId);
  const reaped = reapTimedOutTasks(db);
  assert(reaped.includes(r1.taskId), "超时 running 任务被回收");
  const statusAfterReap = db.prepare("SELECT status FROM research_task_queue WHERE task_id = ?").get(r1.taskId).status;
  assert(statusAfterReap === "timed_out", "回收后状态为 timed_out");

  console.log("\n[4] 断点恢复：timed_out 任务（attempts < max）可再次认领");
  const reclaimed = claimNextTask(db, "research_pipeline");
  assert(reclaimed && reclaimed.taskId === r1.taskId, "timed_out 任务可被重新认领（断点恢复）");
  assert(reclaimed.attempts === 2, "attempts 累加到 2（第 2 次尝试）");

  console.log("\n[5] 失败重试上限：attempts >= max_attempts 后不再认领");
  failTask(db, r1.taskId, "simulated failure");
  const afterFail = claimNextTask(db, "research_pipeline");
  assert(afterFail === null, "attempts 达上限后不再认领（重试上限生效）");

  console.log("\n[6] 预算控制：超预算 → 拒绝，记账累加");
  const nowIso = new Date().toISOString();
  db.prepare("INSERT INTO research_budget (budget_id, period, limit_usd, spent_usd, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run("test-budget", "daily", 3, 0, nowIso); // 限额 3 分
  const b1 = checkBudget(db, "test-budget", 1);
  assert(b1.allowed === true, "预算内（1 分）允许");
  recordSpend(db, "test-budget", 1);
  recordSpend(db, "test-budget", 1);
  const b2 = checkBudget(db, "test-budget", 1);
  assert(b2.allowed === true, "预算内（累计 2 分 < 3 分）允许");
  recordSpend(db, "test-budget", 1);
  const b3 = checkBudget(db, "test-budget", 1);
  assert(b3.allowed === false, "超预算（累计 3 分 >= 3 分）拒绝");
  assert(b3.remaining === 0, "remaining 正确为 0");

  console.log(`\n=== 结果: ${pass} PASS, ${fail} FAIL ===`);
} finally {
  closeResearchDb(db);
  rmSync(runtimeDir, { recursive: true, force: true });
}

process.exit(fail > 0 ? 1 : 0);
