// server/research/research-worker.mjs — M3 自主研究工厂 Worker
//
// 定位：把「任务生成 → 持久化入队 → Worker 认领 → 八阶段 Pipeline 执行 → 结果落库 →
// 策略评级 → 下一任务」串成一条可独立常驻运行的研究闭环。
//
// 与 pipeline.mjs（单次流水线）的区别：本 Worker 是常驻调度层，负责：
//   - 任务生成（为每个 symbol × interval × 策略生成研究任务，dedup 去重）
//   - 持久化认领（进程重启后从未完成任务继续，不重跑已完成实验）
//   - 八阶段 pipeline 执行（复用 runResearchPipeline）
//   - 结果落库（research_experiments / research_strategy_results）
//   - 策略评级归档（含失败策略，失败也是正常研究结果）
//   - 超时、租约、预算控制
//
// 硬约束：
//   - 研究结果绝不写入交易账本（独立 research.sqlite）。
//   - 不强制任何策略通过：评级 PASS 也只是候选，准入由 G25/Champion-Challenger 决定。
//   - 实验去重：同 dedup_key 不重复跑；进程重启后未完成任务自动恢复。
//   - 超预算停止；无合格策略是正常研究结果，不是失败。

import { randomUUID } from "node:crypto";
import { openResearchDb, closeResearchDb, researchDbPath } from "./research-db.mjs";
import {
  enqueueTask, claimNextTask, completeTask, failTask, reapTimedOutTasks, checkBudget, recordSpend,
} from "./research-task-queue.mjs";
import { runResearchPipeline } from "./pipeline.mjs";
import { STRATEGIES } from "./strategies/index.mjs";

const nowIso = () => new Date().toISOString();

// 研究范围（默认；可被环境变量覆盖）
const SYMBOLS = (process.env.JCC_RESEARCH_SYMBOLS || "BTCUSDT,ETHUSDT").split(",").map((s) => s.trim()).filter(Boolean);
const INTERVALS = (process.env.JCC_RESEARCH_INTERVALS || "1h").split(",").map((s) => s.trim()).filter(Boolean);
const KLINE_LIMIT = Number(process.env.JCC_RESEARCH_KLINE_LIMIT || 500);
const BUDGET_ID = process.env.JCC_RESEARCH_BUDGET_ID || "research-default";
const MAX_TASKS_PER_RUN = Number(process.env.JCC_RESEARCH_MAX_TASKS || 0); // 0 = 不限

/**
 * 计算任务 dedup_key：同 symbol + interval + 数据版本 + 策略 + 参数版本 = 同任务。
 * 数据版本用「当日」粗粒度（真实数据源会随时间漂移，同一天内不重复跑）。
 */
function dedupKeyFor(symbol, interval, strategyId) {
  const dataVersion = new Date().toISOString().slice(0, 10); // YYYY-MM-DD 数据版本
  return `${symbol}|${interval}|${dataVersion}|${strategyId}|v1`;
}

/**
 * 生成研究任务：为每个 symbol × interval × 策略 入队一个 pipeline 任务。
 * 幂等：同 dedup_key 不重复入队（去重）。
 * @returns { enqueued, deduplicated, total } 统计
 */
export function generateTasks(db) {
  let enqueued = 0;
  let deduplicated = 0;
  for (const symbol of SYMBOLS) {
    for (const interval of INTERVALS) {
      for (const s of STRATEGIES) {
        const dedupKey = dedupKeyFor(symbol, interval, s.id);
        const payload = { symbol, interval, limit: KLINE_LIMIT, strategyId: s.id, dataVersion: new Date().toISOString().slice(0, 10) };
        const r = enqueueTask(db, "research_pipeline", payload, dedupKey, { maxAttempts: 2, timeoutMs: 5 * 60 * 1000 });
        if (r.deduplicated) deduplicated++;
        else enqueued++;
      }
    }
  }
  return { enqueued, deduplicated, total: enqueued + deduplicated };
}

/**
 * 记录一次实验到研究库（research_experiments + research_strategy_results）。
 * 失败策略也归档（失败是正常研究结果）。
 */
function recordExperiment(db, taskPayload, result, status) {
  const t = nowIso();
  const experimentId = randomUUID();
  const datasetId = `ds-${taskPayload.symbol}-${taskPayload.interval}-${taskPayload.dataVersion}`;
  const timeline = result?.timeline || {};

  // 数据集（幂等 upsert）—— 12 列，字段对齐 pipeline 返回结构
  // pipeline.timeline = { bars, isReal, source, sha256 }，无 series/window 边界；
  // window_from/window_to 诚实传 null（不伪造时间边界）。
  db.prepare(`
    INSERT INTO research_datasets (dataset_id, symbol, interval, source, source_url, data_version, bars_count, window_from, window_to, input_sha256, quality_json, is_real, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(dataset_id) DO NOTHING
  `).run(
    datasetId, taskPayload.symbol, taskPayload.interval,
    timeline.source || "JEV backend (Binance REST)", null,
    taskPayload.dataVersion, timeline.bars || 0,
    null, null,
    timeline.sha256 || null,
    JSON.stringify(result?.quality || {}), 1, t,
  );

  // 实验记录
  db.prepare(`
    INSERT INTO research_experiments (experiment_id, dataset_id, strategy_id, params_version, regime_json, status, started_at, finished_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    experimentId, datasetId, taskPayload.strategyId, "v1",
    JSON.stringify(result?.regimeDistribution || {}), status, t, t, t,
  );

  // 策略结果归档（每个策略一条）
  const stratResult = (result?.strategies || []).find((s) => s.strategyId === taskPayload.strategyId);
  if (stratResult) {
    db.prepare(`
      INSERT INTO research_strategy_results (result_id, experiment_id, strategy_id, params_json, full_backtest_json, oos_json, oos_passed, overfit, rating_json, computed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), experimentId, taskPayload.strategyId,
      JSON.stringify(stratResult.params || {}),
      JSON.stringify(stratResult.fullBacktest || {}),
      JSON.stringify(stratResult.oos || {}),
      stratResult.oosPassed ? 1 : 0,
      stratResult.overfit ? 1 : 0,
      JSON.stringify(stratResult.rating || {}),
      t,
    );
  }

  return experimentId;
}

/**
 * 执行单个研究任务：认领 → pipeline → 落库 → 完成。
 * @returns { taskId, status, experimentId, strategies } 或 null（无任务可认领）
 */
export async function executeOneTask(db) {
  // 先清理超时的 running 任务（租约回收）
  reapTimedOutTasks(db);

  const task = claimNextTask(db, "research_pipeline");
  if (!task) return null;

  const payload = task.payload || {};
  // 单次 pipeline 估算成本：1 分（0.01 美元）。本地确定性研究无付费 LLM 调用，
  // 成本单位统一为「分」（整数），与 research_budget.limit_usd/spent_usd 的整数语义一致，
  // 避免 Math.round(0.01)=0 导致记账永不累加、预算控制形同虚设。
  const costUsdCents = 1;

  try {
    // 预算检查：超预算 → 拒绝执行，标记失败并停止
    const budget = checkBudget(db, BUDGET_ID, costUsdCents);
    if (!budget.allowed) {
      failTask(db, task.taskId, `BUDGET_EXCEEDED: remaining=${budget.remaining} cost=${costUsdCents}`);
      return { taskId: task.taskId, status: "budget_exceeded", budget };
    }

    // 执行八阶段 pipeline（真实历史数据研究）
    const result = await runResearchPipeline(payload.symbol, payload.interval, payload.limit ?? KLINE_LIMIT);

    // 结果落库（含失败策略）
    const experimentId = recordExperiment(db, payload, result, result.status === "COMPLETE" ? "completed" : "failed");

    // 记账 + 完成任务
    recordSpend(db, BUDGET_ID, costUsdCents);
    completeTask(db, task.taskId, { experimentId });

    return {
      taskId: task.taskId, status: "completed", experimentId,
      symbol: payload.symbol, interval: payload.interval, strategyId: payload.strategyId,
      dataQualityOk: result?.quality?.ok ?? false,
      strategies: (result?.strategies || []).map((s) => ({
        strategyId: s.strategyId, oosPassed: s.oosPassed, overfit: s.overfit,
        grade: s.rating?.grade, score: s.rating?.score,
      })),
    };
  } catch (e) {
    failTask(db, task.taskId, String(e && e.message || e).slice(0, 500));
    return { taskId: task.taskId, status: "failed", error: String(e && e.message || e) };
  }
}

/**
 * Worker 主循环：生成任务 → 循环执行直到无任务或达到上限。
 * @param runtimeDir 运行时目录
 * @param opts { generate, maxTasks } 是否先生成任务、单次运行任务上限
 */
export async function runWorker(runtimeDir, opts = {}) {
  const db = openResearchDb(runtimeDir);
  const results = [];

  try {
    // 1. 任务生成（幂等去重）
    if (opts.generate !== false) {
      const gen = generateTasks(db);
      console.log(`[worker] 任务生成: enqueued=${gen.enqueued} deduplicated=${gen.deduplicated}`);
    }

    // 2. 循环执行
    let count = 0;
    const maxTasks = opts.maxTasks ?? MAX_TASKS_PER_RUN;
    while (true) {
      if (maxTasks > 0 && count >= maxTasks) break;
      const r = await executeOneTask(db);
      if (!r) break; // 无任务可认领
      results.push(r);
      count++;
      console.log(`[worker] task=${r.taskId} status=${r.status} symbol=${r.symbol || "-"} strategy=${r.strategyId || "-"}`);
      if (r.status === "budget_exceeded") break; // 超预算 → 停止
    }
  } finally {
    closeResearchDb(db);
  }

  return { results, tasksExecuted: results.length, budgetExceeded: results.some((r) => r.status === "budget_exceeded") };
}

// CLI 入口：node server/research/research-worker.mjs [runtimeDir]
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("research-worker.mjs");
if (isDirectRun) {
  const __here = import.meta.dirname;
  const runtimeDir = process.argv[2] || (import.meta.dirname.replace(/[/\\]server[/\\]research$/, "") + "/runtime");
  runWorker(runtimeDir)
    .then((r) => {
      console.log(`\n=== 研究 Worker 完成: ${r.tasksExecuted} 任务执行，超预算=${r.budgetExceeded} ===`);
      process.exit(0);
    })
    .catch((e) => {
      console.error("WORKER FATAL:", e.message);
      process.exit(1);
    });
}

export const __test = { generateTasks, executeOneTask, recordExperiment, runWorker, dedupKeyFor };
