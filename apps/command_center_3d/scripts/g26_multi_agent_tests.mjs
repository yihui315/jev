// scripts/g26_multi_agent_tests.mjs — G26 真实 AI 多智能体团队验收
//
// 覆盖 G26 编排层的可单元验证项（不依赖网络，确定性）：
//   1. 无 callable provider → 确定性降级（零付费调用，不虚构 Agent 活动）
//   2. 交叉审核：risk_reviewer 走确定性降级，BINDING 决策明确指向 risk-gate
//   3. 结构化输出校验：缺字段 / 非对象 输出被拒绝
//   4. 有 callable provider → 走 gateway.request（正确 API），output JSON 字符串被解析
//   5. 费用统计：mock pricing，isReal=false，不虚报真实花费
//
// 诚实性硬约束（G26）：AI 不绕过确定性风控、不改账本、不扩权；
// 无真实执行证据 → status = BLOCKED / UNAVAILABLE / DETERMINISTIC。

import { createMultiAgentRun, deterministicResearchPipeline, AGENT_ROLES } from "../server/ai/multi-agent-runner.mjs";
import { validateRoleOutput, routeModel } from "../server/ai/agent-roles.mjs";

const RESULTS = [];
function record(name, status, detail) {
  RESULTS.push({ name, status, detail });
  console.log(`[${status}] ${name}: ${detail}`);
}

/* ===== 1. 无 callable provider → 确定性降级 ===== */
async function testDeterministicFallback() {
  const run = createMultiAgentRun({ providerStatus: null }); // 无 provider
  const step = await run.runRole("strategy_researcher", { symbol: "BTCUSDT" }, async () => ({
    hypothesis: "确定性策略", entryRule: "x", exitRule: "y",
    backtestRef: null, oosValidated: false, paperGate: false,
  }));
  const noPaidCall = step.cost.calls === 0 && step.cost.total === 0;
  const honestStatus = step.status === "DETERMINISTIC";
  record("G26 无provider-确定性降级(零付费)", noPaidCall && honestStatus ? "PASS" : "FAIL",
    `status=${step.status} calls=${step.cost.calls}（不虚构 Agent 活动）`);
}

/* ===== 2. 无 provider 且无 fallback → 诚实 BLOCKED ===== */
async function testBlockedNoFallback() {
  const run = createMultiAgentRun({ providerStatus: null });
  const step = await run.runRole("coordinator", {});
  record("G26 无provider无fallback-诚实BLOCKED", step.status === "BLOCKED" ? "PASS" : "FAIL",
    `status=${step.status}（routeModel BLOCKED，无证据不虚构）`);
}

/* ===== 3. 交叉审核 BINDING 决策指向 risk-gate ===== */
async function testCrossReview() {
  const run = createMultiAgentRun({ providerStatus: null });
  const target = { roleId: "strategy_researcher", status: "DETERMINISTIC" };
  const { review } = await run.crossReview(target, { hypothesis: "h" });
  const bindingByRiskGate =
    review.evidence &&
    String(review.evidence.bindingDecision).includes("risk-gate");
  const deterministicReview = review.status === "DETERMINISTIC";
  record("G26 交叉审核-BINDING决策由risk-gate给出", bindingByRiskGate && deterministicReview ? "PASS" : "FAIL",
    `status=${review.status} binding=${review.evidence?.bindingDecision}`);
}

/* ===== 4. 结构化输出校验 ===== */
function testSchemaValidation() {
  const missing = validateRoleOutput("market_analyst", { observation: "no other fields" });
  const missingCaught = missing.ok === false && missing.code === "MISSING_FIELD";
  record("G26 结构化输出-缺字段被拒", missingCaught ? "PASS" : "FAIL",
    `code=${missing.code} field=${missing.field}`);

  const nonObject = validateRoleOutput("market_analyst", "not an object");
  const nonObjectCaught = nonObject.ok === false && nonObject.code === "NON_OBJECT_OUTPUT";
  record("G26 结构化输出-非对象被拒", nonObjectCaught ? "PASS" : "FAIL",
    `code=${nonObject.code}`);

  const valid = validateRoleOutput("market_analyst", {
    observation: "o", opportunity: null, symbols: ["BTCUSDT"],
    regime: null, confidence: 0.5, dataRefs: [],
  });
  record("G26 结构化输出-合法对象通过", valid.ok === true ? "PASS" : "FAIL",
    `ok=${valid.ok}`);
}

/* ===== 5. 有 callable provider → gateway.request（正确 API） ===== */
async function testGatewayPath() {
  // 构造一个 mock callable providerStatus（routeModel 成功分支）
  const providerStatus = { callable: true, providerId: "minimax-m3", modelId: "MiniMax-M3" };
  const run = createMultiAgentRun({ providerStatus });
  // 不传 deterministicFallback → 走 gateway 分支
  const step = await run.runRole("market_analyst", { prompt: "analyze BTC" });

  // gateway 是 MOCK-ONLY：返回 output 为 JSON 字符串，应被解析，且 isReal=false
  const gatewayCalled = step.status !== "DETERMINISTIC" && step.status !== "BLOCKED";
  const mockOnly = step.isReal === false && step.dataMode === "mock";
  const costMock = step.cost.mock === true;
  record("G26 有provider-gateway.request正确API", gatewayCalled && mockOnly ? "PASS" : "FAIL",
    `status=${step.status} dataMode=${step.dataMode} isReal=${step.isReal}（mock-only，无真实egress）`);

  // mock 输出是通用结构，不应冒充角色 schema 通过（诚实：OUTPUT_INVALID 或 READY 均可，但不虚构真实推理）
  const honest = ["READY", "OUTPUT_INVALID", "GATEWAY_ERROR"].includes(step.status);
  record("G26 gateway输出-不冒充真实角色推理", honest ? "PASS" : "FAIL",
    `status=${step.status}（mock 输出如实标注，不虚构）`);

  // 费用统计：mock pricing，不虚报真实花费
  const costHonest = step.cost.calls === 1 && step.cost.mock === true;
  record("G26 费用统计-mock计价不虚报", costHonest && costMock ? "PASS" : "FAIL",
    `calls=${step.cost.calls} total=${step.cost.total} mock=${step.cost.mock}`);
}

/* ===== 6. 角色 Schema 完整性（七类） ===== */
function testRolesSchema() {
  const ids = AGENT_ROLES.map((r) => r.id);
  const expected = ["coordinator", "market_analyst", "strategy_researcher",
    "portfolio_analyst", "risk_reviewer", "execution_monitor", "post_trade_analyst"];
  const sevenRoles = expected.every((id) => ids.includes(id)) && ids.length === 7;
  const allHaveSchema = AGENT_ROLES.every((r) => r.outputSchema && typeof r.outputSchema === "object");
  record("G26 七类角色Schema完整", sevenRoles && allHaveSchema ? "PASS" : "FAIL",
    `${ids.length} 角色，均有结构化 outputSchema`);
}

/* ===== 7. summarize 汇总诚实性 ===== */
async function testSummarize() {
  const run = createMultiAgentRun({ providerStatus: null });
  await run.runRole("strategy_researcher", {}, async () => ({
    hypothesis: "h", entryRule: "e", exitRule: "x", backtestRef: null, oosValidated: false, paperGate: false,
  }));
  const summary = run.summarize();
  const allDet = summary.allDeterministic === true && summary.cost.calls === 0;
  record("G26 summarize-全确定性零付费", allDet ? "PASS" : "FAIL",
    `allDeterministic=${summary.allDeterministic} totalCalls=${summary.cost.calls}`);

  // 空 run：不宣称「全确定性」
  const emptyRun = createMultiAgentRun({ providerStatus: null });
  const emptySummary = emptyRun.summarize();
  record("G26 summarize-空run不宣称全确定性", emptySummary.allDeterministic === false ? "PASS" : "FAIL",
    `allDeterministic=${emptySummary.allDeterministic}（空 run 不误报）`);
}

/* ===== 8. 确定性研究流水线降级（复用 G24） ===== */
async function testDeterministicPipeline() {
  // 该函数内部走 G24 真实研究流水线，需要网络（JEV 后端 4791）。
  // 无后端时 runResearchPipeline 可能返回降级结果；这里只验证函数签名与结构，
  // 不强制网络成功 —— 捕获异常视为「未就绪」而非测试失败。
  try {
    const out = await deterministicResearchPipeline({ symbol: "BTCUSDT", interval: "1h", limit: 50 });
    const structured = out && typeof out === "object" && "hypothesis" in out;
    record("G26 确定性研究流水线-结构化输出", structured ? "PASS" : "FAIL",
      `keys=${Object.keys(out || {}).join(",")}`);
  } catch (e) {
    record("G26 确定性研究流水线-结构化输出", "FAIL", `异常: ${e.message}`);
  }
}

/* ===== 主流程 ===== */
await testDeterministicFallback();
await testBlockedNoFallback();
await testCrossReview();
testSchemaValidation();
await testGatewayPath();
testRolesSchema();
await testSummarize();
await testDeterministicPipeline();

const pass = RESULTS.filter((r) => r.status === "PASS").length;
const fail = RESULTS.filter((r) => r.status === "FAIL").length;
console.log(`\n=== G26 真实AI多智能体团队验收: ${pass} PASS / ${fail} FAIL / ${RESULTS.length} 总 ===`);
process.exit(fail > 0 ? 1 : 0);
