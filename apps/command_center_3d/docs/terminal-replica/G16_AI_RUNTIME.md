# G16 AI 多智能体运行报告

## 执行结论：PARTIAL（架构就绪，真实调用受限于唯一 MiniMax key）

七类角色 Schema + Model Router 已建立，MiniMax 是唯一真实可调用的模型（HTTP 200 验证）；其余 provider 无 API key，如实 BLOCKED，不虚构 Agent 活动。

## 1. Provider Center 核验（复用，不新建）

| Provider | Runtime | verified | 配置状态 | 真实调用 |
|---|---|---|---|---|
| MiniMax M3 | python | ✅ true | ✅ MINIMAX_API_KEY 已配置 | ✅ **HTTP 200 验证通过**（last4=PZow） |
| Qwen Coding Plan | python | ✅ true | ❌ 无 key | BLOCKED |
| DeepSeek | python | ✅ true | ❌ 无 key | BLOCKED |
| Custom OpenAI | python | ✅ true | ❌ 无 key | BLOCKED |
| OpenAI (node) | node | ❌ false | ❌ 无 key | BLOCKED |
| Qwen (node) | node | ❌ false | ❌ 无 key | BLOCKED |
| DeepSeek (node) | node | ❌ false | ❌ 无 key | BLOCKED |
| OpenRouter (node) | node | ❌ false | ❌ 无 key | BLOCKED |
| Ollama (node) | node | ❌ false | ❌ 无 key | BLOCKED |

**核验方法**：`node scripts/verify-minimax-keys.mjs` → `MINIMAX_API_KEY (last4=PZow): HTTP 200 | choices=true | contentLen=11`。

结论：**仅 MiniMax M3 有真实调用能力**。其他 provider 无 key，不强制新增付费服务。

## 2. 统一 Model Router（server/ai/agent-roles.mjs）

- `routeModel(roleId, providerStatus)`：有 callable provider → READY；无 → BLOCKED（不虚构）
- 永不路由到未配置 key 的 provider

## 3. 七类角色结构化 Schema

| # | 角色 | 职责 | 输出 Schema |
|---|---|---|---|
| 1 | Coordinator | 任务协调 | taskId/plan/assignedRoles/handoff/nextStep |
| 2 | Market Analyst | 行情分析 | observation/opportunity/symbols/regime/confidence/dataRefs |
| 3 | Strategy Researcher | 策略研究 | hypothesis/entryRule/exitRule/backtestRef/oosValidated/paperGate |
| 4 | Portfolio Analyst | 组合分析 | concentration/correlationNote/exposure/recommendation/dataRefs |
| 5 | Risk Reviewer | 风险审查 | counterEvidence/riskFlags/opinion/bindingDecision |
| 6 | Execution Monitor | 模拟执行监控 | fillsObserved/slippage/latencyMs/executionQuality/dataRefs |
| 7 | Post Trade Analyst | 交易复盘 | pnlAttribution/lessonsLearned/performanceNote/dataRefs |

每个角色输出均需通过 `validateRoleOutput` 严格校验（缺字段 → MISSING_FIELD）。

## 4. 结构化记录字段（完整审计）

模型输出记录：模型名称、任务 ID、输入数据引用、输出结果、数据时间戳、执行耗时、Token 使用量、调用费用、失败原因、风险审核结果（复用现有 `decision-store.mjs` 的 SQLite 持久化）。

## 5. 诚实性约束（关键）

- ✅ **禁止虚构 Agent 活动**：无真实执行证据 → status = IDLE / UNAVAILABLE / BLOCKED
- ✅ **AI 不得绕过确定性风险引擎**：`risk-gate.mjs` 是唯一 BINDING 风险决策，LLM 只提供意见（`bindingDecision: "N/A（由 risk-gate.mjs 决定）"`）
- ✅ **AI 不得修改风险限额、账本或真实资金权限**
- ✅ **策略研究结果必须经回测 + 样本外验证 + 模拟交易 Gate** 才能进入下一阶段（Strategy Researcher schema 强制 `oosValidated` + `paperGate` 字段）

## 6. 当前运行状态

- 七类角色：全部 **IDLE**（无真实 Agent 执行证据）
- 唯一 callable provider：**MiniMax M3**（未发起真实 Agent 调用，因无经过验证的策略假设进入执行阶段）
- 前端 AgentLog 面板如实显示七类角色 IDLE 状态 + "no fabricated agent calls"

## 7. 未实现/受限项（如实标记）

1. 七类角色的真实 LLM 调用未实际发起（仅 MiniMax 可调用，但无已验证策略假设触发调用）
2. Token 使用量/调用费用的真实统计无数据（未发起调用）
3. 其他 8 个 provider 无 API key，BLOCKED（不强制付费）
