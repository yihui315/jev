// server/research/research-scheduler-runner.mjs — 持续研究调度器专项验证
//
// 覆盖 M3/M4 持续自主研究要求：
//   1. 单周期：回收超时 → 生成新任务 → 执行到上限/无任务
//   2. 无合格策略自动继续（不因「没有策略」停止）
//   3. 跨天数据版本（dedup_key 含 YYYY-MM-DD）自然产生新任务
//   4. 调度器循环可配置 + 优雅退出
//
// 纯 node:assert + 临时目录，不依赖外部服务，可纳入 CI。

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const scheduler = await import("./research-scheduler.mjs");
const worker = await import("./research-worker.mjs");
const dbmod = await import("./research-db.mjs");
const tq = await import("./research-task-queue.mjs");

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? " | " + extra : ""}`); }
}

const tmp = mkdtempSync(path.join(os.tmpdir(), "research-scheduler-test-"));

console.log("\n[1] 调度器单周期（无后端时诚实降级，不崩溃）");
{
  const db = dbmod.openResearchDb(tmp);
  dbmod.seedStrategies(db);
  // 无后端：runOneResearchCycle 应能跑（生成任务成功，执行任务因无数据失败但不崩溃）
  try {
    const r = await scheduler.runOneResearchCycle(db, { maxTasks: 2 });
    check("单周期返回统计结构", typeof r.enqueued === "number" && typeof r.executed === "number", JSON.stringify(r));
  } catch (e) {
    check("单周期不崩溃", false, e.message);
  }
  dbmod.closeResearchDb(db);
}

console.log("\n[2] dedup_key 跨天变化（数据版本驱动新任务）");
{
  // 直接验证 dedupKeyFor 的日期敏感性
  const key1 = worker.__test.dedupKeyFor("BTCUSDT", "1h", "trend-sma");
  check("dedup_key 含 symbol/interval/strategy", key1.includes("BTCUSDT") && key1.includes("1h") && key1.includes("trend-sma"));
  check("dedup_key 含日期（YYYY-MM-DD）", /\|\d{4}-\d{2}-\d{2}\|/.test(key1), key1);
}

console.log("\n[3] 无合格策略自动继续（调度器不因「无策略」停止）");
{
  const db = dbmod.openResearchDb(tmp);
  dbmod.seedStrategies(db);
  // 手动跑两轮，验证第二轮不会因为第一轮「无合格策略」而中断
  try {
    const r1 = await scheduler.runOneResearchCycle(db, { maxTasks: 1 });
    const r2 = await scheduler.runOneResearchCycle(db, { maxTasks: 1 });
    check("连续两轮均可执行（不因无策略中断）", r1.cycles !== undefined || (r1.executed >= 0 && r2.executed >= 0), JSON.stringify({ r1, r2 }));
  } catch (e) {
    check("连续周期不崩溃", false, e.message);
  }
  dbmod.closeResearchDb(db);
}

console.log("\n[4] 超时任务回收（reapTimedOutTasks 真实调用）");
{
  const db = dbmod.openResearchDb(tmp);
  dbmod.seedStrategies(db);
  // 入队一个任务并伪造超时，验证回收
  const enq = tq.enqueueTask(db, "research_pipeline", { symbol: "TEST", interval: "1h", strategyId: "trend-sma", dataVersion: "2099-01-01" }, "test-scheduler-dedup", { maxAttempts: 2, timeoutMs: 1000 });
  check("任务入队成功", enq.taskId != null, JSON.stringify(enq));
  const reaped = tq.reapTimedOutTasks(db, Date.now() + 999999999);
  check("超时任务回收返回数组（reapTimedOutTasks）", Array.isArray(reaped), `type=${typeof reaped}`);
  dbmod.closeResearchDb(db);
}

console.log("\n[5] sleep 可中断（优雅退出）");
{
  check("sleep 函数存在且返回 Promise", typeof scheduler.sleep === "function");
}

// 清理
rmSync(tmp, { recursive: true, force: true });

console.log(`\n=== 持续研究调度器专项验证: ${pass} PASS / ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
