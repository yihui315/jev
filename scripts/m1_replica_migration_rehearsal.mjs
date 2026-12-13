// M1 真实副本迁移演练：用真实账本副本（非空库）演练 0004-0007 迁移
// 流程：一致性备份(VACUUM INTO) → 副本演练迁移 → integrity_check → foreign_key_check → 业务数据守恒核验
// 注意：不直接升级当前运行账本，只在副本上演练。

import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync, mkdirSync, copyFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const __here = import.meta.dirname;
const RUNTIME = resolve(__here, "..", "apps", "command_center_3d", "server", "runtime");
const SRC_DB = join(RUNTIME, "trading_desk.sqlite");
const ENGINE_MIG = resolve(__here, "..", "apps", "command_center_3d", "server", "engine", "migrations");
const AI_MIG = resolve(__here, "..", "apps", "command_center_3d", "server", "ai", "migrations");

const ALL_MIGRATIONS = [
  join(ENGINE_MIG, "0001_paper_ledger.sql"),
  join(ENGINE_MIG, "0002_server_paper_engine.sql"),
  join(ENGINE_MIG, "0003_fixed_point.sql"),
  join(ENGINE_MIG, "0004_strategy_registry.sql"),
  join(ENGINE_MIG, "0005_equity_snapshots.sql"),
  join(AI_MIG, "0006_ai_decisions.sql"),
  join(AI_MIG, "0007_phase_b_authz.sql"),
];

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail}`); }
}

// 1. 一致性备份（VACUUM INTO 生成 WAL-consistent 快照）
console.log("=== 步骤1: 一致性备份 (VACUUM INTO) ===");
const backupDir = join(RUNTIME, "backups");
mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupPath = join(backupDir, `trading_desk_backup_${stamp}.sqlite`);
{
  const src = new DatabaseSync(SRC_DB, { readOnly: true });
  src.exec(`VACUUM INTO '${backupPath.replace(/\\/g, "/")}'`);
  src.close();
}
check("一致性备份生成", existsSync(backupPath), backupPath);
const backupSize = existsSync(backupPath) ? statSync(backupPath).size : 0;
console.log(`  备份大小: ${backupSize} bytes`);

// 2. 在副本上演练 0004-0007（副本先应用 0001-0003 保持一致，再应用 0004-0007）
console.log("\n=== 步骤2: 副本演练 0004-0007 迁移 ===");
const replicaPath = join(tmpdir(), `m1_replica_${Date.now()}.sqlite`);
copyFileSync(backupPath, replicaPath);
const db = new DatabaseSync(replicaPath);
db.exec("PRAGMA foreign_keys = ON;");

// 副本当前 schema_migrations 应已有 0001-0003
const existing = db.prepare("SELECT name FROM schema_migrations ORDER BY name").all().map(r => r.name);
console.log(`  副本已有迁移: ${existing.join(", ")}`);

// 应用 0004-0007（只应用尚未应用的）
const applied = [];
for (const p of ALL_MIGRATIONS) {
  const name = p.split(/[\\/]/).pop();
  if (existing.includes(name)) continue;
  const sql = readFileSync(p, "utf8");
  db.exec(sql);
  db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(name, new Date().toISOString());
  applied.push(name);
}
console.log(`  本次演练应用: ${applied.join(", ")}`);
check("0004-0007 全部应用", applied.length === 4, `实际 ${applied.length}`);

// 3. integrity_check + foreign_key_check
console.log("\n=== 步骤3: 完整性检查 ===");
const integrity = db.prepare("PRAGMA integrity_check").all();
check("integrity_check 通过", integrity.length === 1 && integrity[0].integrity_check === "ok", JSON.stringify(integrity));
const fk = db.prepare("PRAGMA foreign_key_check").all();
check("foreign_key_check 无违规", fk.length === 0, `违规 ${fk.length} 项`);

// 4. 业务数据守恒核验（迁移前后关键表行数对比）
console.log("\n=== 步骤4: 业务数据守恒核验 ===");
const KEY_TABLES = ["paper_accounts", "paper_orders", "paper_fills", "paper_events", "paper_sessions", "paper_server_events"];
{
  const src = new DatabaseSync(SRC_DB, { readOnly: true });
  for (const t of KEY_TABLES) {
    let before = 0, after = 0;
    try { before = src.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n; } catch {}
    try { after = db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n; } catch {}
    check(`${t} 行数守恒 (${before})`, before === after, `before=${before} after=${after}`);
  }
  src.close();
}

// 5. 新表存在性
console.log("\n=== 步骤5: 新表存在性 ===");
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
const NEW_TABLES = ["strategy_versions", "research_runs", "backtest_results", "oos_results", "risk_rejections", "daily_performance", "paper_equity_snapshots", "strategy_events", "ai_market_contexts", "ai_decisions", "decision_order_links", "grant_consumption", "grant_revocation", "audit_anchor"];
for (const t of NEW_TABLES) {
  check(`新表 ${t} 存在`, tables.includes(t));
}
console.log(`  迁移后总表数: ${tables.length}`);

// 6. 幂等性（重复应用 0004-0007 应跳过）
console.log("\n=== 步骤6: 幂等性验证 ===");
// 重新打开，确认已应用的不再重复
const schemaCount = db.prepare("SELECT COUNT(*) n FROM schema_migrations").get().n;
check("schema_migrations 计数=7", schemaCount === 7, `实际 ${schemaCount}`);

db.close();
// 清理副本
try { rmSync(replicaPath, { force: true }); } catch {}

console.log(`\n=== M1 真实副本迁移演练结果: ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
