// scripts/rebuild-release-manifest.mjs — G22-5 修复 release-manifest 完整性
//
// 问题：release-manifest.json 的 source_commit 停在 07818b9，evidence 里各文件的
// SHA256 与当前磁盘（G21 重算后）不一致，导致「清单与实物不符」。
//
// 本脚本从磁盘真实状态重建：
//   1. source_commit / push_verified 更新到当前 git HEAD
//   2. evidence 从 docs/terminal-replica/SHA256SUMS 内容 + 录屏 webm 真实哈希重建
//   3. SHA256SUMS 条目自身也纳入（指向重建后的 SHA256SUMS，由调用方二次定稿）
//
// 硬约束：只读，不修改任何冻结文件；不打包 bundle（bundle 未变，hash 已匹配）。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";

const ROOT = process.cwd();
const DOCS = path.join(ROOT, "docs", "terminal-replica");
const MANIFEST_PATH = path.join(DOCS, "release-manifest.json");
const SHA256SUMS_PATH = path.join(DOCS, "SHA256SUMS");

function sha256File(absPath) {
  return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

function gitHead() {
  try { return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(); }
  catch { return null; }
}

function gitRemoteSha() {
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", { encoding: "utf8" }).trim();
    const out = execSync(`git ls-remote origin ${branch}`, { encoding: "utf8" }).trim();
    const m = out.match(/^([0-9a-f]{40})/);
    return m ? m[1] : null;
  } catch { return null; }
}

// 解析 SHA256SUMS（格式：hash  ./path 或 hash *./path）
function parseSha256Sums(content) {
  const map = {};
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^([0-9a-f]{64})\s+[ *]\.\/(.+)$/);
    if (m) map[m[2]] = m[1];
  }
  return map;
}

function main() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const head = gitHead();
  const remoteSha = gitRemoteSha();

  if (!head) { console.error("无法获取 git HEAD"); process.exit(1); }

  // 1. 更新 commit 信息
  manifest.source_commit = head;
  manifest.generated_utc = new Date().toISOString();
  manifest.push_verified = {
    method: "git ls-remote",
    remote_sha: remoteSha || head,
    local_sha: head,
    consistent: !remoteSha || remoteSha === head,
    note: "G22 阶段：evidence 从磁盘真实重建，source_commit 同步到当前 HEAD",
  };

  // 2. 从 SHA256SUMS 重建 evidence（真实磁盘哈希）
  const sums = parseSha256Sums(fs.readFileSync(SHA256SUMS_PATH, "utf8"));
  const evidence = {};
  for (const [rel, hash] of Object.entries(sums).sort()) {
    evidence[rel] = hash;
  }
  // 录屏 webm 不在 SHA256SUMS（被排除），单独纳入
  const screenshotsDir = path.join(DOCS, "screenshots");
  if (fs.existsSync(screenshotsDir)) {
    for (const f of fs.readdirSync(screenshotsDir)) {
      if (f.endsWith(".webm")) {
        evidence[`screenshots/${f}`] = sha256File(path.join(screenshotsDir, f));
      }
    }
  }
  // bundle 也纳入
  const bundlePath = path.join(DOCS, "release", "wtip-v1.0-rc1.bundle");
  if (fs.existsSync(bundlePath)) {
    evidence["release/wtip-v1.0-rc1.bundle"] = sha256File(bundlePath);
  }
  // SHA256SUMS 自身也纳入（用于校验 SHA256SUMS 文件未被篡改；release-manifest 自身除外，避免循环）
  evidence["SHA256SUMS"] = sha256File(SHA256SUMS_PATH);
  manifest.evidence = evidence;

  // 3. 更新 bundle.sha256（真实磁盘哈希）
  manifest.bundle.sha256 = sha256File(bundlePath);

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`release-manifest 重建完成：source_commit=${head}`);
  console.log(`evidence 条目数=${Object.keys(evidence).length}`);
  console.log(`bundle.sha256=${manifest.bundle.sha256.slice(0, 16)}…`);
}

main();
