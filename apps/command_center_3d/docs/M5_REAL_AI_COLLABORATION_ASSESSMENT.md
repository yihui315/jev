# M5 真实 AI 协作 — Provider 核验与七角色运行态评估

> 核验日期：2026-12-14 · 核验方式：静态代码核验 + 环境变量检测 + 纯函数四态判定
> 结论：**当前无真实出网调用权限，七角色真实推理全部 BLOCKED/DETERMINISTIC，0 REAL。**
> 本报告不伪造任何 AI 活动，如实标记证据不足项。

---

## 1. Provider 真实调用权限核验（M5 验收第 1 条）

### 1.1 四层事实核验

| 维度 | 结论 | 证据 |
|---|---|---|
| registered（注册） | ✅ 全部注册 | `provider-interface.mjs` 登记 14 个 provider 条目（python 4 + node 6 + frozen_engine 2 + 其他） |
| configured（凭据） | ⚠️ **部分** | 环境检测到 `MINIMAX_API_KEY`（长度 125，非占位符）；但 provider-interface 的 `makeEntry` 硬编码 `configured:false`，注释明确「env-var NAMES recorded but never resolved to a value」 |
| verified（测试验证） | ⚠️ 部分 | python 4 个（MiniMax/Qwen/DeepSeek/Custom）`verified=true`（被 `test_model_runtime.py` 实测）；node 6 个 `verified=false`（fail-closed，无 in-repo 测试 import） |
| callable（真实可调用） | ❌ **全部 false** | 仓库 0 真实 key 硬编码，egress 禁用；`MINIMAX_API_KEY` 未实测验证有效性 |

### 1.2 关键发现：MINIMAX_API_KEY 环境变量

- 检测到环境变量 `MINIMAX_API_KEY`，长度 125，非 `changeme`/`xxx`/`placeholder` 等占位符。
- **未实测验证**：真实出网调用需授权（产生真实 token 费用 + 对外调用），本轮不擅自调用。
- 诚实判定：MINIMAX 的 `credentialPresent=true`（有凭据），但 `realCallSucceeded=false`（未真实调用）→ 四态为 **MOCK**（有凭据但未实测，走 mock 契约），非 REAL。

### 1.3 四态判定（纯函数，fail-closed）

`classifyProviders({ credentials: { "python:minimax": true }, realCalls: {} })` 结果：
- 其余 13 个 provider：`credentialPresent=false` → **BLOCKED**
- `python:minimax`：`credentialPresent=true` → **MOCK**（未真实调用）

---

## 2. 七角色运行态判定（M5 验收第 2/3 条）

### 2.1 七角色 + 四态标记

| 角色 | llmRequired | 当前四态 | 说明 |
|---|---|---|---|
| coordinator | true | **BLOCKED** | 需 LLM 编排，无确定性降级 |
| market_analyst | true | **DETERMINISTIC** | 可降级为规则化行情观察（均值/波动/趋势） |
| strategy_researcher | true | **BLOCKED** | 策略假设需 LLM，无降级 |
| portfolio_analyst | true | **BLOCKED** | 组合分析需 LLM，无降级 |
| risk_reviewer | true | **DETERMINISTIC** | 可降级为确定性风险规则审查；BINDING 仍归 risk-gate |
| execution_monitor | true | **DETERMINISTIC** | 可降级为确定性执行质量统计（从 paper_fills 计算） |
| post_trade_analyst | true | **BLOCKED** | 复盘需 LLM，无降级 |

### 2.2 结论：0 REAL，3 DETERMINISTIC，4 BLOCKED

**真实推理能力 = 0**。这是诚实的现状：无 callable provider，七角色全部无法做真实 LLM 推理。3 个角色可确定性降级（产出非 AI 建议的规则化分析），4 个角色只能 BLOCKED。

---

## 3. AI 输出权威等级（M5 验收第 4 条）

- 所有角色输出权威等级恒为 **ADVISORY**（建议，非权威）。
- `assertAdvisoryOnly` 拒绝任何含 `order/side/quantity/price/execute` 等可执行字段的输出。
- `risk_reviewer` 的 `bindingDecision` 字段硬编码 `"N/A（由 risk-gate.mjs 决定）"` —— AI 不得绕过确定性风险引擎。
- 策略准入由 `champion-challenger.mjs` 的确定性门禁签发，AI/研究角色**不得自签**。

---

## 4. 待授权事项（不阻塞其他工作）

| 事项 | 需授权原因 | 当前处理 |
|---|---|---|
| 实测 MINIMAX_API_KEY 有效性 | 真实出网调用（费用 + 对外） | 未实测，保持 MOCK |
| 为 MINIMAX 配置真实调用权限 | 涉及凭据/权限扩大 | 未配置，保持 callable=false |
| 完成七角色真实任务运行 | 需真实 LLM 调用 | 未运行，0 REAL |

---

## 5. 结论

M5 的四态核验器（`provider-verification.mjs`，25 PASS）与七角色 Schema（`agent-roles.mjs`）已正确落地四条验收。当前系统**诚实处于 0 REAL 状态**：无真实出网调用权限，七角色真实推理全部 BLOCKED/DETERMINISTIC。

这符合执行令要求：「没有真实调用权限时使用 DETERMINISTIC，并保持 REAL 能力为 BLOCKED 或 PARTIAL」。系统**绝不伪造 AI 活动**，AI 只能提研究建议，不得自行放行策略、扩权或绕过确定性风控。
