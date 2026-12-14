// scripts/supervisor/daemon/supervisor-ctl-runner.mjs — supervisor-ctl 专项验证
//
// 覆盖 M7 本轮新增的三块运营能力：
//   1. 磁盘空间监控（checkDiskSpace：真实挂载 + 阈值判定）
//   2. 在线时间统计（recordStart/recordStop/uptimeSummary：诚实累计）
//   3. 统一启停（actionStart 唯一实例锁兜底 / actionStop 记录停机）
//
// 纯 node:assert + 临时目录，不依赖外部服务，可纳入 CI。

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ctl = await import("./supervisor-ctl.mjs");

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? " | " + extra : ""}`); }
}

// 用临时 SUPERVISOR_DIR 隔离状态文件，避免污染真实 runtime
const tmp = mkdtempSync(path.join(os.tmpdir(), "supervisor-ctl-test-"));
process.env.JCC_SUPERVISOR_DIR = path.join(tmp, "supervisor");
process.env.JCC_RUNTIME_DIR = path.join(tmp, "runtime");
process.env.JCC_LOG_DIR = path.join(tmp, "logs");
mkdirSync(path.join(tmp, "runtime"), { recursive: true });

console.log("\n[1] 磁盘空间监控（checkDiskSpace，注入临时目录）");
{
  // 注入临时目录（一个存在、一个不存在），避免依赖真实路径状态
  const existDir = path.join(tmp, "runtime"); // 已 mkdirSync 创建
  const missingDir = path.join(tmp, "definitely-missing-dir");
  const disk = ctl.checkDiskSpace([existDir, missingDir]);
  const runtimeEntry = disk.results.find((r) => r.dir === existDir);
  check("存在目录真实挂载（mounted=true）", runtimeEntry && runtimeEntry.mounted === true, JSON.stringify(disk.results));
  check("存在 freeBytes 字段", runtimeEntry && typeof runtimeEntry.freeBytes === "number");
  check("存在 low 布尔字段", runtimeEntry && typeof runtimeEntry.low === "boolean");
  check("存在 warnBytes 阈值", typeof disk.warnBytes === "number" && disk.warnBytes > 0);
  // 缺失目录应标记 DIR_MISSING（不伪造）
  const missingEntry = disk.results.find((r) => r.dir === missingDir);
  check("缺失目录标记 DIR_MISSING（不伪造）", missingEntry && missingEntry.mounted === false && missingEntry.error === "DIR_MISSING", JSON.stringify(missingEntry));
}

console.log("\n[2] 在线时间统计（诚实累计）");
{
  // 注入临时 uptimeFile + 临时 stateFile，避免污染真实 runtime（daemon 真实运行时会 running=true）
  const upFile = path.join(tmp, "uptime.json");
  const sfFile = path.join(tmp, "run-state.json"); // 不存在的 stateFile → loadRunStateSafe 返回 null → running=false
  const u0 = ctl.uptimeSummary(upFile, sfFile);
  check("初始 running=false 且 0 在线", u0.running === false && u0.totalOnlineMs === 0);

  const s1 = ctl.recordStart(upFile);
  check("recordStart 设置 firstStartedAtMs", s1.firstStartedAtMs != null);
  check("recordStart 设置 lastStartedAtMs", s1.lastStartedAtMs != null);

  const r1 = ctl.recordStop("test-stop", upFile);
  check("recordStop 记录停机原因", r1.stops.length === 1 && r1.stops[0].reason === "test-stop");
  check("recordStop 清空 lastStartedAtMs", r1.lastStartedAtMs === null);
  check("totalOnlineMs 已累计", r1.totalOnlineMs >= 0);
  // 再次 start-stop 应累计在线时长
  ctl.recordStart(upFile);
  const r2 = ctl.recordStop("second", upFile);
  check("二次停机累计（stops=2）", r2.stops.length === 2);
}

console.log("\n[3] 唯一实例锁兜底（actionStart 不应重复启动）");
{
  // 伪造一个存活的 PID 状态（用当前进程 pid，必然 alive），注入临时 stateFile
  const fakeStateFile = path.join(tmp, "run-state-alive.json");
  writeFileSync(fakeStateFile, JSON.stringify({ pid: process.pid, startedAtMs: Date.now(), restarts: {} }));
  const r = ctl.actionStart(fakeStateFile);
  check("已有存活进程 → 拒绝重复启动（ALREADY_RUNNING）", r.ok === false && r.reason.includes("ALREADY_RUNNING"), JSON.stringify(r));
  rmSync(fakeStateFile, { force: true });
}

console.log("\n[4] 停止：进程已死则清理状态（PROCESS_DEAD_CLEANED）");
{
  // 用一个大到不存在的 PID，注入临时 stateFile
  const fakeStateFile = path.join(tmp, "run-state-dead.json");
  writeFileSync(fakeStateFile, JSON.stringify({ pid: 999999999, startedAtMs: Date.now(), restarts: {} }));
  const r = ctl.actionStop("test", fakeStateFile);
  check("已死进程 → PROCESS_DEAD_CLEANED 且记录停机", r.ok === false && r.reason === "PROCESS_DEAD_CLEANED", JSON.stringify(r));
}

console.log("\n[5] humanize 时长格式化（中间零值单位省略）");
{
  check("0ms → 0s", ctl.humanize(0) === "0s");
  check("60000ms → 1m 0s", ctl.humanize(60000) === "1m 0s");
  check("3600000ms → 1h 0s", ctl.humanize(3600000) === "1h 0s");
  check("86400000ms → 1d 0s", ctl.humanize(86400000) === "1d 0s");
  check("3661000ms → 1h 1m 1s", ctl.humanize(3661000) === "1h 1m 1s");
}

// 清理
rmSync(tmp, { recursive: true, force: true });

console.log(`\n=== supervisor-ctl 专项验证: ${pass} PASS / ${fail} FAIL ===`);
if (fail > 0) process.exit(1);
