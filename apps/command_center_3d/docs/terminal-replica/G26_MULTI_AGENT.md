# G26 — 真实 AI 多智能体团队

> 生成时间：2026-12-12（GMT+8）
> 基线：be0250f（G25 PASS）
> 硬约束：AI 不绕过确定性风控、不改账本、不扩权；无真实执行证据不虚构 Agent 活动

G26 复用现有 Provider Center（`provider-gateway/gateway.mjs`）+ 七类角色 Schema（`agent-roles.mjs`），建立「真实任务分配 → 结构化输出 → 交叉审核 → 失败重试 → 费用统计 → 证据保存」编排层。

---

## 一、编排层

`server/ai/multi-agent-runner.mjs`：

| 能力 | 实现 |
|---|---|
| 一次 run | `createMultiAgentRun({ providerStatus, gateway })` → `{ runId, runRole, crossReview, summarize }` |
| 角色执行 | `runRole(roleId, input, deterministicFallback)`：路由 → 调用/降级 → 结构化校验 → 记录证据 |
| 交叉审核 | `crossReview(targetStep, reviewerInput)`：risk_reviewer 挑战目标角色输出 |
| 汇总 | `summarize()`：各角色状态 + 费用 + 证据 + 诚实性标注 |

复用（不重复开发）：
- `agent-roles.mjs`：`AGENT_ROLES`（七类角色）/ `routeModel` / `validateRoleOutput` / `roleRuntimeStatus`
- `provider-gateway/gateway.mjs`：`createGateway`（路由 + 重试 + 熔断 + 计费 + 证据）

---

## 二、硬约束落地

| 约束 | 落地 |
|---|---|
| AI 不绕过确定性风控 | BINDING 风险决策由 `risk-gate.mjs` 唯一给出；LLM 交叉审核只是「意见」 |
| AI 不改账本 / 不扩权 | 编排层只读 + 建议，无任何账本写入或权限提升路径 |
| 无授权预算 → 确定性流程 | 无 callable provider 时走 `deterministicResearchPipeline`（复用 G24），零付费调用 |
| 不虚构 Agent 活动 | 无真实执行证据 → status = BLOCKED / UNAVAILABLE / DETERMINISTIC |

---

## 三、gateway 调用修正

`runRole` 的 gateway 分支从错误的 `gateway.runRequest({ providerId, modelId, input })` 修正为实际暴露的 API：

```js
const result = await gateway.request({
  prompt: JSON.stringify(input),
  task: roleId,
  preferredModel: routing.modelId ?? routing.providerId ?? null,
});
```

返回结构适配：`finalizeSuccess` 结果 `{ ok, output, cost:{usd}, latencyMs, modelId, evidenceId, dataMode, isReal }`。output 为 JSON 字符串时解析为对象再走 `validateRoleOutput`。

**诚实性**：当前 gateway 为 MOCK-ONLY（`dataMode="mock"`, `isReal=false`），无真实 egress。走 gateway 分支仅用于「框架演示」——mock 输出是通用结构，不满足七类角色 schema，如实标注为 `OUTPUT_INVALID`，绝不冒充真实角色推理。

---

## 四、验收（真实退出码）

| 测试 | 结果 | 退出码 |
|---|---|---|
| g26_multi_agent_tests | 13 PASS / 0 FAIL | 0 |

覆盖：
1. 无 provider → 确定性降级（零付费调用）
2. 无 provider 无 fallback → 诚实 BLOCKED
3. 交叉审核 BINDING 决策由 risk-gate 给出
4. 结构化输出校验（缺字段 / 非对象被拒 / 合法通过）
5. 有 provider → gateway.request 正确 API（mock-only，不虚报 egress）
6. 七类角色 Schema 完整
7. summarize 全确定性零付费 / 空 run 不误报
8. 确定性研究流水线结构化输出（复用 G24）

---

## 状态分类

| 项 | 状态 |
|---|---|
| 复用 Provider Center + 七类角色 Schema | **PASS** |
| 真实任务分配 / 结构化输出 / 交叉审核 | **PASS** |
| 失败重试 / 费用统计 / 证据保存（框架） | **PASS** |
| AI 不绕过风控 / 不改账本 / 不扩权 | **PASS** |
| 无授权预算走确定性流程 | **PASS** |
| **G26 整体** | **PASS** |
