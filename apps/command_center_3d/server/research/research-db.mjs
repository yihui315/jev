// server/research/research-db.mjs — M3 独立研究数据库（research.sqlite）
//
// 定位：研究工厂的独立持久化层。与权威交易账本（trading_desk.sqlite）物理分离，
// 研究数据绝不写入交易账本，交易账本也绝不承载研究中间态。
//
// 硬约束：
//   - 复用 0004 迁移已定义的策略域表结构（strategy_versions/research_runs/
//     backtest_results/oos_results/risk_rejections/daily_performance），不重复造轮子。
//   - 新增 research 专属表（研究数据集/实验/任务队列/策略生命周期/验证凭证）。
//   - 全部表 IF NOT EXISTS 幂等，可在重启后安全重复执行。
//   - 定点 1e8 与主账本一致；时间戳 ISO-8601 UTC TEXT。

import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { STRATEGIES } from "./strategies/index.mjs";

const RESEARCH_DB_NAME = "research.sqlite";

const nowIso = () => new Date().toISOString();

/**
 * 解析研究数据库路径（默认 server/runtime/research.sqlite，可被 JCC_RESEARCH_DB 覆盖）。
 */
export function researchDbPath(runtimeDir) {
  const override = process.env.JCC_RESEARCH_DB;
  if (override) return path.resolve(override);
  return path.join(runtimeDir, RESEARCH_DB_NAME);
}

/**
 * 打开（必要时初始化）研究数据库。
 * @param runtimeDir 运行时目录
 * @returns DatabaseSync 实例（已建表）
 */
export function openResearchDb(runtimeDir) {
  mkdirSync(runtimeDir, { recursive: true });
  const dbPath = researchDbPath(runtimeDir);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrateResearch(db);
  seedStrategies(db);
  return db;
}

/**
 * 研究库建表（幂等）。策略域表复用 0004 schema；研究专属表为 M3 新增。
 */
export function migrateResearch(db) {
  // ---- 策略域表（与 0004 迁移一致，物理上独立于交易账本） ----
  db.exec(`
    CREATE TABLE IF NOT EXISTS strategy_versions (
      strategy_id TEXT PRIMARY KEY NOT NULL,
      version TEXT NOT NULL,
      name TEXT NOT NULL,
      family TEXT NOT NULL,
      source TEXT NOT NULL,
      source_sha256 TEXT NOT NULL,
      params_json TEXT NOT NULL DEFAULT '{}',
      lifecycle TEXT NOT NULL DEFAULT 'candidate'
        CHECK (lifecycle IN ('candidate','backtest','oos','paper','suspended','retired')),
      frozen INTEGER NOT NULL DEFAULT 0 CHECK (frozen IN (0,1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS research_runs (
      run_id TEXT PRIMARY KEY NOT NULL,
      strategy_id TEXT NOT NULL,
      strategy_version TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'recorded'
        CHECK (status IN ('recorded','verified','failed','suspended')),
      symbols_json TEXT NOT NULL DEFAULT '[]',
      window_from TEXT,
      window_to TEXT,
      input_sha256 TEXT,
      engine_sha256 TEXT,
      note TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(strategy_id) REFERENCES strategy_versions(strategy_id)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS backtest_results (
      result_id TEXT PRIMARY KEY NOT NULL,
      run_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 0,
      metrics_json TEXT NOT NULL DEFAULT '{}',
      strategy_pass INTEGER NOT NULL DEFAULT 0 CHECK (strategy_pass IN (0,1)),
      verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0,1)),
      verification_note TEXT,
      computed_at TEXT NOT NULL,
      FOREIGN KEY(run_id) REFERENCES research_runs(run_id),
      FOREIGN KEY(strategy_id) REFERENCES strategy_versions(strategy_id)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS oos_results (
      result_id TEXT PRIMARY KEY NOT NULL,
      run_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      folds INTEGER NOT NULL DEFAULT 0,
      oos_trades INTEGER NOT NULL DEFAULT 0,
      oos_win_rate INTEGER NOT NULL DEFAULT 0,
      oos_profit_factor INTEGER NOT NULL DEFAULT 0,
      oos_pass INTEGER NOT NULL DEFAULT 0 CHECK (oos_pass IN (0,1)),
      verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0,1)),
      verification_note TEXT,
      computed_at TEXT NOT NULL,
      FOREIGN KEY(run_id) REFERENCES research_runs(run_id),
      FOREIGN KEY(strategy_id) REFERENCES strategy_versions(strategy_id)
    );
  `);

  // ---- M3 研究专属表 ----
  // 研究数据集：真实历史行情的数据版本管理（不同数据版本不可混用）
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_datasets (
      dataset_id TEXT PRIMARY KEY NOT NULL,
      symbol TEXT NOT NULL,
      interval TEXT NOT NULL,
      source TEXT NOT NULL,
      source_url TEXT,
      data_version TEXT NOT NULL,
      bars_count INTEGER NOT NULL DEFAULT 0,
      window_from TEXT,
      window_to TEXT,
      input_sha256 TEXT NOT NULL,
      quality_json TEXT NOT NULL DEFAULT '{}',
      is_real INTEGER NOT NULL DEFAULT 1 CHECK (is_real IN (0,1)),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_datasets_symbol_ver ON research_datasets(symbol, data_version);
  `);

  // 研究实验：一次 pipeline 运行 = 一个实验，固定实验 ID + 数据版本 + 参数版本
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_experiments (
      experiment_id TEXT PRIMARY KEY NOT NULL,
      dataset_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      params_version TEXT NOT NULL,
      regime_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','running','completed','failed','timed_out','deduplicated')),
      started_at TEXT,
      finished_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(dataset_id) REFERENCES research_datasets(dataset_id),
      FOREIGN KEY(strategy_id) REFERENCES strategy_versions(strategy_id)
    );
    CREATE INDEX IF NOT EXISTS idx_experiments_status ON research_experiments(status, created_at);
  `);

  // 研究策略结果（pipeline 输出的策略评级结果归档）
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_strategy_results (
      result_id TEXT PRIMARY KEY NOT NULL,
      experiment_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      params_json TEXT NOT NULL DEFAULT '{}',
      full_backtest_json TEXT NOT NULL DEFAULT '{}',
      oos_json TEXT NOT NULL DEFAULT '{}',
      oos_passed INTEGER NOT NULL DEFAULT 0 CHECK (oos_passed IN (0,1)),
      overfit INTEGER NOT NULL DEFAULT 0 CHECK (overfit IN (0,1)),
      rating_json TEXT NOT NULL DEFAULT '{}',
      computed_at TEXT NOT NULL,
      FOREIGN KEY(experiment_id) REFERENCES research_experiments(experiment_id),
      FOREIGN KEY(strategy_id) REFERENCES strategy_versions(strategy_id)
    );
    CREATE INDEX IF NOT EXISTS idx_sresults_experiment ON research_strategy_results(experiment_id);
  `);

  // 验证凭证（研究侧，非准入凭证；准入由 Champion-Challenger 独立签发）
  db.exec(`
    CREATE TABLE IF NOT EXISTS validation_receipts (
      receipt_id TEXT PRIMARY KEY NOT NULL,
      experiment_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      evidence_sha256 TEXT NOT NULL,
      data_version TEXT NOT NULL,
      code_sha256 TEXT NOT NULL,
      metrics_json TEXT NOT NULL DEFAULT '{}',
      validity_from TEXT,
      validity_until TEXT,
      signed_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(experiment_id) REFERENCES research_experiments(experiment_id)
    );
  `);

  // 研究任务队列：断点恢复 / 失败重试 / 去重 / 超时
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_task_queue (
      task_id TEXT PRIMARY KEY NOT NULL,
      task_type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      dedup_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued','running','done','failed','timed_out','deduplicated')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      last_error TEXT,
      timeout_ms INTEGER NOT NULL DEFAULT 0,
      claimed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_task_dedup ON research_task_queue(dedup_key);
    CREATE INDEX IF NOT EXISTS idx_task_status ON research_task_queue(status, created_at);
  `);

  // 策略生命周期事件（审计轨迹）
  db.exec(`
    CREATE TABLE IF NOT EXISTS strategy_lifecycle_events (
      event_id TEXT PRIMARY KEY NOT NULL,
      strategy_id TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      reason TEXT,
      triggered_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lifecycle_strategy ON strategy_lifecycle_events(strategy_id, created_at);
  `);

  // 研究预算（限制研究开销，避免无授权无限烧钱）
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_budget (
      budget_id TEXT PRIMARY KEY NOT NULL,
      period TEXT NOT NULL,
      limit_usd INTEGER NOT NULL DEFAULT 0,
      spent_usd INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);
}

/**
 * 把 STRATEGIES（G24 首批 5 类策略）seed 进 strategy_versions（幂等 upsert）。
 * 这是 research_experiments / research_strategy_results 外键约束的前提：
 * 策略必须先作为「候选」登记，实验才能引用它。source_sha256 用 signal 函数
 * 源码的稳定哈希（函数 toString + 参数），保证同代码可复现、改代码可追踪。
 */
export function seedStrategies(db) {
  const t = nowIso();
  const upsert = db.prepare(`
    INSERT INTO strategy_versions
      (strategy_id, version, name, family, source, source_sha256, params_json, lifecycle, frozen, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'candidate', 0, ?, ?)
    ON CONFLICT(strategy_id) DO UPDATE SET
      name = excluded.name,
      source_sha256 = excluded.source_sha256,
      params_json = excluded.params_json,
      updated_at = excluded.updated_at
  `);
  let seeded = 0;
  for (const s of STRATEGIES) {
    const src = (s.signal?.toString?.() || s.name) + "|" + JSON.stringify(s.params || {});
    const sha = createHash("sha256").update(src).digest("hex");
    upsert.run(s.id, "v1", s.name, s.family || "signal", "strategies/index.mjs", sha, JSON.stringify(s.params || {}), t, t);
    seeded++;
  }
  return seeded;
}

/**
 * 关闭研究数据库。
 */
export function closeResearchDb(db) {
  try { db.close(); } catch {}
}

export const __test = { researchDbPath, migrateResearch, seedStrategies, openResearchDb, closeResearchDb };
