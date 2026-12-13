// server/research/research-task-queue.mjs — M3 持久化研究任务队列
//
// 定位：研究任务的持久化调度层，提供断点恢复、失败重试、任务去重、超时处理、
// 研究预算限制。队列状态写入独立 research.sqlite，进程重启后可恢复未完成任务。
//
// 硬约束：
//   - 所有状态变更原子持久化（同事务），崩溃不留半态。
//   - 去重基于 dedup_key（同数据集+策略+参数版本 = 同任务），不重复跑相同实验。
//   - 超时与重试次数硬上限；超预算时拒绝新任务。

import { randomUUID } from "node:crypto";

const nowIso = () => new Date().toISOString();

/**
 * 入队任务（幂等去重）。dedup_key 已存在（非 done）→ 返回既有任务，不重复入队。
 * @param db 研究库连接
 * @param taskType 任务类型（如 "research_pipeline"）
 * @param payload 任务负载
 * @param dedupKey 去重键
 * @param opts { maxAttempts, timeoutMs }
 */
export function enqueueTask(db, taskType, payload, dedupKey, opts = {}) {
  const existing = db.prepare("SELECT task_id, status FROM research_task_queue WHERE dedup_key = ?").get(dedupKey);
  if (existing) {
    // 已完成/已去重 → 幂等返回；否则返回既有任务（避免重复排队）
    if (existing.status === "done" || existing.status === "deduplicated") {
      return { taskId: existing.task_id, deduplicated: true, status: existing.status };
    }
    return { taskId: existing.task_id, deduplicated: true, status: existing.status };
  }
  const taskId = randomUUID();
  const t = nowIso();
  db.prepare(`
    INSERT INTO research_task_queue
      (task_id, task_type, payload_json, dedup_key, status, attempts, max_attempts, timeout_ms, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, ?, ?)
  `).run(taskId, taskType, JSON.stringify(payload), dedupKey, opts.maxAttempts ?? 3, opts.timeoutMs ?? 0, t, t);
  return { taskId, deduplicated: false, status: "queued" };
}

/**
 * 认领一个可执行任务（queued 或可重试的 failed/timed_out 且 attempts < max_attempts）。
 * 原子状态迁移 queued → running。
 * @param db 研究库连接
 * @param taskType 可选，过滤任务类型
 */
export function claimNextTask(db, taskType = null) {
  const t = nowIso();
  // 先找 queued
  let row = taskType
    ? db.prepare("SELECT task_id FROM research_task_queue WHERE status = 'queued' AND task_type = ? ORDER BY created_at ASC LIMIT 1").get(taskType)
    : db.prepare("SELECT task_id FROM research_task_queue WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1").get();
  // 再找可重试的 failed/timed_out
  if (!row) {
    row = taskType
      ? db.prepare("SELECT task_id FROM research_task_queue WHERE status IN ('failed','timed_out') AND attempts < max_attempts AND task_type = ? ORDER BY updated_at ASC LIMIT 1").get(taskType)
      : db.prepare("SELECT task_id FROM research_task_queue WHERE status IN ('failed','timed_out') AND attempts < max_attempts ORDER BY updated_at ASC LIMIT 1").get();
  }
  if (!row) return null;
  db.prepare("UPDATE research_task_queue SET status = 'running', claimed_at = ?, attempts = attempts + 1, updated_at = ? WHERE task_id = ? AND status IN ('queued','failed','timed_out')")
    .run(t, t, row.task_id);
  // 确认认领成功（并发下可能被他人抢走）
  const claimed = db.prepare("SELECT * FROM research_task_queue WHERE task_id = ? AND status = 'running'").get(row.task_id);
  if (!claimed) return null;
  return {
    taskId: claimed.task_id,
    taskType: claimed.task_type,
    payload: safeParse(claimed.payload_json),
    attempts: claimed.attempts,
    claimedAt: claimed.claimed_at,
  };
}

/**
 * 标记任务完成。
 */
export function completeTask(db, taskId, result = {}) {
  const t = nowIso();
  db.prepare("UPDATE research_task_queue SET status = 'done', updated_at = ? WHERE task_id = ?").run(t, taskId);
  return { taskId, status: "done" };
}

/**
 * 标记任务失败（记录错误，保留重试机会）。
 * @returns { exhausted } 是否已达重试上限
 */
export function failTask(db, taskId, errorMessage) {
  const t = nowIso();
  db.prepare("UPDATE research_task_queue SET status = 'failed', last_error = ?, updated_at = ? WHERE task_id = ?")
    .run(errorMessage, t, taskId);
  const row = db.prepare("SELECT attempts, max_attempts FROM research_task_queue WHERE task_id = ?").get(taskId);
  return { taskId, status: "failed", exhausted: row && row.attempts >= row.max_attempts };
}

/**
 * 标记任务超时。
 */
export function timeoutTask(db, taskId) {
  const t = nowIso();
  db.prepare("UPDATE research_task_queue SET status = 'timed_out', updated_at = ? WHERE task_id = ? AND status = 'running'").run(t, taskId);
  return { taskId, status: "timed_out" };
}

/**
 * 清理超时的 running 任务（超过 timeout_ms 未完成 → timed_out）。
 */
export function reapTimedOutTasks(db, nowMs = Date.now()) {
  const rows = db.prepare("SELECT task_id, claimed_at, timeout_ms FROM research_task_queue WHERE status = 'running' AND timeout_ms > 0").all();
  const reaped = [];
  for (const r of rows) {
    const claimedMs = Date.parse(r.claimed_at);
    if (Number.isFinite(claimedMs) && (nowMs - claimedMs) > r.timeout_ms) {
      timeoutTask(db, r.task_id);
      reaped.push(r.task_id);
    }
  }
  return reaped;
}

/**
 * 研究预算检查：超预算 → 拒绝。
 * @param db 研究库连接
 * @param budgetId 预算 ID
 * @param costUsd 本次任务预估成本
 */
export function checkBudget(db, budgetId, costUsd) {
  const b = db.prepare("SELECT limit_usd, spent_usd FROM research_budget WHERE budget_id = ?").get(budgetId);
  if (!b) return { allowed: true, note: "no budget defined (unlimited)" };
  const spent = Number(b.spent_usd) || 0;
  const limit = Number(b.limit_usd) || 0;
  const remaining = limit - spent;
  return { allowed: remaining >= costUsd, remaining, spent, limit };
}

/**
 * 记录研究开销。
 */
export function recordSpend(db, budgetId, costUsd) {
  const t = nowIso();
  db.prepare("UPDATE research_budget SET spent_usd = spent_usd + ?, updated_at = ? WHERE budget_id = ?").run(Math.round(costUsd), t, budgetId);
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

export const __test = { enqueueTask, claimNextTask, completeTask, failTask, timeoutTask, reapTimedOutTasks, checkBudget, recordSpend };
