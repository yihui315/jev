// M3 自主研究工厂测试：独立 research 数据库 + 任务队列（断点恢复/重试/去重/超时/预算）

import { openResearchDb, closeResearchDb, researchDbPath } from "../server/research/research-db.mjs";
import { enqueueTask, claimNextTask, completeTask, failTask, timeoutTask, reapTimedOutTasks, checkBudget, recordSpend } from "../server/research/research-task-queue.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, rmSync, existsSync } from "node:fs";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail}`); }
}

const runtimeDir = join(tmpdir(), "m3_research_test_" + Date.now());
mkdirSync(runtimeDir, { recursive: true });

console.log("=== M3 自主研究工厂验收 ===");

// 1. 独立 research.sqlite 建立（不与交易账本同文件）
{
  const db = openResearchDb(runtimeDir);
  const dbPath = researchDbPath(runtimeDir);
  check("research.sqlite 独立文件建立", existsSync(dbPath), dbPath);
  check("文件名不含 trading_desk", !dbPath.includes("trading_desk"), dbPath);

  // 表存在性
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
  const REQUIRED = [
    "strategy_versions", "research_runs", "backtest_results", "oos_results",
    "research_datasets", "research_experiments", "research_strategy_results",
    "validation_receipts", "research_task_queue", "strategy_lifecycle_events", "research_budget",
  ];
  for (const t of REQUIRED) check(`表 ${t} 存在`, tables.includes(t));
  check("research 库不含 paper_orders（交易账本表隔离）", !tables.includes("paper_orders"));
  closeResearchDb(db);
}

// 2. 任务队列：入队 → 认领 → 完成
{
  const db = openResearchDb(runtimeDir);
  const r1 = enqueueTask(db, "research_pipeline", { symbol: "BTCUSDT", interval: "1h" }, "BTCUSDT|1h|v1");
  check("入队任务", r1.status === "queued" && !r1.deduplicated, JSON.stringify(r1));

  const claimed = claimNextTask(db, "research_pipeline");
  check("认领任务", claimed && claimed.taskId === r1.taskId && claimed.attempts === 1, JSON.stringify(claimed));

  completeTask(db, r1.taskId);
  const done = db.prepare("SELECT status FROM research_task_queue WHERE task_id = ?").get(r1.taskId);
  check("任务完成", done.status === "done");
  closeResearchDb(db);
}

// 3. 去重：相同 dedup_key 不重复入队
{
  const db = openResearchDb(runtimeDir);
  const r1 = enqueueTask(db, "research_pipeline", { symbol: "ETHUSDT" }, "ETHUSDT|1h|v1");
  const r2 = enqueueTask(db, "research_pipeline", { symbol: "ETHUSDT" }, "ETHUSDT|1h|v1");
  check("相同 dedup_key 去重", r1.taskId === r2.taskId && r2.deduplicated === true, JSON.stringify(r2));
  closeResearchDb(db);
}

// 4. 失败重试：attempts < max_attempts 可重新认领（独立 DB 隔离）
{
  const dir = join(tmpdir(), "m3_retry_" + Date.now());
  mkdirSync(dir, { recursive: true });
  const db = openResearchDb(dir);
  const r = enqueueTask(db, "research_pipeline", { symbol: "BTCUSDT" }, "retry-test|v1", { maxAttempts: 3 });
  const c1 = claimNextTask(db);
  const f = failTask(db, c1.taskId, "transient error");
  check("首次失败 attempts=1 未耗尽", f.exhausted === false, JSON.stringify(f));
  const c2 = claimNextTask(db);
  check("失败后可重试认领", c2 && c2.taskId === r.taskId && c2.attempts === 2, JSON.stringify(c2));
  closeResearchDb(db);
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}

// 5. 重试耗尽（独立 DB 隔离）
{
  const dir = join(tmpdir(), "m3_exhaust_" + Date.now());
  mkdirSync(dir, { recursive: true });
  const db = openResearchDb(dir);
  const r = enqueueTask(db, "research_pipeline", { symbol: "SOLUSDT" }, "exhaust-test|v1", { maxAttempts: 2 });
  let c = claimNextTask(db); failTask(db, c.taskId, "e1");
  c = claimNextTask(db); const f = failTask(db, c.taskId, "e2");
  check("重试耗尽 exhausted=true", f.exhausted === true, JSON.stringify(f));
  const c3 = claimNextTask(db);
  check("耗尽后不再认领", c3 === null, JSON.stringify(c3));
  closeResearchDb(db);
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}

// 6. 断点恢复：进程重启后（重新打开 DB）能恢复未完成任务（独立 DB 隔离）
{
  const dir = join(tmpdir(), "m3_recover_" + Date.now());
  mkdirSync(dir, { recursive: true });
  const db1 = openResearchDb(dir);
  const r = enqueueTask(db1, "research_pipeline", { symbol: "DOGEUSDT" }, "recover-test|v1");
  closeResearchDb(db1); // 模拟重启

  const db2 = openResearchDb(dir);
  const claimed = claimNextTask(db2);
  check("重启后恢复未完成任务", claimed && claimed.taskId === r.taskId, JSON.stringify(claimed));
  closeResearchDb(db2);
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}

// 7. 超时回收（独立 DB 隔离）
{
  const dir = join(tmpdir(), "m3_timeout_" + Date.now());
  mkdirSync(dir, { recursive: true });
  const db = openResearchDb(dir);
  const r = enqueueTask(db, "research_pipeline", { symbol: "XRPUSDT" }, "timeout-test|v1", { timeoutMs: 100 });
  const claimed = claimNextTask(db);
  // 手动把 claimed_at 设到 2 分钟前，模拟超时
  db.prepare("UPDATE research_task_queue SET claimed_at = ? WHERE task_id = ?").run(new Date(Date.now() - 120000).toISOString(), r.taskId);
  const reaped = reapTimedOutTasks(db);
  check("超时任务回收", reaped.includes(r.taskId), JSON.stringify(reaped));
  const row = db.prepare("SELECT status FROM research_task_queue WHERE task_id = ?").get(r.taskId);
  check("回收后状态 timed_out", row.status === "timed_out");
  closeResearchDb(db);
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}

// 8. 预算限制
{
  const db = openResearchDb(runtimeDir);
  db.prepare("INSERT OR REPLACE INTO research_budget (budget_id, period, limit_usd, spent_usd, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run("research-2026-12", "2026-12", 100, 90, new Date().toISOString());
  const b1 = checkBudget(db, "research-2026-12", 5);
  check("预算内允许", b1.allowed === true && b1.remaining === 10, JSON.stringify(b1));
  const b2 = checkBudget(db, "research-2026-12", 20);
  check("超预算拒绝", b2.allowed === false, JSON.stringify(b2));
  recordSpend(db, "research-2026-12", 5);
  const b3 = checkBudget(db, "research-2026-12", 6);
  check("记账后余额更新", b3.remaining === 5, JSON.stringify(b3));
  closeResearchDb(db);
}

// 清理
try { rmSync(runtimeDir, { recursive: true, force: true }); } catch {}

console.log(`\n=== M3 自主研究工厂验收: ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
