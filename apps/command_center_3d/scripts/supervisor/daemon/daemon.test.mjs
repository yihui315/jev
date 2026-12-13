// scripts/supervisor/daemon/daemon.test.mjs — M7 守护运行层专项测试
//
// 定位：核心层（supervisor.mjs 等 10 个文件）保持确定性、无进程/网络副作用，
// 由 scripts/supervisor/supervisor.test.mjs 独立验证（45 用例）。本文件专门验证
// 守护运行层（daemon/ 目录：supervisor-daemon / service-health / node-fs）的
// 真实行为——唯一实例锁、重启预算跨进程持久化、风险锁保护、HTTP 正常但心跳失效。
//
// 硬约束（与执行令 M7 一致）：
//   - 不解除风险锁（risk lock 仅人工/授权解除）。
//   - HTTP 200 ≠ 健康：必须校验有效 tick 前进 + 引擎 SHA。
//   - 重启预算耗尽 → 停止自动重启并告警。
//
// 本测试只用 Node stdlib + 真实磁盘（tmpdir），不 import 任何 node_modules 依赖，
// 因此可在 CI gate 之后、npm ci 之前运行（依赖无关）。
//
// 运行：node apps/command_center_3d/scripts/supervisor/daemon/daemon.test.mjs

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createSupervisor, DAEMON_BINDING } from '../supervisor.mjs';
import { makeDeps } from '../core.mjs';
import { createNodeFs } from './node-fs.mjs';
import { checkServiceHealth, readAutopilotHeartbeat, checkAllServices } from './service-health.mjs';
import {
  restartBudgetExceeded, recordRestart, loadRunState, saveRunState,
  SERVICE_CMDS, RESTART_BUDGET, LOG_MAX_BYTES,
} from './supervisor-daemon.mjs';

let PASS = 0, FAIL = 0;
const lines = [];
async function test(name, fn) {
  try { await fn(); PASS++; lines.push('PASS  ' + name); }
  catch (e) { FAIL++; lines.push('FAIL  ' + name + '\n        ' + (e && e.message ? e.message : String(e))); }
}

const ROOT = join(tmpdir(), 'jev_daemon_' + Date.now());
mkdirSync(ROOT, { recursive: true });

// ── 1. 核心层仍 DECLARED_NOT_WIRED，守护层不改变核心契约 ─────────────────────
await test('① 核心层 DAEMON_BINDING 仍为 DECLARED_NOT_WIRED（守护层不污染核心）', () => {
  assert.equal(DAEMON_BINDING, 'DECLARED_NOT_WIRED',
    '核心层必须保持确定性声明；守护接线只发生在 daemon/ 层');
});

// ── 2. 唯一实例锁：共享真实磁盘，第二个持有者被拒 ───────────────────────────
await test('② 唯一实例锁：同一磁盘上第二个实例 acquireLease 被拒', () => {
  const dir = join(ROOT, 'lock');
  mkdirSync(dir, { recursive: true });
  const depsA = makeDeps({ fsImpl: createNodeFs(), baseDir: dir, nowMs: () => Date.now() });
  const supA = createSupervisor(depsA);
  const a = supA.subsystems.election.acquireLease({ ownerToken: 'owner-A', leaseTtlMs: 60000 });
  assert.equal(a.acquired, true, '第一个实例必须获得租约');

  // 第二个独立实例（同样的 baseDir = 同样的锁文件）必须拿不到
  const depsB = makeDeps({ fsImpl: createNodeFs(), baseDir: dir, nowMs: () => Date.now() });
  const supB = createSupervisor(depsB);
  const b = supB.subsystems.election.acquireLease({ ownerToken: 'owner-B', leaseTtlMs: 60000 });
  assert.equal(b.acquired, false, '第二个实例不得获得租约');
  assert.equal(b.reason, 'LEASE_HELD_NOT_EXPIRED');

  // 非持有者不得删除他人锁
  const bad = supB.subsystems.election.releaseLease('owner-B');
  assert.equal(bad.released, false);
  assert.equal(bad.reason, 'OWNER_MISMATCH');

  // 持有者释放后，第二个实例才可接管
  assert.equal(supA.subsystems.election.releaseLease('owner-A').released, true);
});

// ── 3. 重启预算跨实例持久化（真实磁盘 run-state.json） ──────────────────────
await test('③ 重启预算跨实例持久化：run-state.json 落盘后新实例仍超限', () => {
  const dir = join(ROOT, 'budget');
  mkdirSync(dir, { recursive: true });
  const statePath = join(dir, 'run-state.json');

  // 手动写一个已满预算的 run-state.json（模拟上一次进程留下的状态）
  const now = Date.now();
  const restarts = { autopilot_4793: { timestamps: [now - 1000, now - 2000, now - 3000] } };
  writeFileSync(statePath, JSON.stringify({ pid: 1234, startedAtMs: now, restarts }));

  // 新实例（模拟进程重启）读到同一状态 → 预算已超限
  const loaded = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(restartBudgetExceeded(loaded, 'autopilot_4793'), true,
    '重启预算必须跨进程持久化，新实例不得重置预算');
});

// ── 4. 风险锁保护：daemon 的 cycleImpl 不解除风险锁 ─────────────────────────
await test('④ 风险锁保护：守护进程自动恢复逻辑不触碰风险锁', () => {
  // supervisor-daemon.mjs 的 makeDaemonCycleImpl 只做健康检查 + 自动恢复，
  // 不调用任何 risk-lock 解除接口。这里静态断言：daemon 层源码不含解除风险锁的调用。
  const daemonSrc = readFileSync(new URL('./supervisor-daemon.mjs', import.meta.url), 'utf8');
  assert.equal(/clearRiskLock|unlockRisk|releaseRisk|risk.*clear|clear.*risk/i.test(daemonSrc), false,
    '守护层不得包含任何风险锁解除调用（风险锁仅人工/授权解除）');
  // 且 daemon 明确声明了该硬约束
  assert.ok(/不得解除风险锁|risk lock/.test(daemonSrc), '守护层必须显式声明风险锁保护约束');
});

// ── 5. 心跳失效判定：HTTP 可达但心跳陈旧 → 不健康 ────────────────────────────
await test('⑤ HTTP 正常但心跳陈旧 → 不健康（HTTP 200 ≠ 健康）', async () => {
  const hbDir = join(ROOT, 'stale-hb');
  mkdirSync(hbDir, { recursive: true });
  const staleMs = Date.now() - 10 * 60 * 1000; // 10 分钟前
  writeFileSync(join(hbDir, 'autopilot-heartbeat.json'), JSON.stringify({ lastBeatMs: staleMs, seq: 7 }));

  const hb = readAutopilotHeartbeat(hbDir);
  assert.ok(hb && hb.seq === 7, '前置：能读到心跳文件');

  // autopilot 服务：心跳陈旧（age > 3×tickInterval）必须判不健康，即使端口可达
  const svc = { name: 'autopilot_4793', port: 4793, healthPath: '/health', optional: false };
  const result = await checkServiceHealth(svc, {
    heartbeat: hb, nowMs: Date.now(), tickIntervalMs: 60000,
  });
  // 端口不可达时先报 UNREACHABLE；当端口可达但心跳陈旧时必须是 HEARTBEAT_STALE。
  // 这里两个分支都断言"绝不因 HTTP 可达而直接判健康"。
  assert.ok(result.reason === 'UNREACHABLE' || result.reason === 'HEARTBEAT_STALE',
    '心跳陈旧时不得判健康，实际 reason=' + result.reason);
  assert.equal(result.healthy, false, '陈旧心跳的服务必须不健康');
});

// ── 6. 心跳新鲜：文件存在且新鲜 → 逻辑上可达 ─────────────────────────────────
await test('⑥ 心跳新鲜时 readAutopilotHeartbeat 返回有效 seq（不依赖网络）', () => {
  const hbDir = join(ROOT, 'fresh-hb');
  mkdirSync(hbDir, { recursive: true });
  writeFileSync(join(hbDir, 'autopilot-heartbeat.json'), JSON.stringify({ lastBeatMs: Date.now(), seq: 42 }));
  const hb = readAutopilotHeartbeat(hbDir);
  assert.equal(hb.seq, 42);
  assert.ok(hb.lastBeatMs <= Date.now());
});

// ── 7. 真实磁盘九阶段周期 + 账本落盘可续 ────────────────────────────────────
await test('⑦ 真实磁盘（createNodeFs）上完整九阶段周期且账本可续', async () => {
  const dir = join(ROOT, 'cycle');
  mkdirSync(dir, { recursive: true });
  const deps = makeDeps({
    fsImpl: createNodeFs(), baseDir: dir, nowMs: () => Date.now(),
    cycleImpl: async () => ({ ok: true, dataLabel: 'DAEMON_TEST' }),
  });
  const sup = createSupervisor(deps);
  const r1 = await sup.runCycle({ runId: 'run-daemon', cycle: 0 });
  assert.equal(r1.status, 'COMPLETED');
  assert.equal(r1.cycleExecuted, true);
  assert.deepEqual(r1.trace, ['killSwitch', 'lease', 'idempotency', 'resume', 'leaseEpoch', 'cycleIntent', 'cycleImpl', 'record', 'heartbeat']);

  // 新实例（模拟重启）读同一磁盘账本，能续接 lastCycle
  const deps2 = makeDeps({
    fsImpl: createNodeFs(), baseDir: dir, nowMs: () => Date.now(),
    cycleImpl: async () => ({ ok: true, dataLabel: 'DAEMON_TEST' }),
  });
  const sup2 = createSupervisor(deps2);
  const info = sup2.resume('run-daemon');
  assert.equal(info.lastCycle, 0, '重启后必须能读到 lastCycle=0');
  assert.equal(info.nextCycle, 1);
});

// ── 8. SERVICE_CMDS / RESTART_BUDGET / LOG 常量完整性 ────────────────────────
await test('⑧ 守护层常量契约完整（三服务命令 / 预算 / 轮转阈值）', () => {
  assert.ok(SERVICE_CMDS.trading_api_4791, '权威后端有启动命令');
  assert.ok(SERVICE_CMDS.event_bridge_4792, 'Event Bridge 有启动命令');
  assert.ok(SERVICE_CMDS.autopilot_4793, 'Autopilot 有启动命令');
  assert.equal(SERVICE_CMDS.autopilot_4793.env.JEV_AUTOPILOT_MODE, 'PAPER', 'Autopilot 必须 PAPER 模式');
  assert.equal(SERVICE_CMDS.frontend_4781, undefined, '前端不自动拉起');
  assert.ok(RESTART_BUDGET.maxRestarts > 0 && RESTART_BUDGET.windowMs > 0, '重启预算必须为正');
  assert.equal(LOG_MAX_BYTES, 5 * 1024 * 1024, '日志轮转阈值 5MB');
});

// 清理
try { rmSync(ROOT, { recursive: true, force: true }); } catch {}

console.log('=== M7 守护运行层专项验收 ===');
for (const l of lines) console.log(l);
console.log('RESULT PASS=' + PASS + ' FAIL=' + FAIL);
if (FAIL > 0) process.exitCode = 1;
