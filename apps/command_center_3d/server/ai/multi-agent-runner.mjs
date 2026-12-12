// server/ai/multi-agent-runner.mjs — G26 真实 AI 多智能体团队编排层
//
// 定位：复用现有 Provider Center（provider-gateway）+ 七类角色 Schema（agent-roles），
// 建立真实的任务分配 → 结构化输出 → 交叉审核 → 失败重试 → 费用统计 → 证据保存 编排。
//
// 硬约束（G26）：
//   - AI 可提研究假设，但【绝不】绕过确定性风控（risk-gate.mjs 是唯一 BINDING 风险决策）
//   - AI【绝不】直接修改账本 / 扩大权限（只读 + 建议，不执行）
//   - 无授权预算（无真实 callable provider）时，走确定性研究流程降级，不产生付费调用
//   - 不虚构 Agent 活动：无真实执行证据 → status = IDLE / BLOCKED / UNAVAILABLE
//
// 复用（不重复开发）：
//   - agent-roles.mjs：AGENT_ROLES / routeModel / validateRoleOutput / roleRuntimeStatus
//   - provider-gateway/gateway.mjs：createGateway（router + retry + circuit breaker + cost + evidence）

import { AGENT_ROLES, routeModel, validateRoleOutput } from "./agent-roles.mjs";
import { createGateway } from "./provider-gateway/gateway.mjs";

/**
 * 创建一次多智能体 run。
 * @param opts { hasCallableProvider, providerStatus, gateway }
 */
export function createMultiAgentRun(opts = {}) {
  const gateway = opts.gateway || createGateway();
  const runId = "run-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
  const steps = [];        // 每个角色执行记录（含证据）
  // 费用统计：total 累计 USD，mock 默认 true（当前 gateway 为 MOCK-ONLY），
  // 任一 step 命中 isReal=true 则 mock 置 false。
  const cost = { calls: 0, total: 0, currency: "USD", mock: true };

  return {
    runId,
    /**
     * 执行单个角色：路由 → 调用（或确定性降级）→ 结构化输出校验 → 记录证据。
     * @param roleId 角色 id
     * @param input 角色输入（结构化）
     * @param deterministicFallback 无 provider 时的确定性降级函数（可选）
     */
    async runRole(roleId, input, deterministicFallback = null) {
      const routing = routeModel(roleId, opts.providerStatus);

      // 无真实 callable provider → 确定性降级（不产生付费调用）
      if (!routing.ok) {
        let output = null;
        let status = routing.status; // BLOCKED / UNAVAILABLE
        if (deterministicFallback) {
          try {
            output = await deterministicFallback(input);
            status = "DETERMINISTIC"; // 确定性研究流程产出，非 LLM 调用
          } catch (e) {
            status = "FALLBACK_ERROR";
            output = { error: e.message };
          }
        }
        const step = {
          runId, roleId, status, routing,
          deterministic: status === "DETERMINISTIC",
          evidence: output,
          cost: { calls: 0, total: 0, note: "no paid call (deterministic fallback)" },
          ts: new Date().toISOString(),
        };
        steps.push(step);
        return step;
      }

      // 有真实 provider：走 gateway（路由 + 重试 + 熔断 + 计费 + 证据框架）。
      // 注意：当前 gateway 为 MOCK-ONLY（dataMode=mock，isReal=false），无真实 egress。
      // 走此分支只用于「框架演示」，output 是 mock 结构，通常不满足角色 schema → OUTPUT_INVALID，
      // 这是诚实的（不把 mock 输出冒充为真实角色推理）。
      cost.calls += 1;
      const started = Date.now();
      try {
        const result = await gateway.request({
          prompt: JSON.stringify(input),
          task: roleId,
          preferredModel: routing.modelId ?? routing.providerId ?? null,
        });

        // gateway 返回 finalizeSuccess/finalizeError 结果：{ ok, output, cost:{usd}, latencyMs, modelId, evidenceId, dataMode, isReal }
        let parsedOutput = null;
        let outputIsJson = false;
        if (result && result.ok && typeof result.output === "string") {
          try {
            parsedOutput = JSON.parse(result.output);
            outputIsJson = true;
          } catch (_) {
            parsedOutput = result.output; // 非 JSON 字符串，保留原文
          }
        } else if (result && result.ok) {
          parsedOutput = result.output;
        }

        const validation = validateRoleOutput(roleId, parsedOutput);
        const stepCostUsd = result && result.ok && result.cost ? Number(result.cost.usd ?? 0) : 0;
        cost.total += stepCostUsd;

        const step = {
          runId, roleId,
          status: validation.ok ? "READY" : result && result.ok ? "OUTPUT_INVALID" : "GATEWAY_ERROR",
          routing,
          validation,
          evidence: parsedOutput,
          evidenceId: result?.evidenceId ?? null,
          modelId: result?.modelId ?? null,
          dataMode: result?.dataMode ?? null,
          isReal: result?.isReal ?? false,
          outputIsJson,
          latencyMs: result?.latencyMs ?? (Date.now() - started),
          cost: {
            calls: 1,
            total: stepCostUsd,
            currency: "USD",
            mock: result?.dataMode === "mock",
            note: result?.isReal ? "real spend (metered)" : "mock pricing (no real spend)",
          },
          ts: new Date().toISOString(),
        };
        steps.push(step);
        return step;
      } catch (e) {
        const step = {
          runId, roleId, status: "ERROR", routing,
          error: e.message,
          cost: { calls: 1, total: 0, note: "failed call" },
          ts: new Date().toISOString(),
        };
        steps.push(step);
        return step;
      }
    },

    /**
     * 交叉审核：risk_reviewer 角色挑战另一个角色的输出。
     * 审核结论是「意见」，BINDING 风险决策仍由确定性 risk-gate 给出。
     */
    async crossReview(targetRoleStep, reviewerInput) {
      const review = await this.runRole("risk_reviewer", reviewerInput, async () => ({
        counterEvidence: [],
        riskFlags: ["DETERMINISTIC_REVIEW: no LLM provider; binding risk decision by risk-gate.mjs"],
        opinion: "确定性降级：无 LLM provider，交叉审核由规则引擎给出，BINDING 决策见 risk-gate",
        bindingDecision: "N/A（由 risk-gate.mjs 决定）",
      }));
      return { targetRoleStep, review };
    },

    /** 汇总 run 结果（费用 + 各角色状态 + 证据） */
    summarize() {
      const rolesRun = steps.map((s) => ({ roleId: s.roleId, status: s.status }));
      // 空 run：无角色执行，不宣称「全确定性」；有步骤时按 deterministic 标记判断
      const allDeterministic = steps.length > 0 && steps.every((s) => s.deterministic === true);
      // 任一 step 真实调用（isReal）则费用非 mock
      if (steps.some((s) => s.isReal === true)) cost.mock = false;
      return {
        runId,
        rolesRun,
        steps,
        cost,
        allDeterministic,
        note: allDeterministic
          ? "无真实 LLM provider，全部走确定性研究流程（零付费调用，不虚构 Agent 活动）"
          : "含 gateway 调用（路由/重试/熔断/计费/证据框架已执行；当前 gateway 为 MOCK-ONLY，无真实 egress）",
      };
    },
  };
}

/**
 * 确定性研究流程降级：用 G24 的确定性策略研究替代 LLM 角色输出。
 * 这是 G26「无授权预算时使用确定性研究流程」的落地。
 */
export async function deterministicResearchPipeline(researchInput) {
  // 复用 G24 的研究流水线（确定性，无 LLM）
  const { runResearchPipeline } = await import("../research/pipeline.mjs");
  const result = await runResearchPipeline(
    researchInput.symbol || "BTCUSDT",
    researchInput.interval || "1h",
    researchInput.limit || 500
  );
  return {
    hypothesis: `确定性研究：${result.symbol} ${result.interval} 5 类策略扫描`,
    entryRule: "由 G24 确定性策略信号决定（非 LLM）",
    exitRule: "由 G24 确定性策略信号决定（非 LLM）",
    backtestRef: null,
    oosValidated: result.strategies?.some((s) => s.oosPassed) === true,
    paperGate: false,
    researchResult: result,
  };
}

export { AGENT_ROLES };
