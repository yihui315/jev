// server/research/research-scheduler.mjs — M3/M4 持续自主研究调度器
//
// 定位：把「手动跑一轮研究」变成「持续自动工作」。research-worker 的 runWorker
// 是单次批处理（生成→执行→退出），本调度器在其上叠加常驻循环，按周期驱动：
//
//   历史数据更新 → 数据质量检查 → 策略候选 → 回测 → Walk-forward → OOS
//   → 成本压力测试 → 独立评级 → 模拟准入 → （M4）Champion-Challenger
//
// 关键设计：
//   - dedup_key 含 dataVersion(YYYY-MM-DD)，跨天自动产生新任务，无需手动触发。
//   - 无合格策略时自动继续下一个周期（绝不因「没有策略」而停止研究）。
//   - 研究产出的候选策略进入 M4 准入门禁（champion-challenger），绝不自行放行。
//   - 全部研究任务/参数/数据版本/结果/失败原因持久化到 research.sqlite。
//   - 禁止降低门禁制造成交：门禁仍由 gate.mjs + champion-challenger 独立裁定。
//
// 硬约束：
//   - 本调度器只「研究」不「放行」：准入结论由确定性门禁签发，AI/研究角色不自签。
//   - 数据不完整时 HOLD，不伪造结果。
//   - 循环间隔可配置（默认 10 分钟），避免对权威后端造成压力。

import { openResearchDb, closeResearchDb, seedStrategies } from "./research-db.mjs";
import { generateTasks, executeOneTask } from "./research-worker.mjs";
import { reapTimedOutTasks } from "./research-task-queue.mjs";

const DEFAULT_INTERVAL_MS = Number(process.env.JCC_RESEARCH_INTERVAL_MS || 10 * 60 * 1000); // 默认 10 分钟
const MAX_CYCLES = Number(process.env.JCC_RESEARCH_MAX_CYCLES || 0); // 0 = 无限
const MAX_TASKS_PER_CYCLE = Number(process.env.JCC_RESEARCH_MAX_TASKS || 0); // 0 = 不限

const nowIso = () => new Date().toISOString();

/**
 * 单个研究周期：回收超时任务 → 生成新任务（按新数据版本）→ 执行到上限/无任务。
 * @returns { enqueued, deduplicated, executed, budgetExceeded }
 */
async function runOneResearchCycle(db, opts = {}) {
  // 1. 回收超时任务（租约过期 → 重新入队）
  const reaped = reapTimedOutTasks(db);
  if (reaped.length > 0) console.log(`[scheduler] 超时任务回收: ${reaped.length}`);

  // 2. 生成任务（幂等去重；跨天 dataVersion 变化自动产生新任务）
  const gen = generateTasks(db);
  if (gen.enqueued > 0) console.log(`[scheduler] 新任务入队: enqueued=${gen.enqueued} deduplicated=${gen.deduplicated}`);

  // 3. 执行任务（直到无任务或达到上限或超预算）
  let executed = 0;
  let budgetExceeded = false;
  const maxTasks = opts.maxTasks ?? MAX_TASKS_PER_CYCLE;
  while (true) {
    if (maxTasks > 0 && executed >= maxTasks) break;
    const r = await executeOneTask(db);
    if (!r) break; // 无任务可认领
    executed++;
    if (r.status === "budget_exceeded") { budgetExceeded = true; break; }
  }

  return { enqueued: gen.enqueued, deduplicated: gen.deduplicated, executed, budgetExceeded };
}

/**
 * 持续研究主循环：按周期运行研究，永不因「无合格策略」停止。
 * @param runtimeDir 运行时目录（含 research.sqlite）
 * @param opts { intervalMs, maxCycles, maxTasksPerCycle }
 */
export async function runScheduler(runtimeDir, opts = {}) {
  const db = openResearchDb(runtimeDir);
  seedStrategies(db); // 幂等 seed 策略（确保外键约束成立）

  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const maxCycles = opts.maxCycles ?? MAX_CYCLES;

  const stats = { cycles: 0, totalEnqueued: 0, totalExecuted: 0, budgetExceeded: false, startedAt: nowIso() };

  console.log(`[scheduler] 持续研究启动 intervalMs=${intervalMs} maxCycles=${maxCycles || "无限"}`);

  try {
    while (true) {
      stats.cycles++;
      const cycleStart = Date.now();
      console.log(`[scheduler] === 周期 #${stats.cycles} 开始 ${nowIso()} ===`);

      let result;
      try {
        result = await runOneResearchCycle(db, { maxTasks: opts.maxTasksPerCycle });
        stats.totalEnqueued += result.enqueued;
        stats.totalExecuted += result.executed;
        if (result.budgetExceeded) stats.budgetExceeded = true;
      } catch (e) {
        console.error(`[scheduler] 周期 #${stats.cycles} 异常: ${e.message}`);
        result = { executed: 0, enqueued: 0, deduplicated: 0, budgetExceeded: false };
      }

      const cycleMs = Date.now() - cycleStart;
      console.log(`[scheduler] 周期 #${stats.cycles} 完成: 执行=${result.executed} 入队=${result.enqueued} 耗时=${cycleMs}ms`);

      // 终止条件：达到最大周期数
      if (maxCycles > 0 && stats.cycles >= maxCycles) {
        console.log(`[scheduler] 达到最大周期数 ${maxCycles}，正常退出`);
        break;
      }

      // 等待下一个周期（可中断）
      await sleep(intervalMs);
    }
  } finally {
    closeResearchDb(db);
  }

  stats.finishedAt = nowIso();
  console.log(`[scheduler] 持续研究结束: 周期=${stats.cycles} 总执行=${stats.totalExecuted} 超预算=${stats.budgetExceeded}`);
  return stats;
}

function sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    // 允许 SIGINT/SIGTERM 优雅退出
    const stop = () => { clearTimeout(t); resolve(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

// CLI 入口：node server/research/research-scheduler.mjs [runtimeDir]
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("research-scheduler.mjs");
if (isDirectRun) {
  const runtimeDir = process.argv[2] || (import.meta.dirname.replace(/[/\\]server[/\\]research$/, "") + "/runtime");
  runScheduler(runtimeDir)
    .then((stats) => {
      console.log(`\n=== 持续研究调度器结束 ===`);
      console.log(JSON.stringify(stats, null, 2));
      process.exit(0);
    })
    .catch((e) => {
      console.error("SCHEDULER FATAL:", e.message);
      process.exit(1);
    });
}

export { runOneResearchCycle, DEFAULT_INTERVAL_MS, MAX_CYCLES, sleep };
export const __test = { runOneResearchCycle, runScheduler, DEFAULT_INTERVAL_MS, sleep };
