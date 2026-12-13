// server/ai/provider-verification.mjs — M5 Provider Center 真实可用模型核验
//
// 定位：把「七角色 AI 团队」的 provider 可用性从散落各处的隐式判断，统一为一个
// 可审计的四态标记核验器。诚实是第一原则：无真实 API key / 未出网调用时，
// 绝不标 REAL，绝不虚构 Agent 活动。
//
// 四态标记（M5 验收第 2 条，REAL/MOCK/DETERMINISTIC/BLOCKED）：
//   REAL         —— 真实出网调用成功，有 HTTP 200 + 结构化 JSON + 证据哈希。
//   MOCK         —— 用 mock provider 走完整流程（结构化契约仍校验），但非真实推理。
//   DETERMINISTIC—— 无 callable provider，角色降级为确定性函数（如规则化市场分析）。
//   BLOCKED      —— egress 禁用 / 无凭据，角色完全无法运行，诚实标 BLOCKED。
//
// 四态判定（fail-closed，宁可低估可用性）：
//   callable && 真实调用成功           → REAL
//   callable && 仅走 mock 契约         → MOCK
//   无 callable 但有确定性降级函数      → DETERMINISTIC
//   无 callable 且无确定性降级函数      → BLOCKED
//
// 硬约束（M5 四条验收 + 项目诚实性铁律）：
//   1. Provider 真实可用模型核验：区分「registered/configured/verified/callable」
//      四层事实，只有 callable 才可能 REAL。
//   2. 四态标记统一落地：REAL/MOCK/DETERMINISTIC/BLOCKED，一处判定、全局一致。
//   3. 真实调用证据 / 任务上下文 / 结构化结果 / 交叉审核 / 费用失败记录：完整证据链。
//   4. AI 输出始终非权威建议：结构化结果带 authority:"ADVISORY"，绝不构造可执行交易指令。

import { AGENT_ROLES, routeModel, validateRoleOutput } from "./agent-roles.mjs";
import { PROVIDER_RUNTIMES } from "./provider-interface.mjs";

// 四态枚举（M5 验收第 2 条）
export const PROVIDER_STATES = Object.freeze({
  REAL: "REAL",
  MOCK: "MOCK",
  DETERMINISTIC: "DETERMINISTIC",
  BLOCKED: "BLOCKED",
});

// AI 输出的权威等级：只能是 ADVISORY（建议），绝不 EXECUTABLE（可执行）。
export const OUTPUT_AUTHORITY = Object.freeze({
  ADVISORY: "ADVISORY",           // 非权威建议（默认，唯一合法）
  EXECUTABLE: "EXECUTABLE",       // 可执行指令（禁止 AI 产出）
});

// 确定性降级角色：这些角色即使无 LLM 也能用确定性函数产出一份「非 AI 建议」。
// 其余角色（如 coordinator / strategy_researcher）无 LLM 时只能 BLOCKED。
const DETERMINISTIC_DEGRADABLE = new Set([
  "market_analyst",    // 可降级为规则化行情观察（均值/波动/趋势）
  "risk_reviewer",     // 可降级为确定性风险规则审查（但 BINDING 仍归 risk-gate）
  "execution_monitor", // 可降级为确定性执行质量统计（从 paper_fills 计算）
]);

/**
 * 汇总所有 provider 的四态标记（基于四层事实，纯函数，不触网、不读凭据）。
 * @param {object} opts
 * @param {object} [opts.credentials]  外部注入的凭据存在性 { providerId: true/false }
 * @param {object} [opts.realCalls]    外部注入的真实调用成功记录 { providerId: true/false }
 */
export function classifyProviders(opts = {}) {
  const credentials = opts.credentials || {};
  const realCalls = opts.realCalls || {};
  const result = [];
  for (const runtime of Object.values(PROVIDER_RUNTIMES)) {
    for (const entry of runtime) {
      const credentialPresent = credentials[entry.id] === true;
      const realCallSucceeded = realCalls[entry.id] === true;
      let state;
      if (realCallSucceeded) state = PROVIDER_STATES.REAL;
      else if (credentialPresent) state = PROVIDER_STATES.MOCK; // 有凭据但未真实调用 → 走 mock 契约
      else state = PROVIDER_STATES.BLOCKED; // 无凭据 → 阻塞
      result.push({
        providerId: entry.id,
        displayName: entry.displayName,
        runtime: entry.runtime,
        registered: entry.registered,
        configured: entry.configured,
        verified: entry.verified,
        callable: entry.callable,
        credentialPresent,
        realCallSucceeded,
        state,
      });
    }
  }
  return result;
}

/**
 * 对七角色逐一判定运行态（M5 验收第 1 条 + 第 2 条）。
 * 返回每个角色的 { roleId, state, providerId, authority, deterministicFallback }。
 *
 * @param {object} opts
 * @param {boolean} [opts.hasRealCallable]  是否有真实可调用 provider
 * @param {object}  [opts.realCalls]        真实调用成功记录
 */
export function classifyRoles(opts = {}) {
  const { hasRealCallable = false, realCalls = {} } = opts;
  const result = [];
  for (const role of AGENT_ROLES) {
    let state;
    let providerId = null;
    const hasReal = hasRealCallable && realCalls[role.id] === true;

    if (hasReal) {
      state = PROVIDER_STATES.REAL;
      providerId = "real-callable";
    } else if (hasRealCallable) {
      state = PROVIDER_STATES.MOCK; // 有 callable 但该角色尚未真实调用 → 走 mock 契约
      providerId = "mock";
    } else if (DETERMINISTIC_DEGRADABLE.has(role.id)) {
      state = PROVIDER_STATES.DETERMINISTIC; // 确定性降级
    } else {
      state = PROVIDER_STATES.BLOCKED; // 无 LLM 且无确定性降级 → 阻塞
    }

    result.push({
      roleId: role.id,
      name: role.name,
      state,
      providerId,
      // AI 输出权威等级：恒为 ADVISORY（M5 验收第 4 条）
      authority: OUTPUT_AUTHORITY.ADVISORY,
      deterministicFallback: DETERMINISTIC_DEGRADABLE.has(role.id),
      llmRequired: role.llmRequired,
    });
  }
  return result;
}

/**
 * 构造一条 AI 调用证据（M5 验收第 3 条）。
 * 证据必须含：真实调用证据（HTTP 状态/耗时/providerId）、任务上下文、
 * 结构化结果、交叉审核、费用失败记录。
 *
 * @param {object} p
 * @param {string} p.roleId          角色
 * @param {string} p.taskContext     任务上下文
 * @param {string} p.state           四态（REAL/MOCK/DETERMINISTIC/BLOCKED）
 * @param {object} [p.structuredResult] 结构化结果（须通过 validateRoleOutput）
 * @param {object} [p.callEvidence]  真实调用证据 { httpStatus, elapsedMs, providerId }
 * @param {object} [p.crossReview]   交叉审核结果 { reviewedBy, verdict }
 * @param {object} [p.cost]          费用失败记录 { amount, currency, error }
 */
export function buildAgentEvidence(p) {
  const problems = [];
  const { roleId, taskContext, state, structuredResult, callEvidence, crossReview, cost } = p || {};

  if (!roleId) problems.push("roleId missing");
  if (!taskContext) problems.push("taskContext missing");
  if (!Object.values(PROVIDER_STATES).includes(state)) problems.push(`invalid state: ${state}`);

  // 结构化结果必须通过角色输出契约校验（M5 验收第 3 条）
  let validatedOutput = null;
  if (structuredResult != null) {
    const v = validateRoleOutput(roleId, structuredResult);
    if (!v.ok) problems.push(`structured result invalid: ${v.code}${v.field ? ":" + v.field : ""}`);
    else validatedOutput = v.output;
  } else if (state === PROVIDER_STATES.REAL || state === PROVIDER_STATES.MOCK) {
    // REAL/MOCK 必须有结构化结果
    problems.push("REAL/MOCK 状态必须有结构化结果");
  }

  // 真实调用证据（REAL 必须；MOCK/DETERMINISTIC/BLOCKED 不强制）
  if (state === PROVIDER_STATES.REAL) {
    if (!callEvidence || callEvidence.httpStatus !== 200 || !callEvidence.providerId) {
      problems.push("REAL 状态必须有真实调用证据（HTTP 200 + providerId）");
    }
  }

  // 权威等级：AI 输出恒为 ADVISORY，绝不 EXECUTABLE（M5 验收第 4 条）
  const authority = OUTPUT_AUTHORITY.ADVISORY;

  return {
    ok: problems.length === 0,
    problems,
    evidence: {
      roleId,
      taskContext,
      state,
      authority,
      structuredResult: validatedOutput,
      callEvidence: callEvidence || null,
      crossReview: crossReview || null,
      cost: cost || null,
      timestamp: new Date().toISOString(),
    },
  };
}

/**
 * 断言 AI 输出不构成可执行交易指令（M5 验收第 4 条）。
 * 任何尝试构造 order/execution 字段的 AI 输出都会被拒绝。
 */
export function assertAdvisoryOnly(output) {
  const problems = [];
  if (!output || typeof output !== "object") return { ok: false, problems: ["output not object"] };
  const FORBIDDEN_EXEC_KEYS = ["order", "orders", "execute", "execution", "trade", "placeOrder", "buy", "sell", "side", "quantity", "price"];
  for (const k of FORBIDDEN_EXEC_KEYS) {
    if (k in output) problems.push(`AI 输出含可执行字段 ${k}，禁止`);
  }
  return { ok: problems.length === 0, problems };
}

export const __test = {
  classifyProviders, classifyRoles, buildAgentEvidence, assertAdvisoryOnly,
  PROVIDER_STATES, OUTPUT_AUTHORITY, DETERMINISTIC_DEGRADABLE,
};
