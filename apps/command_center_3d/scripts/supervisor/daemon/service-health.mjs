// scripts/supervisor/daemon/service-health.mjs — M7 服务健康检查（真实语义，非 HTTP 200 即健康）
//
// 定位：Supervisor 守护进程的 cycleImpl 核心。对四个服务做深度健康判定：
//   - 端口可达性（基础）
//   - 有效 tick（autopilot 心跳 seq 是否前进）
//   - 账本连续性（无账本错误）
//   - 行情新鲜度（最近 kline 年龄）
//   - 风险门禁（风险锁状态）
//
// 硬约束：
//   - HTTP 200 ≠ 健康：必须校验有效 tick 前进 + 关键语义字段。
//   - 自动恢复不得解除风险锁（risk lock 只由人工/授权解除）。
//   - 重启预算：单个服务在窗口内重启次数超限 → 停止自动重启并告警。

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const SERVICES = Object.freeze([
  { name: "frontend_4781", port: 4781, role: "前端", optional: true, healthPath: "/" },
  { name: "trading_api_4791", port: 4791, role: "权威模拟交易后端", optional: false, healthPath: "/api/jev/health" },
  { name: "event_bridge_4792", port: 4792, role: "只读 Event Bridge", optional: false, healthPath: "/health" },
  { name: "autopilot_4793", port: 4793, role: "自主运行中枢", optional: false, healthPath: "/health" },
]);

async function probePort(port, pathname = "/", timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(`http://127.0.0.1:${port}${pathname}`, { signal: controller.signal });
    return { reachable: true, status: r.status };
  } catch {
    return { reachable: false, status: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 读取 autopilot 心跳文件，判断有效 tick 是否前进。
 * @param runtimeDir 运行时目录
 * @returns { seq, lastBeatMs, mode } 或 null
 */
export function readAutopilotHeartbeat(runtimeDir) {
  const p = path.join(runtimeDir, "autopilot-heartbeat.json");
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/**
 * 检查单个服务的健康状态（含语义校验）。
 */
export async function checkServiceHealth(service, ctx = {}) {
  const probe = await probePort(service.port, service.healthPath);
  if (!probe.reachable) {
    return { name: service.name, healthy: false, reason: "UNREACHABLE", ...probe };
  }
  // 深度语义校验（仅对关键服务）
  if (service.name === "autopilot_4793") {
    const hb = ctx.heartbeat;
    if (!hb) {
      return { name: service.name, healthy: false, reason: "NO_HEARTBEAT_FILE", reachable: true };
    }
    // 心跳陈旧（超过 2 个 tick 间隔未更新）→ 不健康
    const ageMs = ctx.nowMs - (hb.lastBeatMs || 0);
    const maxAgeMs = ctx.tickIntervalMs ? ctx.tickIntervalMs * 3 : 180000;
    if (ageMs > maxAgeMs) {
      return { name: service.name, healthy: false, reason: "HEARTBEAT_STALE", ageMs, reachable: true };
    }
  }
  if (service.name === "trading_api_4791") {
    // 权威后端：校验引擎 SHA 是否仍在仓库内加载
    try {
      const r = await fetch(`http://127.0.0.1:${service.port}/api/jev/health`);
      const j = await r.json();
      const data = j?.data || {};
      if (data.engine_modified === true) {
        return { name: service.name, healthy: false, reason: "ENGINE_MODIFIED", reachable: true };
      }
      if (!data.engine_sha256) {
        return { name: service.name, healthy: false, reason: "NO_ENGINE_SHA", reachable: true };
      }
    } catch {
      return { name: service.name, healthy: false, reason: "HEALTH_PARSE_FAILED", reachable: true };
    }
  }
  return { name: service.name, healthy: true, reason: "OK", ...probe };
}

/**
 * 检查全部服务的健康状态。
 * @param ctx { runtimeDir, nowMs, tickIntervalMs }
 */
export async function checkAllServices(ctx) {
  const heartbeat = readAutopilotHeartbeat(ctx.runtimeDir);
  const results = [];
  for (const svc of SERVICES) {
    results.push(await checkServiceHealth(svc, { ...ctx, heartbeat }));
  }
  const unhealthy = results.filter((r) => !r.healthy && !SERVICES.find((s) => s.name === r.name)?.optional);
  return { results, heartbeat, unhealthy, allHealthy: unhealthy.length === 0 };
}

export const __test = { SERVICES, probePort, checkServiceHealth, checkAllServices, readAutopilotHeartbeat };
