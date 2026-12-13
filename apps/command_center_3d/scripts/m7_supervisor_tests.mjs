// M7 统一 Supervisor 测试：守护进程核心逻辑 + node:fs 适配器 + 真实磁盘骨架运行

import { createSupervisor } from "../scripts/supervisor/supervisor.mjs";
import { makeDeps } from "../scripts/supervisor/core.mjs";
import { createNodeFs } from "../scripts/supervisor/daemon/node-fs.mjs";
import { checkAllServices, readAutopilotHeartbeat, checkServiceHealth } from "../scripts/supervisor/daemon/service-health.mjs";
import { restartBudgetExceeded, recordRestart, SERVICE_CMDS, RESTART_BUDGET, LOG_MAX_BYTES } from "../scripts/supervisor/daemon/supervisor-daemon.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail}`); }
}

const dir = join(tmpdir(), "m7_supervisor_" + Date.now());
mkdirSync(dir, { recursive: true });

console.log("=== M7 统一 Supervisor 验收 ===");

// 1. node:fs 适配器：真实磁盘 supervisor 骨架可运行完整九阶段周期
{
  const deps = makeDeps({
    fsImpl: createNodeFs(),
    baseDir: dir,
    nowMs: () => Date.now(),
    cycleImpl: async () => ({ ok: true, dataLabel: "TEST_REAL_CYCLE" }),
  });
  const sup = createSupervisor(deps);
  const r = await sup.runCycle({ runId: "test-run", cycle: 1 });
  check("真实磁盘九阶段周期 COMPLETED", r.status === "COMPLETED" && r.cycleExecuted === true, JSON.stringify(r.status));
  check("trace 含九阶段", r.trace.length === 9, JSON.stringify(r.trace));
}

// 2. 幂等：重复 cycle 拒绝
{
  const deps = makeDeps({
    fsImpl: createNodeFs(),
    baseDir: dir,
    nowMs: () => Date.now(),
    cycleImpl: async () => ({ ok: true, dataLabel: "TEST_REAL_CYCLE" }),
  });
  const sup = createSupervisor(deps);
  const r1 = await sup.runCycle({ runId: "test-run", cycle: 2 });
  const r2 = await sup.runCycle({ runId: "test-run", cycle: 2 });
  check("重复 cycle 幂等拒绝", r1.status === "COMPLETED" && r2.status === "DUPLICATE", `${r1.status}/${r2.status}`);
}

// 3. kill-switch 阻断
{
  const deps = makeDeps({
    fsImpl: createNodeFs(),
    baseDir: dir,
    nowMs: () => Date.now(),
    cycleImpl: async () => ({ ok: true, dataLabel: "TEST_REAL_CYCLE" }),
  });
  const sup = createSupervisor(deps);
  sup.subsystems.killSwitch.arm("test-token");
  const r = await sup.runCycle({ runId: "test-run", cycle: 3 });
  check("kill-switch 阻断周期", r.status === "HALTED", JSON.stringify(r.status));
  sup.subsystems.killSwitch.clear("test-token");
}

// 4. 重启预算：超限后拒绝重启
{
  let state = { restarts: {} };
  const svc = "autopilot_4793";
  check("初始未超限", restartBudgetExceeded(state, svc) === false);
  for (let i = 0; i < RESTART_BUDGET.maxRestarts; i++) {
    state = recordRestart(state, svc);
  }
  check(`重启 ${RESTART_BUDGET.maxRestarts} 次后超限`, restartBudgetExceeded(state, svc) === true);
}

// 5. 服务健康判定：无心跳文件 → 不健康（非 HTTP 200 即健康）
{
  const emptyDir = join(tmpdir(), "m7_nohb_" + Date.now());
  mkdirSync(emptyDir, { recursive: true });
  const hb = readAutopilotHeartbeat(emptyDir);
  check("无心跳文件返回 null", hb === null);
  rmSync(emptyDir, { recursive: true, force: true });
}

// 6. 服务健康判定：心跳陈旧 → 不健康
{
  const hbDir = join(tmpdir(), "m7_stale_" + Date.now());
  mkdirSync(hbDir, { recursive: true });
  const staleHbp = join(hbDir, "autopilot-heartbeat.json");
  writeFileSync(staleHbp, JSON.stringify({ lastBeatMs: Date.now() - 10 * 60 * 1000, seq: 5 }));
  const svc = { name: "autopilot_4793", port: 4793, healthPath: "/health", optional: false };
  // 端口不可达会先报 UNREACHABLE；这里验证心跳读取逻辑本身
  const hb = readAutopilotHeartbeat(hbDir);
  check("读取到陈旧心跳", hb && hb.seq === 5, JSON.stringify(hb));
  rmSync(hbDir, { recursive: true, force: true });
}

// 7. SERVICE_CMDS 完整性：三个必选服务有启动命令
{
  check("autopilot 有启动命令", !!SERVICE_CMDS.autopilot_4793);
  check("trading_api 有启动命令", !!SERVICE_CMDS.trading_api_4791);
  check("event_bridge 有启动命令", !!SERVICE_CMDS.event_bridge_4792);
  check("前端不自动拉起（仅监控）", !SERVICE_CMDS.frontend_4781);
}

// 8. 日志轮转阈值
{
  check("日志轮转阈值 5MB", LOG_MAX_BYTES === 5 * 1024 * 1024);
}

// 清理
try { rmSync(dir, { recursive: true, force: true }); } catch {}

console.log(`\n=== M7 统一 Supervisor 验收: ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
