// scripts/release_candidate-runner.mjs — M9 发布候选打包器专项验证
//
// 覆盖 M9 本地发布候选的核心能力：
//   1. 版本冻结（读取 package.json version）
//   2. 引擎+迁移哈希（确定性：同输入同哈希）
//   3. 依赖审计结论（零第三方生产依赖）
//   4. 数据库备份检查
//   5. Git Bundle 检查
//   6. 凭据最小权限扫描（不泄露密钥值）
//
// 纯 node:assert，可纳入 CI。

import { strict as assert } from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rc = await import("./release_candidate.mjs");

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? " | " + extra : ""}`); }
}

console.log("\n[1] 版本冻结");
{
  const v = rc.__test.readVersion();
  check("版本非空且符合 semver", typeof v === "string" && /^\d+\.\d+\.\d+/.test(v), v);
}

console.log("\n[2] 引擎+迁移哈希（确定性）");
{
  const h1 = rc.__test.computeEngineHash();
  const h2 = rc.__test.computeEngineHash();
  check("同输入同哈希（确定性）", h1.aggregate === h2.aggregate, `${h1.aggregate} vs ${h2.aggregate}`);
  check("迁移文件数 > 0", h1.migrationCount > 0, `migrationCount=${h1.migrationCount}`);
  check("每个迁移都有 sha256", h1.migrations.every((m) => /^[a-f0-9]{64}$/.test(m.sha256)));
  check("引擎源码哈希存在", h1.sourceHashes.length > 0);
}

console.log("\n[3] 依赖审计结论（零第三方生产依赖）");
{
  const d = rc.__test.dependencyAuditSummary();
  check("结论声明零第三方依赖", d.conclusion.includes("零第三方"));
  check("漏洞全标 devDependency 不可达", d.vulnerabilities.every((v) => v.reachability.includes("devDependency") || v.reachability.includes("生产不可达")));
}

console.log("\n[4] 数据库备份检查");
{
  const b = rc.__test.databaseBackupCheck();
  check("备份检查返回验证状态", b.verification === "PASS" || b.verification === "NO_BACKUP_DIR");
  if (b.backups.length > 0) check("备份均非空", b.backups.every((x) => x.nonEmpty));
}

console.log("\n[5] Git Bundle 检查");
{
  const g = rc.__test.gitBundleCheck();
  check("bundle 检查返回验证状态", ["PASS", "NO_BUNDLE", "FAIL_EMPTY_BUNDLE"].includes(g.verification));
}

console.log("\n[6] 凭据最小权限扫描（不泄露密钥值）");
{
  const c = rc.__test.credentialMinPrivilegeCheck();
  check("返回 verification 字段", ["PASS", "REVIEW_REQUIRED"].includes(c.verification));
  check("findings 是数组（不泄露值）", Array.isArray(c.findings));
  // 关键：扫描结果只报告 pattern 名，不包含密钥值
  check("findings 不含密钥值（只报告 pattern 名）", c.findings.every((f) => f.pattern && !/sk-|-----BEGIN/.test(f.pattern)));
}

console.log("\n[7] 完整发布候选构建");
{
  const m = rc.__test.buildReleaseCandidate();
  check("包含 version/gitHead/engineHash", m.version && m.engineHash && "gitHead" in m);
  check("包含依赖审计/备份/bundle/凭据", m.dependencyAudit && m.databaseBackup && m.gitBundle && m.credentialMinPrivilege);
  check("生产部署未授权标记", m.productionDeployment.includes("NOT_AUTHORIZED") || m.productionDeployment.includes("未授权"));
}

console.log(`\n=== M9 发布候选专项验证: ${pass} PASS / ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
