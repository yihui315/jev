// scripts/backup_ledger.mjs — SQLite 一致性备份（M1 交付）
//
// 目标：在 WAL 写入状态下生成 trading_desk.sqlite 的一致性快照，
//       避免「直接拷贝仍处于 WAL 状态的主库文件」导致的不一致备份。
//
// 机制：SQLite `VACUUM INTO` 会在备份时自动 checkpoint WAL 并写出
//       一个自洽、无 WAL 依赖的完整快照文件。这比裸拷贝主库 + 忽略
//       -wal/-shm 文件可靠得多（裸拷贝会丢 WAL 中未 checkpoint 的事务）。
//
// 用法：
//   node scripts/backup_ledger.mjs                # 备份到默认目录
//   node scripts/backup_ledger.mjs --db <path>    # 指定源库
//   node scripts/backup_ledger.mjs --out <dir>    # 指定备份目录
//   node scripts/backup_ledger.mjs --verify       # 备份后立即校验一致性
//
// 退出码：0 成功；1 备份失败；2 校验失败（仅 --verify 时）。
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { createHash } from "node:crypto";

const ROOT = resolve(import.meta.dirname, "..");
const DEFAULT_DB = join(ROOT, "server", "runtime", "trading_desk.sqlite");
const DEFAULT_OUT = join(ROOT, "server", "runtime", "backups");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const dbPath = resolve(arg("--db", process.env.JCC_DB_PATH || DEFAULT_DB));
const outDir = resolve(arg("--out", process.env.JCC_BACKUP_DIR || DEFAULT_OUT));
const doVerify = process.argv.includes("--verify");

if (!existsSync(dbPath)) {
  console.error(`FAIL: source DB not found: ${dbPath}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupPath = join(outDir, `trading_desk_${stamp}.sqlite`);

const src = new DatabaseSync(dbPath, { readOnly: true });
try {
  // VACUUM INTO 生成一致性快照：自动 checkpoint WAL，写出无 WAL 依赖的副本。
  src.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
} catch (e) {
  console.error(`FAIL: VACUUM INTO failed: ${e.message}`);
  src.close();
  process.exit(1);
}
src.close();

const size = statSync(backupPath).size;
const hash = createHash("sha256");
const { readFileSync } = await import("node:fs");
hash.update(readFileSync(backupPath));
const sha256 = hash.digest("hex");

console.log(JSON.stringify({
  ok: true,
  source: dbPath,
  backup: backupPath,
  bytes: size,
  sha256,
  generated_utc: new Date().toISOString(),
  method: "VACUUM INTO (WAL-consistent snapshot)",
}, null, 2));

// 可选校验：打开备份副本，核对关键表行数与源库一致。
if (doVerify) {
  let ok = true;
  const check = (db, label) => {
    const counts = {};
    for (const t of ["paper_accounts", "paper_orders", "paper_fills", "paper_server_events", "paper_sessions"]) {
      try { counts[t] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n); }
      catch (_) { counts[t] = null; }
    }
    console.log(`${label}:`, JSON.stringify(counts));
    return counts;
  };
  const s = new DatabaseSync(dbPath, { readOnly: true });
  const b = new DatabaseSync(backupPath, { readOnly: true });
  const srcCounts = check(s, "source");
  const bakCounts = check(b, "backup");
  s.close(); b.close();
  for (const t of Object.keys(srcCounts)) {
    if (srcCounts[t] !== bakCounts[t]) { ok = false; console.error(`MISMATCH on ${t}: ${srcCounts[t]} vs ${bakCounts[t]}`); }
  }
  if (!ok) { console.error("VERIFY FAILED"); process.exit(2); }
  console.log("VERIFY PASS: backup consistent with source");
}

// 保留最近 10 份备份，清理更旧的（防磁盘膨胀）。
const backups = readdirSync(outDir).filter(f => f.startsWith("trading_desk_") && f.endsWith(".sqlite")).sort();
if (backups.length > 10) {
  for (const old of backups.slice(0, backups.length - 10)) {
    const { unlinkSync } = await import("node:fs");
    try { unlinkSync(join(outDir, old)); } catch (_) {}
  }
}
