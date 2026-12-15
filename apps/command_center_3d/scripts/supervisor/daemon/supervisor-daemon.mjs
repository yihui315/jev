// scripts/supervisor/daemon/supervisor-daemon.mjs — M7 统一 Supervisor 守护进程入口
//
// 定位：把九阶段幂等编排骨架（supervisor.mjs）接上真实服务管理，实现
// 无需 WorkBuddy 会话持续打开的 24/7 独立运行模式。
//
// 统一管理四个服务：4781 前端 / 4791 权威后端 / 4792 Event Bridge / 4793 Autopilot。
//
// 能力（执行令 M7 要求）：
//   - 唯一实例锁（复用 leader-election 文件锁 'wx' 原子排他）
//   - PID 及启动时间记录
//   - 持久化运行配置
//   - 心跳监控（复用 watchdog）
//   - 自动恢复（DOWN 服务重启，带重启预算）
//   - 故障告警（stderr + 运行日志）
//   - 日志轮转
//   - 研究任务恢复（复用 supervisor resume）
//   - 版本身份校验（复用 kill-switch / 账本哈希链）
//
// 硬约束：
//   - 自动恢复不得解除风险锁（risk lock 仅人工/授权解除）。
//   - 不把 HTTP 200 等同于健康：校验有效 tick 前进 + 引擎 SHA。
//   - 重启预算耗尽 → 停止自动重启并告警，绝不无限重启循环。

import { createSupervisor, STAGES, DAEMON_BINDING } from "../supervisor.mjs";
import { makeDeps } from "../core.mjs";
import { createNodeFs } from "./node-fs.mjs";
import { checkAllServices } from "./service-health.mjs";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, statSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..", ".."); // scripts/supervisor/daemon -> command_center_3d
const SERVER_DIR = path.join(PROJECT_ROOT, "server");
const RUNTIME_DIR = process.env.JCC_RUNTIME_DIR || path.join(SERVER_DIR, "runtime");
const SUPERVISOR_DIR = process.env.JCC_SUPERVISOR_DIR || path.join(RUNTIME_DIR, "supervisor");
const LOG_DIR = process.env.JCC_LOG_DIR || path.join(RUNTIME_DIR, "logs");

// 服务启动命令定义（供自动恢复）
const SERVICE_CMDS = Object.freeze({
  trading_api_4791: { script: "trading_api.mjs", args: [], env: {} },
  event_bridge_4792: { script: "event-bridge.mjs", args: [], env: {} },
  autopilot_4793: { script: "autopilot.mjs", args: [], env: { JEV_AUTOPILOT_MODE: "PAPER" } },
  // 前端 4781 由 vite 管理，Supervisor 不自动拉起（避免与 dev 冲突），仅监控
});

const RESTART_BUDGET = Object.freeze({ windowMs: 10 * 60 * 1000, maxRestarts: 3 }); // 10 分钟内最多 3 次
const LOG_MAX_BYTES = 5 * 1024 * 1024; // 5MB 轮转

const nowIso = () => new Date().toISOString();
const nowMs = () => Date.now();

// ---------------------------------------------------------------------------
// 运行状态持久化（PID / 启动时间 / 重启预算）
// ---------------------------------------------------------------------------
function loadRunState() {
  const p = path.join(SUPERVISOR_DIR, "run-state.json");
  try { return JSON.parse(readFileSync(p, "utf8")); }
  catch { return { pid: process.pid, startedAtMs: nowMs(), restarts: {} }; }
}

function saveRunState(state) {
  mkdirSync(SUPERVISOR_DIR, { recursive: true });
  const tmp = path.join(SUPERVISOR_DIR, "run-state.json.tmp");
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path.join(SUPERVISOR_DIR, "run-state.json"));
}

// ---------------------------------------------------------------------------
// 重启预算检查
// ---------------------------------------------------------------------------
function restartBudgetExceeded(state, serviceName) {
  const entry = state.restarts[serviceName] || { timestamps: [] };
  const windowStart = nowMs() - RESTART_BUDGET.windowMs;
  const recent = entry.timestamps.filter((t) => t > windowStart);
  return recent.length >= RESTART_BUDGET.maxRestarts;
}

function recordRestart(state, serviceName) {
  const entry = state.restarts[serviceName] || { timestamps: [] };
  const windowStart = nowMs() - RESTART_BUDGET.windowMs;
  entry.timestamps = entry.timestamps.filter((t) => t > windowStart);
  entry.timestamps.push(nowMs());
  state.restarts[serviceName] = entry;
  return state;
}

// ---------------------------------------------------------------------------
// 日志轮转
// ---------------------------------------------------------------------------
function rotateLog(name) {
  const p = path.join(LOG_DIR, name);
  try {
    if (existsSync(p) && statSync(p).size > LOG_MAX_BYTES) {
      const rotated = `${p}.${nowIso().replace(/[:.]/g, "-")}`;
      renameSync(p, rotated);
      return true;
    }
  } catch {}
  return false;
}

function logLine(level, msg, meta = {}) {
  mkdirSync(LOG_DIR, { recursive: true });
  rotateLog("supervisor.log");
  const line = JSON.stringify({ ts: nowIso(), level, msg, ...meta });
  appendFileSync(path.join(LOG_DIR, "supervisor.log"), line + "\n");
  console.log(line);
}

// ---------------------------------------------------------------------------
// 自动恢复：启动 DOWN 的必选服务（带重启预算 + 风险锁保护）
// ---------------------------------------------------------------------------
function startService(serviceName, state) {
  const cmd = SERVICE_CMDS[serviceName];
  if (!cmd) return { started: false, reason: "NO_CMD_DEFINED" };
  if (restartBudgetExceeded(state, serviceName)) {
    return { started: false, reason: "RESTART_BUDGET_EXCEEDED" };
  }
  const scriptPath = path.join(SERVER_DIR, cmd.script);
  if (!existsSync(scriptPath)) {
    return { started: false, reason: `SCRIPT_MISSING: ${cmd.script}` };
  }
  try {
    const child = spawn(process.execPath, [scriptPath, ...cmd.args], {
      cwd: SERVER_DIR,
      env: { ...process.env, ...cmd.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
    });
    child.stdout.on("data", (d) => appendFileSync(path.join(LOG_DIR, `${serviceName}.log`), d));
    child.stderr.on("data", (d) => appendFileSync(path.join(LOG_DIR, `${serviceName}.log`), d));
    child.on("error", (e) => logLine("error", `service spawn error: ${serviceName}`, { error: e.message }));
    recordRestart(state, serviceName);
    return { started: true, pid: child.pid, service: serviceName };
  } catch (e) {
    return { started: false, reason: `SPAWN_FAILED: ${e.message}` };
  }
}

// ---------------------------------------------------------------------------
// 真实 cycleImpl：每个守护周期检查服务健康 + 自动恢复
// ---------------------------------------------------------------------------
function makeDaemonCycleImpl() {
  return async ({ runId, cycle }) => {
    const ctx = { runtimeDir: RUNTIME_DIR, nowMs: nowMs(), tickIntervalMs: 60000 };
    const health = await checkAllServices(ctx);

    // 自动恢复 DOWN 的必选服务（不解除风险锁）
    const restarted = [];
    for (const svc of health.unhealthy) {
      const state = loadRunState();
      const r = startService(svc.name, state);
      saveRunState(state);
      if (r.started) restarted.push(svc.name);
      else logLine("warn", `auto-recovery failed: ${svc.name}`, r);
    }

    // 告警：仍有必选服务不健康
    if (health.unhealthy.length > restarted.length) {
      logLine("error", "services unhealthy after recovery", {
        unhealthy: health.unhealthy.map((s) => s.name),
        restarted,
      });
    }

    return {
      ok: true,
      dataLabel: "DAEMON_HEALTH_CHECK",
      cycle,
      unhealthy: health.unhealthy.map((s) => s.name),
      restarted,
      heartbeatSeq: health.heartbeat?.seq ?? null,
    };
  };
}

// ---------------------------------------------------------------------------
// 守护主循环
// ---------------------------------------------------------------------------
const CYCLE_INTERVAL_MS = Number(process.env.JCC_SUPERVISOR_INTERVAL_MS || 60000); // 默认 60s

async function main() {
  mkdirSync(SUPERVISOR_DIR, { recursive: true });
  mkdirSync(LOG_DIR, { recursive: true });

  // 唯一实例锁：用 leader-election 的 lock 文件（'wx' 原子排他）
  const deps = makeDeps({
    fsImpl: createNodeFs(),
    nowMs: nowMs,
    baseDir: SUPERVISOR_DIR,
    cycleImpl: makeDaemonCycleImpl(),
    sleepImpl: (ms) => new Promise((r) => setTimeout(r, ms)),
  });

  const supervisor = createSupervisor(deps);

  // 记录 PID + 启动时间
  const state = loadRunState();
  state.pid = process.pid;
  state.startedAtMs = nowMs();
  state.daemonBinding = "WIRED"; // M7 接线完成，不再是 DECLARED_NOT_WIRED
  state.serviceVersion = "jev-supervisor/1.0.0";
  saveRunState(state);

  logLine("info", "supervisor daemon started", {
    pid: process.pid,
    baseDir: SUPERVISOR_DIR,
    intervalMs: CYCLE_INTERVAL_MS,
    daemonBinding: state.daemonBinding,
  });

  // 初始健康检查立即执行
  let cycle = 0;
  const runId = `daemon-${nowIso().replace(/[:.]/g, "-")}`;

  async function loop() {
    try {
      const result = await supervisor.runCycle({ runId, cycle });
      cycle++;
      if (result.status !== "COMPLETED") {
        logLine("warn", `cycle not completed: ${result.status}`, result.note || {});
      }
    } catch (e) {
      logLine("error", "cycle crashed", { error: e.message });
    }
    // 每日报告调度（T2）：北京 08:00 生成前一日报告。幂等，失败不阻断健康检查。
    try {
      const { maybeRunDailyReport } = await import("../../daily_report_scheduler.mjs");
      const r = await maybeRunDailyReport();
      if (r.generated) logLine("info", "daily report generated", { targetDay: r.targetDay, mdPath: r.mdPath });
      else if (r.error) logLine("warn", "daily report failed", { error: r.error });
    } catch (e) {
      logLine("warn", "daily report scheduler unavailable", { error: e.message });
    }
  }

  await loop();
  setInterval(loop, CYCLE_INTERVAL_MS);

  // 优雅退出
  const shutdown = () => {
    logLine("info", "supervisor daemon shutting down");
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// 仅直接执行时启动；import 时不触发（供测试）
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("supervisor-daemon.mjs");
if (isDirectRun) {
  main().catch((e) => {
    logLine("error", "daemon fatal", { error: e.message });
    process.exit(1);
  });
}

export { makeDaemonCycleImpl, restartBudgetExceeded, recordRestart, loadRunState, saveRunState, SERVICE_CMDS, RESTART_BUDGET, LOG_MAX_BYTES };
