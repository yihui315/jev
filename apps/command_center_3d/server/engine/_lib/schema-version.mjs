// server/engine/_lib/schema-version.mjs — G23 服务版本核验
//
// 定位：启动时核验账本 schema 版本与代码期望版本一致，防止「代码版本与账本
// schema 版本脱节」导致静默数据损坏（例如新代码读旧 schema 或反之）。
//
// 依赖：仅 node:sqlite（Node 22 内置）+ node:fs。不新增依赖。

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, "..", "..", "runtime", "trading_desk.sqlite");

/**
 * 期望的 schema 迁移版本（与 server/engine/migrations/ 下迁移文件数一致）。
 * 新增迁移文件时必须同步更新此值，否则版本核验会失败（fail-closed）。
 */
export const EXPECTED_SCHEMA_VERSION = 3;

/**
 * 核验账本 schema 版本，返回 { ok, reason, actual }。
 * ok=false 表示 schema 版本与期望不一致（应 fail-closed）。
 */
export function verifySchemaVersion(dbPath = DB_PATH) {
  if (!fs.existsSync(dbPath)) {
    // 账本不存在：首次启动，由迁移逻辑创建，这里视为「待初始化」而非失败
    return { ok: true, reason: "db not yet initialized", actual: 0 };
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (e) {
    return { ok: false, reason: "db open failed: " + e.message, actual: null };
  }
  try {
    const hasTable = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'"
    ).get();
    if (!hasTable) {
      return { ok: false, reason: "schema_migrations table missing", actual: null };
    }
    const rows = db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get();
    const actual = Number(rows.n);
    const ok = actual === EXPECTED_SCHEMA_VERSION;
    return {
      ok,
      reason: ok ? "schema version matches" : `schema version mismatch (actual ${actual} != expected ${EXPECTED_SCHEMA_VERSION})`,
      actual,
      expected: EXPECTED_SCHEMA_VERSION,
    };
  } catch (e) {
    return { ok: false, reason: "schema check failed: " + e.message, actual: null };
  } finally {
    db.close();
  }
}

export { DB_PATH };
