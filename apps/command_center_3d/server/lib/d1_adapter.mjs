// V4.6 — D1-compatible runtime adapter over Node 22 `node:sqlite`.
//
// WHY: the VERIFIED server-authoritative engine (paper-server.mjs, 1106 lines)
// expects a Cloudflare D1 binding (env.PAPER_DB) with prepare/bind/first/all/run
// /batch. Reusing the engine verbatim requires a local binding, NOT a rewrite.
// This adapter is a TRANSPORT SHIM ONLY: it contains no matching, no accounting,
// no order logic, no event semantics. All state transitions come from the
// upstream engine. The schema comes verbatim from the upstream migrations.
//
// HARD RULES:
//   * no second account / ledger / credential / market-data system
//   * the SQLite file is the runtime instance of the SAME authoritative schema
//   * batch() is atomic (transaction), matching D1 batch semantics
//   * BigInt is normalised at the binding boundary (D1 rejects BigInt)
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

// M0/M1 修复（AD-4）：迁移源收编到仓库内，不再硬编码外部 worktree 绝对路径。
// 迁移源顺序：先 engine/migrations（0001-0005 冻结），后 ai/migrations（0006-0007 非冻结）。
// 默认指向仓库内；JCC_NR_TRUSTED 作为显式覆盖点（向后兼容，指向含 migrations/ 的根目录）。
const __here = import.meta.dirname;
const ENGINE_MIGRATIONS = resolve(__here, "..", "engine", "migrations");
const AI_MIGRATIONS = resolve(__here, "..", "ai", "migrations");

// 显式覆盖：仅当 JCC_NR_TRUSTED 指向一个真实存在的 migrations/ 目录时才使用，
// 且仅作用于 engine 迁移（0001-0005 历史上位于该根目录下）。ai 迁移（0006/0007）
// 是本地新增，始终从仓库内 ai/migrations 读取。
const NR_OVERRIDE_MIGRATIONS = (() => {
  const env = process.env.JCC_NR_TRUSTED;
  if (!env) return null;
  const dir = resolve(env, "migrations");
  return existsSync(dir) ? dir : null;
})();

function engineMigrationPath(file) {
  return NR_OVERRIDE_MIGRATIONS
    ? resolve(NR_OVERRIDE_MIGRATIONS, file)
    : resolve(ENGINE_MIGRATIONS, file);
}

// 注意：迁移清单支持 0001-0007，但默认仅应用 0001-0003（与 EXPECTED_SCHEMA_VERSION=3
// 一致，保持当前稳定状态）。0004-0007 留待对应里程碑（M3/M5/M8）受控切换：
// 通过 JCC_APPLY_MIGRATIONS_UPTO=5|7 显式提升应用上限，并同步提升 schema 版本号。
const ALL_MIGRATIONS = [
  { dir: ENGINE_MIGRATIONS, file: "0001_paper_ledger.sql" },
  { dir: ENGINE_MIGRATIONS, file: "0002_server_paper_engine.sql" },
  { dir: ENGINE_MIGRATIONS, file: "0003_fixed_point.sql" },
  { dir: ENGINE_MIGRATIONS, file: "0004_strategy_registry.sql" },
  { dir: ENGINE_MIGRATIONS, file: "0005_equity_snapshots.sql" },
  { dir: AI_MIGRATIONS, file: "0006_ai_decisions.sql" },
  { dir: AI_MIGRATIONS, file: "0007_phase_b_authz.sql" },
];

const APPLY_UPTO = (() => {
  const v = Number(process.env.JCC_APPLY_MIGRATIONS_UPTO || 3);
  return Number.isInteger(v) && v >= 1 && v <= 7 ? v : 3;
})();

const MIGRATIONS = ALL_MIGRATIONS.slice(0, APPLY_UPTO).map(({ dir, file }) =>
  dir === ENGINE_MIGRATIONS ? engineMigrationPath(file) : resolve(dir, file)
);

function bindable(v) {
  if (typeof v === "bigint") return Number(v);   // D1 does not accept BigInt
  if (v === undefined) return null;
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  return String(v);
}

class D1Statement {
  constructor(db, sql) {
    this._db = db;
    this.sql = sql;
    this._binds = [];
  }
  bind(...args) {
    const s = new D1Statement(this._db, this.sql);
    s._binds = args.map(bindable);
    return s;
  }
  first() {
    const stmt = this._db.prepare(this.sql);
    const row = stmt.get(...this._binds);
    return row === undefined ? null : { ...row };
  }
  all() {
    const stmt = this._db.prepare(this.sql);
    const rows = stmt.all(...this._binds).map(r => ({ ...r }));
    return { results: rows, success: true, meta: { rows_read: rows.length } };
  }
  run() {
    const stmt = this._db.prepare(this.sql);
    const info = stmt.run(...this._binds);
    return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  }
  raw() { return this._binds.slice(); }
}

export class D1Adapter {
  constructor(dbPath) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.path = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.migrations_applied = [];
  }

  applyMigrations() {
    // Idempotent replay: track applied migrations in a schema_migrations table
    // so restarts never re-run the non-idempotent 0003 transform (which DROPs
    // and re-creates paper_orders/paper_fills) on an already-migrated DB. A
    // re-run would double-scale fixed-point values and trip FK/UNIQUE checks.
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT)"
    );
    const basename = (p) => String(p).split(/[\\/]/).pop();
    const applied = (name) => this.db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(name);
    // Seed tracking for a database that was migrated before this table existed:
    // 0003 leaves paper_orders with INTEGER quantity columns and creates
    // paper_server_events. If both are present, all three migrations are done.
    const seeded = this.db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c === 0;
    const fullyMigrated = (() => {
      try {
        const q = this.db.prepare("PRAGMA table_info(paper_orders)").all()
          .find((c) => c.name === "quantity");
        const hasServerEvents = this.db.prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='paper_server_events'"
        ).get();
        return !!q && /INT/i.test(q.type) && !!hasServerEvents;
      } catch (_) { return false; }
    })();
    if (seeded && fullyMigrated) {
      const now = new Date().toISOString();
      const ins = this.db.prepare("INSERT OR IGNORE INTO schema_migrations (name, applied_at) VALUES (?, ?)");
      for (const p of MIGRATIONS) ins.run(basename(p), now);
    }
    for (const p of MIGRATIONS) {
      const name = basename(p);
      if (applied(name)) continue;
      if (!existsSync(p)) throw new Error("MIGRATION_MISSING: " + p);
      this.db.exec(readFileSync(p, "utf8"));
      this.db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)")
        .run(name, new Date().toISOString());
      this.migrations_applied.push(p);
    }
    // Tidy any intermediate tables left by a previously interrupted 0003 run.
    this.db.exec("DROP TABLE IF EXISTS paper_orders_fp");
    this.db.exec("DROP TABLE IF EXISTS paper_fills_fp");
    return this.migrations_applied.slice();
  }

  prepare(sql) { return new D1Statement(this.db, sql); }

  // D1 batch() is atomic. Results are returned in statement order; the engine
  // reads results[0].meta.changes to detect an optimistic-lock conflict.
  async batch(statements) {
    const out = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const s of statements) out.push(s.run());
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return out;
  }

  // Read-only projection for the independent audit. Never a second ledger.
  readOnlyEvents(limit = 500) {
    const rows = this.db.prepare(
      "SELECT seq, session_id, event_id, command_id, event_type, payload_json, created_at " +
      "FROM paper_server_events ORDER BY seq ASC LIMIT ?"
    ).all(limit).map(r => ({ ...r }));
    return rows;
  }

  readOnlyCounts() {
    const one = sql => Number(this.db.prepare(sql).get()?.n || 0);
    return {
      sessions: one("SELECT COUNT(*) AS n FROM paper_sessions"),
      accounts: one("SELECT COUNT(*) AS n FROM paper_accounts"),
      orders: one("SELECT COUNT(*) AS n FROM paper_orders"),
      fills: one("SELECT COUNT(*) AS n FROM paper_fills"),
      server_events: one("SELECT COUNT(*) AS n FROM paper_server_events"),
    };
  }

  close() { this.db.close(); }
}
