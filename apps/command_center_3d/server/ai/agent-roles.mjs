// JEV G16 — 七类 AI 角色结构化 Schema + 统一 Model Router
//
// 设计原则：
//  - 复用现有 Provider Center（provider-interface.mjs 的 PROVIDER_RUNTIMES +
//    runtime.mjs 的 providerRegistryFromEnv），不新建第二套 provider 注册表。
//  - 七类角色（G16 要求）：Coordinator / Market Analyst / Strategy Researcher /
//    Portfolio Analyst / Risk Reviewer / Execution Monitor / Post Trade Analyst。
//  - 每个角色的输入输出均为结构化 Schema，模型输出必须符合 JSON 契约。
//  - 禁止虚构 Agent 活动：无真实执行证据时 status = IDLE / UNAVAILABLE / BLOCKED。
//  - AI 不得绕过确定性风险引擎（risk-gate.mjs 是唯一 BINDING 风险决策）。
//  - 策略研究结果必须经回测 + 样本外验证 + 模拟交易 Gate 才能进入下一阶段。

import { PROVIDER_RUNTIMES } from "./provider-interface.mjs";

/* —— 七类角色定义（G16 结构化 Schema） —— */
export const AGENT_ROLES = Object.freeze([
  {
    id: "coordinator",
    name: "Coordinator",
    responsibility: "任务协调：编排六类分析角色，聚合输出，维护 run 状态机。",
    outputSchema: Object.freeze({
      taskId: "string", plan: "string[]", assignedRoles: "string[]",
      handoff: "string", nextStep: "string",
    }),
    llmRequired: true,
  },
  {
    id: "market_analyst",
    name: "Market Analyst",
    responsibility: "行情分析：解读行情/订单簿/资金费率，产出市场观察与机会发现。",
    outputSchema: Object.freeze({
      observation: "string", opportunity: "string|null", symbols: "string[]",
      regime: "string|null", confidence: "number", dataRefs: "string[]",
    }),
    llmRequired: true,
  },
  {
    id: "strategy_researcher",
    name: "Strategy Researcher",
    responsibility: "策略研究：把观察转为可回测的策略假设（须经回测+OOS+模拟 Gate）。",
    outputSchema: Object.freeze({
      hypothesis: "string", entryRule: "string", exitRule: "string",
      backtestRef: "string|null", oosValidated: "boolean", paperGate: "boolean",
    }),
    llmRequired: true,
  },
  {
    id: "portfolio_analyst",
    name: "Portfolio Analyst",
    responsibility: "组合分析：评估持仓集中度/相关性/敞口，给出组合级建议（非执行）。",
    outputSchema: Object.freeze({
      concentration: "number", correlationNote: "string", exposure: "number",
      recommendation: "string", dataRefs: "string[]",
    }),
    llmRequired: true,
  },
  {
    id: "risk_reviewer",
    name: "Risk Reviewer",
    responsibility: "风险审查：挑战假设、提反证。BINDING 风险决策由确定性 risk-gate.mjs 给出，LLM 只提供意见。",
    outputSchema: Object.freeze({
      counterEvidence: "string[]", riskFlags: "string[]",
      opinion: "string", bindingDecision: "N/A（由 risk-gate.mjs 决定）",
    }),
    llmRequired: true,
  },
  {
    id: "execution_monitor",
    name: "Execution Monitor",
    responsibility: "模拟执行监控：观察 paper 成交/滑点/延迟，产出执行质量报告（只读）。",
    outputSchema: Object.freeze({
      fillsObserved: "number", slippage: "number|null", latencyMs: "number|null",
      executionQuality: "string", dataRefs: "string[]",
    }),
    llmRequired: true,
  },
  {
    id: "post_trade_analyst",
    name: "Post Trade Analyst",
    responsibility: "交易复盘：成交后归因与绩效分析，产出复盘结论。",
    outputSchema: Object.freeze({
      pnlAttribution: "string", lessonsLearned: "string[]",
      performanceNote: "string", dataRefs: "string[]",
    }),
    llmRequired: true,
  },
]);

/* —— Model Router：按角色 + provider 可用性路由 —— */
/**
 * 路由策略：
 *  - 有真实可调用 provider（如 MiniMax，verified + API key 配置）→ 路由到它。
 *  - 无可用 provider → 返回 BLOCKED（不虚构调用）。
 *  - 永不路由到未配置 key 的 provider。
 */
export function routeModel(roleId, providerStatus) {
  const role = AGENT_ROLES.find((r) => r.id === roleId);
  if (!role) return { ok: false, code: "UNKNOWN_ROLE", status: "UNAVAILABLE" };
  if (!providerStatus || !providerStatus.callable) {
    return {
      ok: false,
      code: "NO_CALLABLE_PROVIDER",
      status: "BLOCKED",
      reason: "无真实可调用的模型 provider（无 API key 或未验证），不虚构 Agent 活动",
    };
  }
  return {
    ok: true,
    status: "READY",
    providerId: providerStatus.providerId,
    modelId: providerStatus.modelId,
    role,
  };
}

/* —— 结构化输出契约（模型必须返回合法 JSON，否则视为失败） —— */
export function validateRoleOutput(roleId, output) {
  const role = AGENT_ROLES.find((r) => r.id === roleId);
  if (!role) return { ok: false, code: "UNKNOWN_ROLE" };
  if (!output || typeof output !== "object") return { ok: false, code: "NON_OBJECT_OUTPUT" };
  const schema = role.outputSchema;
  for (const key of Object.keys(schema)) {
    if (!(key in output)) return { ok: false, code: "MISSING_FIELD", field: key };
  }
  return { ok: true, output };
}

/* —— 角色运行状态（诚实性：无真实执行证据 → IDLE/UNAVAILABLE/BLOCKED） —— */
export function roleRuntimeStatus(roleId, hasCallableProvider, hasEvidence) {
  if (!hasCallableProvider) return "BLOCKED";
  if (!hasEvidence) return "IDLE";
  return "READY";
}

/* —— 可用 provider 汇总（供前端显示，非伪造） —— */
export function availableProviders() {
  const result = [];
  for (const runtime of Object.values(PROVIDER_RUNTIMES)) {
    for (const entry of runtime) {
      result.push({
        providerId: entry.id,
        displayName: entry.displayName,
        runtime: entry.runtime,
        verified: entry.verified,
        callable: entry.verified && entry.configEnvVar !== null,
        note: entry.note,
      });
    }
  }
  return result;
}
