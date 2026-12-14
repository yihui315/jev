// scripts/supervisor/daemon/supervisor-ctl.mjs — M7 统一运营控制入口
//
// 定位：补齐 supervisor-daemon.mjs 的运营侧能力，实现「统一启动 / 停止 /
// 恢复 / 状态查询」+ 磁盘空间监控 + 在线时间统计。
//
// 这是纯增量运营层，不修改、不触碰冻结的九阶段核心（supervisor.mjs / core.mjs）
// 与守护主循环（supervisor-daemon.mjs）。它只做三件事：
//   1. start   —— 以独立子进程方式拉起 supervisor-daemon（唯一实例锁兜底），
//                记录启动时间与 PID。
//   2. stop    —— 优雅停止守护进程（SIGTERM），记录停机时间与停机原因。
//   3. status  —— 查询四个服务健康 + 磁盘空间 + 在线时间 + 重启预算。
//   4. restart —— stop + start。
//
// 硬约束（继承 M7）：
//   - 自动恢复不得解除风险锁（risk lock 仅人工/授权解除）。
//   - 磁盘空间低于阈值只告警，不自动删除任何文件（数据安全优先）。
//   - 在线时间统计诚实：停机时段累计，不把「进程没跑」伪装成「在线」。
//
// 独立于 Windows 计划任务：本脚本只负责普通进程级常驻，系统级开机任务
// 单独走 install/uninstall 方案（另见 supervisor-schtask-install.mjs），
// 未经明确授权不安装。

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { statfsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { checkAllServices, readAutopilotHeartbeat } from "./service-health.mjs";
import { loadRunState, RESTART_BUDGET } from "./supervisor-daemon.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..", ".."); // scripts/supervisor/daemon -> command_center_3d
const SERVER_DIR = path.join(PROJECT_ROOT, "server");
const RUNTIME_DIR = process.env.JCC_RUNTIME_DIR || path.join(SERVER_DIR, "runtime");
const SUPERVISOR_DIR = process.env.JCC_SUPERVISOR_DIR || path.join(RUNTIME_DIR, "supervisor");
const LOG_DIR = process.env.JCC_LOG_DIR || path.join(RUNTIME_DIR, "logs");
const DAEMON_SCRIPT = path.join(__dirname, "supervisor-daemon.mjs");
const STATE_FILE = path.join(SUPERVISOR_DIR, "run-state.json");
const UPTIME_FILE = path.join(SUPERVISOR_DIR, "uptime.json");

// 磁盘空间阈值（低于则告警；绝不自动删除）
const DISK_WARN_BYTES = Number(process.env.JCC_DISK_WARN_BYTES || 1 * 1024 * 1024 * 1024); // 1GB

const nowIso = () => new Date().toISOString();
const nowMs = () => Date.now();

// ---------------------------------------------------------------------------
// 磁盘空间监控（M7 第 6 项补足：日志轮转已有，缺磁盘空间监控）
// ---------------------------------------------------------------------------
function checkDiskSpace(dirs = [RUNTIME_DIR, LOG_DIR, SUPERVISOR_DIR]) {
  const results = [];
  for (const dir of dirs) {
    try {
      if (!existsSync(dir)) {
        results.push({ dir, mounted: false, error: "DIR_MISSING" });
        continue;
      }
      const st = statfsSync(dir);
      const freeBytes = st.bavail * st.bsize; // 可用字节（bavail 对非特权进程更准确）
      const totalBytes = st.blocks * st.bsize;
      results.push({
        dir,
        mounted: true,
        freeBytes,
        totalBytes,
        freeRatio: totalBytes > 0 ? freeBytes / totalBytes : null,
        low: freeBytes < DISK_WARN_BYTES,
      });
    } catch (e) {
      results.push({ dir, mounted: false, error: `STATFS_FAILED: ${e.message}` });
    }
  }
  const anyLow = results.some((r) => r.low);
  return { results, anyLow, warnBytes: DISK_WARN_BYTES };
}

// ---------------------------------------------------------------------------
// 在线时间统计（M7 第 9 项补足：启动/停机/在线时长诚实累计）
// ---------------------------------------------------------------------------
function loadUptime(uptimeFile = UPTIME_FILE) {
  try { return JSON.parse(readFileSync(uptimeFile, "utf8")); }
  catch { return { starts: [], stops: [], totalOnlineMs: 0, firstStartedAtMs: null, lastStartedAtMs: null }; }
}

function saveUptime(u, uptimeFile = UPTIME_FILE) {
  mkdirSync(path.dirname(uptimeFile), { recursive: true });
  const tmp = `${uptimeFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(u, null, 2));
  renameSync(tmp, uptimeFile);
}

function recordStart(uptimeFile = UPTIME_FILE) {
  const u = loadUptime(uptimeFile);
  const now = nowMs();
  if (!u.firstStartedAtMs) u.firstStartedAtMs = now;
  u.lastStartedAtMs = now;
  u.starts.push({ atMs: now, atIso: nowIso() });
  saveUptime(u, uptimeFile);
  return u;
}

function recordStop(reason = "operator", uptimeFile = UPTIME_FILE) {
  const u = loadUptime(uptimeFile);
  const now = nowMs();
  u.stops.push({ atMs: now, atIso: nowIso(), reason });
  // 累计本次在线时长（从最近一次 start 到本次 stop）
  if (u.lastStartedAtMs) {
    const sessionMs = Math.max(0, now - u.lastStartedAtMs);
    u.totalOnlineMs += sessionMs;
    u.lastStartedAtMs = null;
  }
  saveUptime(u, uptimeFile);
  return u;
}

function uptimeSummary(uptimeFile = UPTIME_FILE, stateFile = STATE_FILE) {
  const u = loadUptime(uptimeFile);
  const now = nowMs();
  // 当前是否在线（有 lastStartedAtMs 且进程存在）
  let running = false;
  let currentSessionMs = 0;
  const state = loadRunStateSafe(stateFile);
  if (state && state.pid && isPidAlive(state.pid)) {
    running = true;
    if (u.lastStartedAtMs) currentSessionMs = now - u.lastStartedAtMs;
  }
  return {
    running,
    firstStartedAtMs: u.firstStartedAtMs,
    totalOnlineMs: u.totalOnlineMs + currentSessionMs,
    totalStopCount: u.stops.length,
    lastStop: u.stops[u.stops.length - 1] || null,
    currentSessionMs,
    totalOnlineHuman: humanize(u.totalOnlineMs + currentSessionMs),
    firstStartedHuman: u.firstStartedAtMs ? new Date(u.firstStartedAtMs).toISOString() : null,
  };
}

function loadRunStateSafe(stateFile = STATE_FILE) {
  try { return JSON.parse(readFileSync(stateFile, "utf8")); }
  catch { return null; }
}

// 跨平台 PID 存活检测（Windows 用 tasklist / 其余用 kill -0）
function isPidAlive(pid) {
  try {
    if (process.platform === "win32") {
      const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8" });
      return r.stdout.includes(String(pid));
    }
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function humanize(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${sec}s`);
  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// 统一 CLI 动作
// ---------------------------------------------------------------------------
function actionStart(stateFile = STATE_FILE) {
  // 唯一实例锁兜底：若已有守护进程存活，拒绝重复启动
  const state = loadRunStateSafe(stateFile);
  if (state && state.pid && isPidAlive(state.pid)) {
    return { ok: false, reason: `ALREADY_RUNNING pid=${state.pid}` };
  }
  if (!existsSync(DAEMON_SCRIPT)) {
    return { ok: false, reason: `DAEMON_SCRIPT_MISSING: ${DAEMON_SCRIPT}` };
  }
  const child = spawn(process.execPath, [DAEMON_SCRIPT], {
    cwd: SERVER_DIR,
    env: process.env,
    stdio: "ignore",
    detached: true,   // 独立进程组，父进程（supervisor-ctl）退出后 daemon 继续常驻
  });
  child.unref();      // 让父进程可正常退出，不等待 daemon 子进程
  child.on("error", (e) => {
    // 后台错误记录到日志
    try {
      mkdirSync(LOG_DIR, { recursive: true });
      writeFileSync(path.join(LOG_DIR, "supervisor-ctl.log"), JSON.stringify({ ts: nowIso(), level: "error", msg: "daemon spawn error", error: e.message }) + "\n", { flag: "a" });
    } catch {}
  });
  recordStart();
  // daemon 在自身 main() 内会把 run-state.json 的 pid 更新为 daemon 真实 pid；
  // 这里返回的 child.pid 是 spawn 时的临时值，仅作启动回执。
  return { ok: true, pid: child.pid, action: "start" };
}

function actionStop(reason = "operator", stateFile = STATE_FILE) {
  const state = loadRunStateSafe(stateFile);
  if (!state || !state.pid) {
    return { ok: false, reason: "NOT_RUNNING" };
  }
  if (!isPidAlive(state.pid)) {
    // 进程已死但状态残留 → 清理并记录停机
    recordStop("already_dead");
    return { ok: false, reason: "PROCESS_DEAD_CLEANED" };
  }
  try {
    process.kill(state.pid, "SIGTERM");
  } catch (e) {
    return { ok: false, reason: `KILL_FAILED: ${e.message}` };
  }
  recordStop(reason);
  return { ok: true, action: "stop", stoppedPid: state.pid, reason };
}

async function actionStatus() {
  const health = await checkAllServices({ runtimeDir: RUNTIME_DIR, nowMs: nowMs(), tickIntervalMs: 60000 });
  const disk = checkDiskSpace();
  const uptime = uptimeSummary();
  const state = loadRunStateSafe();
  const heartbeat = readAutopilotHeartbeat(RUNTIME_DIR);
  return {
    ok: true,
    services: health.results.map((s) => ({ name: s.name, healthy: s.healthy, reason: s.reason, port: s.port })),
    allHealthy: health.allHealthy,
    heartbeat: heartbeat ? { seq: heartbeat.seq, ageMs: nowMs() - (heartbeat.lastBeatMs || 0) } : null,
    disk,
    uptime,
    daemon: state ? { pid: state.pid, startedAtMs: state.startedAtMs, daemonBinding: state.daemonBinding, serviceVersion: state.serviceVersion } : null,
    restartBudget: RESTART_BUDGET,
    riskLock: readRiskLockState(),
  };
}

// 读取风险锁状态（只读，绝不解除）
function readRiskLockState() {
  const p = path.join(SUPERVISOR_DIR, "risk-lock.json");
  try {
    const raw = JSON.parse(readFileSync(p, "utf8"));
    return { locked: !!raw.locked, reason: raw.reason || null, lockedAtMs: raw.lockedAtMs || null };
  } catch {
    return { locked: false, reason: null };
  }
}

// ---------------------------------------------------------------------------
// CLI 入口
// ---------------------------------------------------------------------------
const HELP = `supervisor-ctl.mjs — M7 统一运营控制

用法:
  node supervisor-ctl.mjs <command> [reason]

命令:
  start           以独立子进程拉起 Supervisor 守护进程（唯一实例锁兜底）
  stop [reason]   优雅停止守护进程，记录停机时间与原因
  restart         停止后重新启动
  status          查询四服务健康 + 磁盘空间 + 在线时间 + 重启预算 + 风险锁

示例:
  node supervisor-ctl.mjs start
  node supervisor-ctl.mjs stop "maintenance"
  node supervisor-ctl.mjs status
`;

async function main() {
  const cmd = process.argv[2] || "status";
  const reason = process.argv[3];

  switch (cmd) {
    case "start": {
      const r = actionStart();
      console.log(JSON.stringify(r, null, 2));
      process.exit(r.ok ? 0 : 1);
      break;
    }
    case "stop": {
      const r = actionStop(reason || "operator");
      console.log(JSON.stringify(r, null, 2));
      process.exit(r.ok ? 0 : 1);
      break;
    }
    case "restart": {
      const s = actionStop(reason || "restart");
      const r = actionStart();
      console.log(JSON.stringify({ stop: s, start: r }, null, 2));
      process.exit(r.ok ? 0 : 1);
      break;
    }
    case "status": {
      const r = await actionStatus();
      console.log(JSON.stringify(r, null, 2));
      process.exit(0);
      break;
    }
    default: {
      console.log(HELP);
      process.exit(cmd === "help" ? 0 : 1);
    }
  }
}

const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("supervisor-ctl.mjs");
if (isDirectRun) {
  main();
}

export { checkDiskSpace, uptimeSummary, recordStart, recordStop, actionStart, actionStop, actionStatus, isPidAlive, humanize };

export const __test = { checkDiskSpace, uptimeSummary, recordStart, recordStop, actionStart, actionStop, isPidAlive, humanize, loadRunStateSafe, readRiskLockState, DISK_WARN_BYTES, STATE_FILE, UPTIME_FILE };
