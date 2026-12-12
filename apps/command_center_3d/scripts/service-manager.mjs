// JEV/WTIP 统一产品运行架构 — 端口注册表 + 进程管理器（G17）
//
// 唯一产品入口：JEV 4781（前端）/ 4791（权威模拟交易后端）。
// 辅助服务：4792 Event Bridge（只读事件桥，G15）。
// WTIP Python 后端（8000）/ 前端（5173）作为可选量化研究服务，默认不启动。
//
// 能力：status（健康检查+重复检测）/ start / stop / restart。
// Windows 原生：纯 Node stdlib（netstat 不可用，用 fetch 健康探测 + 进程表）。

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/* —— 端口注册表（唯一事实来源） —— */
export const SERVICES = Object.freeze([
  {
    id: "jev-backend",
    name: "JEV 权威模拟交易后端",
    port: 4791,
    health: "/api/jev/health",
    cmd: "node",
    args: ["server/trading_api.mjs"],
    cwd: process.cwd(),
    required: true,
    note: "冻结 adapter + paper-server 引擎 + D1 账本；唯一权威交易账本",
  },
  {
    id: "jev-frontend",
    name: "JEV 前端（视频复刻终端）",
    port: 4781,
    health: "/terminal.html",
    cmd: "node",
    args: ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "4781"],
    cwd: process.cwd(),
    required: true,
    note: "唯一产品前端入口（#real 切真实数据）；直接 node 调 vite bin 避免 npx fork 失败",
  },
  {
    id: "event-bridge",
    name: "Event Bridge（只读事件桥）",
    port: 4792,
    health: "/health",
    cmd: "node",
    args: ["server/event-bridge.mjs"],
    cwd: process.cwd(),
    required: false,
    note: "G15 只读 SSE 事件桥，非原生推送（REST 轮询生成）",
  },
  {
    id: "autopilot",
    name: "Autopilot 自主驾驶中枢（纸面闭环）",
    port: 4793,
    health: "/health",
    cmd: "node",
    args: ["server/autopilot.mjs"],
    env: { JEV_AUTOPILOT_MODE: "PAPER" },
    cwd: process.cwd(),
    required: false,
    note: "100% 自主运行：行情→策略→风控→纸面下单→记账→复盘；fail-closed（仅 PAPER）",
  },
  {
    id: "wtip-backend",
    name: "WTIP Python 量化研究服务",
    port: 8000,
    health: "/docs",
    cmd: "python",
    args: ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"],
    cwd: null, // 需指定 wtip/backend 目录，默认不启动
    required: false,
    note: "可选：TA-Lib/VectorBT/DuckDB/skfolio/QuantStats 研究；不与 JEV 共用账户",
  },
  {
    id: "wtip-frontend",
    name: "WTIP 独立前端",
    port: 5173,
    health: "/",
    cmd: "npx",
    args: ["vite"],
    cwd: null, // 需指定 wtip/frontend 目录，默认不启动
    required: false,
    note: "可选：独立量化研究前端；非产品入口",
  },
]);

/* —— 健康探测 ——
 * G21-P4 硬约束：
 *   1. 必须 HTTP 200（不是 <500）
 *   2. JSON 健康端点必须 ok=true
 *   3. 404/401 绝不认定为健康
 *   4. autopilot 额外检查 heartbeat lastTickMs（心跳过期 = 不健康）
 */
async function probe(port, healthPath) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`http://127.0.0.1:${port}${healthPath}`, { signal: ctrl.signal });
    clearTimeout(t);
    if (res.status !== 200) return false; // 404/401/5xx 一律不健康
    // JSON 健康端点：解析并检查 ok=true（若 body 是 JSON）
    const text = await res.text().catch(() => "");
    if (text.trim().startsWith("{")) {
      try {
        const j = JSON.parse(text);
        if (j && typeof j.ok === "boolean") return j.ok === true;
      } catch { /* 非 JSON，回退到 200 即健康 */ }
    }
    return true;
  } catch {
    return false;
  }
}

/* —— autopilot 心跳探测（G21-P4 第 4/5 条） ——
 * 读 autopilot 写的心跳文件，检查 lastTickMs 是否过期（默认 5 分钟无 tick 视为心跳过期）。
 * 心跳过期 → 返回 false（应触发重启恢复）。 */
export function probeAutopilotHeartbeat({ staleMs = 5 * 60 * 1000 } = {}) {
  try {
    const p = "server/runtime/autopilot-heartbeat.json";
    if (!fs.existsSync(p)) return { ok: false, reason: "no heartbeat file" };
    const hb = JSON.parse(fs.readFileSync(p, "utf8"));
    const lastTickMs = hb.lastTickMs ?? hb.lastBeatMs ?? 0;
    const age = Date.now() - lastTickMs;
    if (age > staleMs) return { ok: false, reason: `heartbeat stale (${age}ms > ${staleMs}ms)`, lastTickMs, ageMs: age };
    return { ok: true, lastTickMs, ageMs: age };
  } catch (e) {
    return { ok: false, reason: "heartbeat read error: " + e.message };
  }
}

/* —— status：健康检查 + 重复检测 —— */
export async function status() {
  const rows = [];
  for (const s of SERVICES) {
    const ok = await probe(s.port, s.health);
    rows.push({
      id: s.id,
      name: s.name,
      port: s.port,
      healthy: ok,
      required: s.required,
      note: s.note,
    });
  }
  return rows;
}

/* —— PID 记录（供 G22-2 真正重启：HTTP 200 但心跳失效的僵尸进程需 kill 后重启） —— */
const PID_DIR = path.join(process.cwd(), "server", "runtime", "pids");
function pidFile(id) { return path.join(PID_DIR, `${id}.pid`); }
function ensurePidDir() { fs.mkdirSync(PID_DIR, { recursive: true }); }
function readPid(id) {
  try {
    const p = pidFile(id);
    if (!fs.existsSync(p)) return null;
    const v = Number(fs.readFileSync(p, "utf8").trim());
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch { return null; }
}
function writePid(id, pid) { ensurePidDir(); fs.writeFileSync(pidFile(id), String(pid)); }
function clearPid(id) { try { fs.rmSync(pidFile(id), { force: true }); } catch {} }

// 通过端口查找占用进程 PID（Windows：netstat -ano；Unix：lsof）。找不到返回 null。
function findPidByPort(port) {
  return new Promise((resolve) => {
    const cmd = process.platform === "win32"
      ? spawn("netstat", ["-ano", "-p", "TCP"], { stdio: ["ignore", "pipe", "ignore"] })
      : spawn("sh", ["-c", `lsof -t -iTCP:${port} -sTCP:LISTEN`], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    cmd.stdout.on("data", (c) => (out += c));
    cmd.on("error", () => resolve(null));
    cmd.on("close", () => {
      const lines = out.split(/\r?\n/);
      for (const line of lines) {
        if (!line.includes(`:${port}`)) continue;
        if (process.platform === "win32") {
          const m = line.match(/(\d+)\s*$/);
          if (m) return resolve(Number(m[1]));
        } else {
          const m = line.trim().match(/^(\d+)/);
          if (m) return resolve(Number(m[1]));
        }
      }
      resolve(null);
    });
  });
}

// 强制 kill 指定 PID（Windows：taskkill /F；Unix：SIGKILL）
function killPid(pid) {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      const c = spawn("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore" });
      c.on("error", () => resolve(false));
      c.on("close", (code) => resolve(code === 0));
    } else {
      try { process.kill(pid, "SIGKILL"); resolve(true); } catch { resolve(false); }
    }
  });
}

/* —— stop：停止服务（kill 进程 + 清 PID 记录） —— */
export async function stopService(id) {
  const s = SERVICES.find((x) => x.id === id);
  if (!s) return { ok: false, error: `UNKNOWN_SERVICE: ${id}` };
  let pid = readPid(id);
  if (!pid) pid = await findPidByPort(s.port);
  if (!pid) return { ok: true, stopped: false, note: `${s.name} 无运行实例（无 PID 记录且端口无占用）` };
  const killed = await killPid(pid);
  clearPid(id);
  return { ok: killed, stopped: killed, pid, note: killed ? `${s.name} 已停止（PID ${pid}）` : `${s.name} 停止失败（PID ${pid}）` };
}

/* —— restart：真正重启（G22-2）—— 先 kill 现有实例，再启动新实例。
 * 与 startService 的关键区别：startService 在端口 200 时直接 skip（避免重复实例）；
 * 但「HTTP 200 而心跳失效」的僵尸进程需要真正 kill 掉再拉起，restartService 就是干这个的。 —— */
export async function restartService(id) {
  const s = SERVICES.find((x) => x.id === id);
  if (!s) return { ok: false, error: `UNKNOWN_SERVICE: ${id}` };
  const stop = await stopService(id);
  // 等待端口释放
  await new Promise((r) => setTimeout(r, 800));
  const start = await startService(id);
  return { ok: start.ok, stopped: stop, started: start, note: `${s.name} 重启：${stop.note} → ${start.note || start.error}` };
}

/* —— start：启动服务（已健康则跳过，避免重复实例） —— */
export async function startService(id) {
  const s = SERVICES.find((x) => x.id === id);
  if (!s) return { ok: false, error: `UNKNOWN_SERVICE: ${id}` };
  if (!s.cwd) return { ok: false, error: `${id} 需要指定工作目录，默认不启动（可选研究服务）` };
  if (await probe(s.port, s.health)) {
    return { ok: true, skipped: true, note: `${s.name} 已在运行（端口 ${s.port} 健康），不重复启动` };
  }
  const child = spawn(s.cmd, s.args, {
    cwd: s.cwd,
    stdio: "ignore",
    detached: true,   // 独立进程组，父进程退出后子进程继续存活（Windows 常驻服务）
    env: { ...process.env, ...(s.env || {}) },
  });
  writePid(id, child.pid);
  child.on("error", () => { clearPid(id); });
  child.unref();      // 让父进程可正常退出，不等待子进程
  return { ok: true, started: true, pid: child.pid, note: `${s.name} 启动中（PID ${child.pid}）` };
}

/* —— 日志（独立文件 + 轮转，G21-P4 第 10 条） —— */
const LOG_DIR = path.join(process.cwd(), "server", "runtime", "watchdog-logs");
const MAX_LOG_BYTES = 1024 * 1024; // 1MB 轮转阈值
const MAX_LOG_FILES = 5; // 保留 5 个历史轮转文件

function ensureLogDir() { fs.mkdirSync(LOG_DIR, { recursive: true }); }

function rotateIfNeeded(logPath) {
  if (!fs.existsSync(logPath)) return;
  const size = fs.statSync(logPath).size;
  if (size < MAX_LOG_BYTES) return;
  for (let i = MAX_LOG_FILES - 1; i >= 1; i--) {
    const old = `${logPath}.${i}`;
    const next = `${logPath}.${i + 1}`;
    if (fs.existsSync(old)) fs.renameSync(old, next);
  }
  fs.renameSync(logPath, `${logPath}.1`);
}

function wlog(serviceId, line) {
  ensureLogDir();
  const logPath = path.join(LOG_DIR, `${serviceId}.log`);
  rotateIfNeeded(logPath);
  fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`);
}

/* —— watchdog：崩溃自愈（定期探测 + 自动重启，带最大重启次数防抖） ——
 * G21-P4 增强：
 *   - autopilot 额外检查 heartbeat lastTickMs（心跳过期 → 重启恢复）
 *   - 重启失败报警（写日志 + stderr）
 *   - 日志写独立文件 + 轮转
 */
export async function watchdog(ids, { intervalMs = 10000, maxRestarts = 5 } = {}) {
  const targets = ids && ids.length
    ? SERVICES.filter((s) => ids.includes(s.id))
    : SERVICES.filter((s) => s.cwd); // 默认监控所有可启动服务
  const restartCount = new Map();
  console.log(`watchdog 启动：监控 ${targets.map((s) => s.id).join(", ")}（间隔 ${intervalMs}ms，最大重启 ${maxRestarts} 次）`);

  const loop = async () => {
    for (const s of targets) {
      let ok = await probe(s.port, s.health);
      // autopilot 专项：即使端口 200，心跳过期也算不健康
      let heartbeatStale = false;
      if (ok && s.id === "autopilot") {
        const hb = await probeAutopilotHeartbeat();
        if (!hb.ok) {
          ok = false;
          heartbeatStale = true;
          console.log(`  [watchdog] ${s.id} 心跳过期（${hb.reason}），标记不健康`);
          wlog(s.id, `heartbeat stale: ${hb.reason}`);
        }
      }
      if (!ok) {
        const count = restartCount.get(s.id) || 0;
        if (count >= maxRestarts) {
          const alarm = `[ALARM] ${s.id} 已达最大重启次数（${maxRestarts}），停止自愈，需人工介入`;
          console.log("  [watchdog] " + alarm);
          wlog(s.id, alarm);
          continue;
        }
        console.log(`  [watchdog] ${s.id} ${heartbeatStale ? "心跳失效" : "失联"}，尝试${heartbeatStale ? "真正重启" : "重启"}（第 ${count + 1}/${maxRestarts} 次）...`);
        wlog(s.id, `${heartbeatStale ? "heartbeat-stale" : "down"}, restart attempt ${count + 1}/${maxRestarts}`);
        // G22-2：心跳失效时端口仍 200，startService 会 skip；必须用 restartService 真正 kill + 重启
        const r = heartbeatStale ? await restartService(s.id) : await startService(s.id);
        restartCount.set(s.id, count + 1);
        if (!r.ok && !r.started) {
          const alarm = `[ALARM] ${s.id} 重启失败: ${r.error || r.note}`;
          console.error("  [watchdog] " + alarm);
          wlog(s.id, alarm);
        } else {
          console.log(`  [watchdog] ${s.id}: ${r.note}`);
          wlog(s.id, `restarted: ${r.note}`);
        }
      } else {
        restartCount.set(s.id, 0); // 健康则重置重启计数
      }
    }
  };

  // 立即探测一次，然后定期（不 unref，让 timer 保持进程存活）
  await loop();
  const timer = setInterval(loop, intervalMs);
  return { stop: () => clearInterval(timer) };
}

/* —— CLI 入口 —— */
const [,, action, target] = process.argv;

async function main() {
  if (action === "status") {
    const rows = await status();
    console.log("服务状态：");
    for (const r of rows) {
      console.log(`  [${r.healthy ? "OK" : "DOWN"}] ${r.name} (${r.port})${r.required ? " [必需]" : ""} — ${r.note}`);
    }
    const requiredDown = rows.filter((r) => r.required && !r.healthy);
    if (requiredDown.length) {
      console.log(`\n⚠️  必需服务未运行：${requiredDown.map((r) => r.name).join(", ")}`);
      process.exitCode = 1;
    } else {
      console.log("\n✅ 所有必需服务健康");
    }
  } else if (action === "start") {
    const ids = target ? [target] : SERVICES.filter((s) => s.required && s.cwd).map((s) => s.id);
    for (const id of ids) {
      const r = await startService(id);
      console.log(`  start ${id}: ${r.error || r.note}`);
    }
  } else if (action === "stop") {
    const ids = target ? [target] : SERVICES.filter((s) => s.cwd).map((s) => s.id);
    for (const id of ids) {
      const r = await stopService(id);
      console.log(`  stop ${id}: ${r.error || r.note}`);
    }
  } else if (action === "restart") {
    if (!target) { console.log("restart 需指定服务 ID"); process.exitCode = 1; return; }
    const r = await restartService(target);
    console.log(`  restart ${target}: ${r.error || r.note}`);
  } else if (action === "watchdog") {
    // 崩溃自愈：watchdog [serviceId1,serviceId2]（缺省监控全部可启动服务）
    const ids = target ? target.split(",") : null;
    await watchdog(ids);
    console.log("\nwatchdog 运行中（Ctrl+C 停止）...");
  } else {
    console.log("用法: node scripts/service-manager.mjs <status|start [serviceId]|stop [serviceId]|restart <serviceId>|watchdog [serviceIds]>");
    console.log("服务 ID:", SERVICES.map((s) => s.id).join(", "));
  }
}

/* 直接执行入口：仅当 argv[1] 指向 service-manager.mjs 时执行（import 时不触发） */
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("service-manager.mjs");
if (isDirectRun) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
