// server/ai/provider-verification-runner.mjs — M5 Provider 核验专项验证
//
// 覆盖 M5 四条验收：
//   1. Provider Center 真实可用模型核验（registered/configured/verified/callable）
//   2. REAL/MOCK/DETERMINISTIC/BLOCKED 四态标记统一落地
//   3. 真实调用证据/任务上下文/结构化结果/交叉审核/费用失败记录
//   4. AI 输出始终非权威建议，不直接构造可执行交易指令
//
// 硬约束：零新依赖，纯 node:assert；不触网、不读凭据。

import {
  classifyProviders, classifyRoles, buildAgentEvidence, assertAdvisoryOnly,
  PROVIDER_STATES, OUTPUT_AUTHORITY,
} from "./provider-verification.mjs";
import { AGENT_ROLES } from "./agent-roles.mjs";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail}`); }
}

console.log("\n[1] Provider 真实可用模型核验（四层事实）");
{
  const all = classifyProviders({}); // 无凭据、无真实调用
  check("provider 总数 = 12（python4+node6+frozen2）", all.length === 12, `got ${all.length}`);
  const real = all.filter((p) => p.state === "REAL");
  const mock = all.filter((p) => p.state === "MOCK");
  const blocked = all.filter((p) => p.state === "BLOCKED");
  check("无凭据时全部 BLOCKED（0 REAL / 0 MOCK）", real.length === 0 && mock.length === 0 && blocked.length === 12);

  // 注入凭据：某个 provider 有 key → MOCK（有凭据但未真实调用）
  const withCred = classifyProviders({ credentials: { "python:minimax": true } });
  const minimax = withCred.find((p) => p.providerId === "python:minimax");
  check("有凭据未真实调用 → MOCK", minimax.state === "MOCK", minimax.state);

  // 注入真实调用成功 → REAL
  const withReal = classifyProviders({ credentials: { "python:minimax": true }, realCalls: { "python:minimax": true } });
  const minimaxReal = withReal.find((p) => p.providerId === "python:minimax");
  check("真实调用成功 → REAL", minimaxReal.state === "REAL", minimaxReal.state);
}

console.log("\n[2] 四态标记统一落地（七角色）");
{
  const noProvider = classifyRoles({ hasRealCallable: false });
  check("七角色全部输出", noProvider.length === 7);
  // 可确定性降级的角色 → DETERMINISTIC
  const analyst = noProvider.find((r) => r.roleId === "market_analyst");
  check("market_analyst 无 provider → DETERMINISTIC", analyst.state === "DETERMINISTIC", analyst.state);
  // 不可确定性降级的角色 → BLOCKED
  const coordinator = noProvider.find((r) => r.roleId === "coordinator");
  check("coordinator 无 provider → BLOCKED", coordinator.state === "BLOCKED", coordinator.state);

  // 有 callable 但未真实调用 → MOCK
  const mockRoles = classifyRoles({ hasRealCallable: true, realCalls: {} });
  const mockAnalyst = mockRoles.find((r) => r.roleId === "market_analyst");
  check("有 callable 未真实调用 → MOCK", mockAnalyst.state === "MOCK", mockAnalyst.state);

  // 有 callable 且真实调用 → REAL
  const realRoles = classifyRoles({ hasRealCallable: true, realCalls: { market_analyst: true } });
  const realAnalyst = realRoles.find((r) => r.roleId === "market_analyst");
  check("有 callable 且真实调用 → REAL", realAnalyst.state === "REAL", realAnalyst.state);

  // 所有角色权威等级恒为 ADVISORY
  check("所有角色 authority=ADVISORY", noProvider.every((r) => r.authority === "ADVISORY"));
}

console.log("\n[3] 真实调用证据/任务上下文/结构化结果/交叉审核/费用失败记录");
{
  const validOutput = { observation: "BTC 1h 趋势向上", opportunity: null, symbols: ["BTCUSDT"], regime: "TRENDING_UP", confidence: 0.7, dataRefs: [] };
  const ev = buildAgentEvidence({
    roleId: "market_analyst",
    taskContext: "分析 BTCUSDT 1h 行情",
    state: "REAL",
    structuredResult: validOutput,
    callEvidence: { httpStatus: 200, elapsedMs: 1234, providerId: "python:minimax" },
    crossReview: { reviewedBy: "risk_reviewer", verdict: "NO_OBJECTION" },
    cost: { amount: 0.01, currency: "USD", error: null },
  });
  check("REAL 完整证据通过", ev.ok === true, JSON.stringify(ev.problems));

  // REAL 无调用证据 → fail
  const evNoCall = buildAgentEvidence({ roleId: "market_analyst", taskContext: "x", state: "REAL", structuredResult: validOutput });
  check("REAL 缺调用证据 → fail", evNoCall.ok === false);

  // REAL 无结构化结果 → fail
  const evNoStruct = buildAgentEvidence({ roleId: "market_analyst", taskContext: "x", state: "REAL", callEvidence: { httpStatus: 200, providerId: "x" } });
  check("REAL 缺结构化结果 → fail", evNoStruct.ok === false);

  // 结构化结果违反角色契约（缺字段）→ fail
  const badOutput = { observation: "只有 observation" };
  const evBad = buildAgentEvidence({ roleId: "market_analyst", taskContext: "x", state: "MOCK", structuredResult: badOutput });
  check("结构化结果缺字段 → fail", evBad.ok === false, JSON.stringify(evBad.problems));

  // 无效 state → fail
  const evBadState = buildAgentEvidence({ roleId: "market_analyst", taskContext: "x", state: "NOT_A_STATE" });
  check("无效 state → fail", evBadState.ok === false);

  // BLOCKED 状态不需要结构化结果（诚实：无输出）
  const evBlocked = buildAgentEvidence({ roleId: "coordinator", taskContext: "x", state: "BLOCKED" });
  check("BLOCKED 无需结构化结果 → ok", evBlocked.ok === true, JSON.stringify(evBlocked.problems));
}

console.log("\n[4] AI 输出非权威建议，不构造可执行交易指令");
{
  const advisory = { observation: "观察", recommendation: "建议关注" };
  check("纯建议输出 → 通过", assertAdvisoryOnly(advisory).ok === true);

  const executable = { observation: "观察", side: "BUY", quantity: 1, price: 48000 };
  const r = assertAdvisoryOnly(executable);
  check("含可执行字段（side/quantity/price）→ 拒绝", r.ok === false, JSON.stringify(r.problems));

  const exec2 = { order: { side: "BUY" } };
  check("含 order 字段 → 拒绝", assertAdvisoryOnly(exec2).ok === false);

  const exec3 = { execute: true };
  check("含 execute 字段 → 拒绝", assertAdvisoryOnly(exec3).ok === false);
}

console.log("\n[5] 诚实性：当前环境无 API key 时全 BLOCKED/DETERMINISTIC");
{
  const providers = classifyProviders({});
  const roles = classifyRoles({ hasRealCallable: false });
  check("无 key → 0 REAL provider", providers.filter((p) => p.state === "REAL").length === 0);
  check("无 key → 0 REAL role", roles.filter((r) => r.state === "REAL").length === 0);
  check("AGENT_ROLES 定义七角色", AGENT_ROLES.length === 7);
  check("四态枚举完整", PROVIDER_STATES.REAL === "REAL" && PROVIDER_STATES.MOCK === "MOCK" && PROVIDER_STATES.DETERMINISTIC === "DETERMINISTIC" && PROVIDER_STATES.BLOCKED === "BLOCKED");
  check("OUTPUT_AUTHORITY 只有 ADVISORY/EXECUTABLE 两值", OUTPUT_AUTHORITY.ADVISORY === "ADVISORY" && OUTPUT_AUTHORITY.EXECUTABLE === "EXECUTABLE");
}

console.log(`\n=== M5 Provider 核验: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail > 0 ? 1 : 0);
