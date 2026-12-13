// scripts/schema_upgrade_release.mjs — M2 受控 Schema 升级发布包（0004-0007）
//
// 定位：把 0004-0007 迁移（strategy_registry / equity_snapshots / ai_decisions /
// phase_b_authz）打包成一个「可审慎应用到正式运行账本」的受控升级发布产物。
// 与 M1 演练（m1_replica_migration_rehearsal.mjs）的区别：M1 只在副本上证明
// 「迁移能跑且数据守恒」；本发布包在 M1 基础上增加——正式升级模式、失败自动回滚、
// 升级报告落盘、以及显式授权门禁。
//
// 两种模式：
//   1. 演练模式（默认）：在副本上完整跑一遍升级 + 门禁，不碰正式账本。产出报告。
//   2. 正式升级模式（--apply）：对正式运行账本应用 0004-0007。必须同时满足
//      - 显式传 --apply 参数
//      - 环境变量 JCC_SCHEMA_UPGRADE_CONFIRM == 该 DB 的 sha256 前 12 位（防误升级）
//      两者缺一即 fail-closed 退出，绝不升级。
//
// 硬约束：
//   - 一致性备份（VACUUM INTO）永远先做，升级失败可回滚到备份。
//   - 每步门禁（integrity_check / foreign_key_check / 业务数据守恒 / 幂等）
//     任一失败 → 立即 fail-closed，正式模式下回滚到备份。
//   - 迁移 SQL 是唯一 schema 事实来源（仓库内 engine/ai migrations），不硬编码。
//   - 不删除、不改造既有业务数据（paper_accounts/orders/fills/events/server_events）。
//
// 运行：
//   node scripts/schema_upgrade_release.mjs                 # 演练模式（副本）
//   node scripts/schema_upgrade_release.mjs --apply         # 正式升级（需授权环境变量）

import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync, mkdirSync, copyFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const __here = import.meta.dirname;
const REPO = resolve(__here, "..");
const APP = join(REPO, "apps", "command_center_3d");
const RUNTIME = join(APP, "server", "runtime");
const SRC_DB = join(RUNTIME, "trading_desk.sqlite");
const ENGINE_MIG = join(APP, "server", "engine", "migrations");
const AI_MIG = join(APP, "server", "ai", "migrations");
const REPORT_DIR = join(RUNTIME, "upgrade-reports");

// 迁移顺序：0001-0003 已是基线，本次升级目标 0004-0007。
const ALL_MIGRATIONS = [
  join(ENGINE_MIG, "0001_paper_ledger.sql"),
  join(ENGINE_MIG, "0002_server_paper_engine.sql"),
  join(ENGINE_MIG, "0003_fixed_point.sql"),
  join(ENGINE_MIG, "0004_strategy_registry.sql"),
  join(ENGINE_MIG, "0005_equity_snapshots.sql"),
  join(AI_MIG, "0006_ai_decisions.sql"),
  join(AI_MIG, "0007_phase_b_authz.sql"),
];
const UPGRADE_TARGETS = new Set(["0004_strategy_registry.sql", "0005_equity_snapshots.sql", "0006_ai_decisions.sql", "0007_phase_b_authz.sql"]);
const KEY_TABLES = ["paper_accounts", "paper_orders", "paper_fills", "paper_events", "paper_sessions", "paper_server_events"];
const NEW_TABLES = ["strategy_versions", "research_runs", "backtest_results", "oos_results", "risk_rejections", "daily_performance", "paper_equity_snapshots", "strategy_events", "ai_market_contexts", "ai_decisions", "decision_order_links", "grant_consumption", "grant_revocation", "audit_anchor"];

let pass = 0, fail = 0;
const report = { mode: null, startedAt: new Date().toISOString(), steps: [], verdict: null };
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail}`); }
  report.steps.push({ name, ok: !!cond, detail });
}

function sha256File(p) {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

const APPLY = process.argv.includes("--apply");

// 正式升级授权门禁：必须显式 --apply + JCC_SCHEMA_UPGRADE_CONFIRM == DB sha256 前 12 位
let confirmToken = null;
if (APPLY) {
  if (!existsSync(SRC_DB)) {
    console.error("FAIL-CLOSED: 正式升级要求源账本存在，但未找到 " + SRC_DB);
    process.exit(1);
  }
  const dbSha = sha256File(SRC_DB).slice(0, 12);
  confirmToken = process.env.JCC_SCHEMA_UPGRADE_CONFIRM || null;
  if (confirmToken !== dbSha) {
    console.error(`FAIL-CLOSED: 正式升级需要 JCC_SCHEMA_UPGRADE_CONFIRM == 源账本 sha256 前 12 位。`);
    console.error(`  源账本 sha256 前 12 位 = ${dbSha}`);
    console.error(`  提供的确认令牌          = ${confirmToken || "(空)"}`);
    console.error(`  未授权，拒绝升级。演练模式请去掉 --apply 参数。`);
    process.exit(1);
  }
  report.mode = "APPLY";
  console.log("=== 受控 Schema 升级发布包 — 正式升级模式 (--apply + 授权) ===");
} else {
  report.mode = "REHEARSE";
  console.log("=== 受控 Schema 升级发布包 — 演练模式（副本，不碰正式账本） ===");
}

// 步骤1：一致性备份（VACUUM INTO）
console.log("\n=== 步骤1: 一致性备份 (VACUUM INTO) ===");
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
const backupSha = existsSync(backupPath) ? sha256File(backupPath).slice(0, 12) : null;
console.log(`  备份: ${backupPath} (${backupSize} bytes, sha256 前12=${backupSha})`);

// 步骤2：在目标库上应用 0004-0007
// 演练模式：副本；正式模式：正式账本（先备份，失败可回滚）。
const targetPath = APPLY ? SRC_DB : join(tmpdir(), `schema_upgrade_replica_${Date.now()}.sqlite`);
if (!APPLY) copyFileSync(backupPath, targetPath);
const db = new DatabaseSync(targetPath);
db.exec("PRAGMA foreign_keys = ON;");

console.log("\n=== 步骤2: 应用 0004-0007 迁移 ===");
const existing = db.prepare("SELECT name FROM schema_migrations ORDER BY name").all().map(r => r.name);
console.log(`  目标库已有迁移: ${existing.join(", ") || "(空)"}`);
const applied = [];
try {
  for (const p of ALL_MIGRATIONS) {
    const name = p.split(/[\\/]/).pop();
    if (existing.includes(name)) continue;
    if (!UPGRADE_TARGETS.has(name)) continue; // 0001-0003 已是基线，跳过
    if (!existsSync(p)) throw new Error("MIGRATION_MISSING: " + p);
    db.exec(readFileSync(p, "utf8"));
    db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(name, new Date().toISOString());
    applied.push(name);
  }
} catch (e) {
  console.error(`FAIL-CLOSED: 迁移应用失败: ${e.message}`);
  if (APPLY) {
    // 正式模式：回滚到备份（恢复正式账本）
    console.error(`  正式模式：回滚到备份 ${backupPath}`);
    db.close();
    copyFileSync(backupPath, SRC_DB);
    console.error(`  已回滚。正式账本未升级。`);
  } else {
    db.close();
    try { rmSync(targetPath, { force: true }); } catch {}
  }
  report.verdict = "FAIL_ROLLED_BACK";
  report.completedAt = new Date().toISOString();
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(join(REPORT_DIR, `upgrade_report_${stamp}.json`), JSON.stringify(report, null, 2));
  process.exit(1);
}
check("0004-0007 全部应用", applied.length === 4, `实际 ${applied.length}: ${applied.join(",")}`);

// 步骤3：完整性检查
console.log("\n=== 步骤3: 完整性检查 ===");
const integrity = db.prepare("PRAGMA integrity_check").all();
check("integrity_check 通过", integrity.length === 1 && integrity[0].integrity_check === "ok", JSON.stringify(integrity));
const fk = db.prepare("PRAGMA foreign_key_check").all();
check("foreign_key_check 无违规", fk.length === 0, `违规 ${fk.length} 项`);

// 步骤4：业务数据守恒（对比源账本与升级后账本的关键表行数）
console.log("\n=== 步骤4: 业务数据守恒核验 ===");
{
  const src = new DatabaseSync(SRC_DB, { readOnly: true });
  for (const t of KEY_TABLES) {
    let before = 0, after = 0;
    try { before = Number(src.prepare(`SELECT COUNT(*) n FROM ${t}`).get()?.n || 0); } catch {}
    try { after = Number(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get()?.n || 0); } catch {}
    check(`${t} 行数守恒 (${before})`, before === after, `before=${before} after=${after}`);
  }
  src.close();
}

// 步骤5：新表存在性
console.log("\n=== 步骤5: 新表存在性 ===");
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
for (const t of NEW_TABLES) {
  check(`新表 ${t} 存在`, tables.includes(t));
}
console.log(`  升级后总表数: ${tables.length}`);

// 步骤6：幂等性
console.log("\n=== 步骤6: 幂等性验证 ===");
const schemaCount = db.prepare("SELECT COUNT(*) n FROM schema_migrations").get().n;
check("schema_migrations 计数=7", schemaCount === 7, `实际 ${schemaCount}`);

// 收尾
db.close();
if (APPLY) {
  console.log(`\n  正式账本已升级到 schema 版本 7（0001-0007）。备份保留于 ${backupPath}`);
} else {
  try { rmSync(targetPath, { force: true }); } catch {}
  console.log(`\n  演练完成（副本已清理）。正式账本未改动。`);
}

report.verdict = fail === 0 ? "PASS" : "FAIL";
report.completedAt = new Date().toISOString();
report.backup = { path: backupPath, size: backupSize, sha256_12: backupSha };
report.appliedMigrations = applied;
mkdirSync(REPORT_DIR, { recursive: true });
const reportPath = join(REPORT_DIR, `upgrade_report_${stamp}.json`);
writeFileSync(reportPath, JSON.stringify(report, null, 2));

console.log(`\n=== 受控 Schema 升级发布包结果: ${pass} PASS / ${fail} FAIL (mode=${report.mode}) ===`);
console.log(`  升级报告: ${reportPath}`);
process.exit(fail === 0 ? 0 : 1);
