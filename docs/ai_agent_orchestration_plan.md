# JEV/WTIP 智能体编排方案（安智体 · agent-app-engineer）

> 产出对象：既有的 `server/ai/` 编排层（V1.6 Track B + Phase C 统一 Provider Gateway + Phase E/F Supervisor）
> 产出性质：**方案梳理 + 扩展规划**，不修改任何冻结区代码。
> 现状结论（诚实）：**当前无真实 provider，全部走确定性降级 / MOCK 演示**。下文所有"真实调用"路径均为"逻辑就绪、物理 BLOCKED"。

---

## 0. 一句话结论

这套系统已经具备一套**可运行、可测试、诚实降级**的智能体编排骨架：七类角色 Schema、确定性风控硬门禁、统一 Provider Gateway（MOCK-ONLY）、失败关闭的 Supervisor。缺的不是"再写一个编排层"，而是：
1. 真实 provider 凭据 + 出网授权（打通 Provider Center 的真实分支）；
2. 结构化输出校验从"字段存在性"升级到"类型/枚举/范围"全量校验；
3. 证据链从"进程内存"落到"持久化 + WORM 锚"；
4. 把三模式（REAL/MOCK/DETERMINISTIC）的切换边界与诚实性保障显式化成一条硬规则。

---

## 1. 智能化边界（哪些环节真的需要模型）

| 环节 | 用模型 / 用规则 | 理由 | 失败影响 |
|------|---------------|------|---------|
| 市场观察 / 机会发现（Market Analyst） | 模型（可选） | 需要语义解读行情/订单簿/资金费率，规则无法穷举 | 失败→该角色 IDLE，不影响确定性研究 |
| 策略假设生成（Strategy Researcher） | 模型（可选） | 把观察转成可回测假设，属生成类 | 失败→降级到确定性策略扫描（G24） |
| 组合分析（Portfolio Analyst） | 模型（可选） | 集中度/相关性/敞口的语义归纳 | 失败→降级为纯数值指标 |
| 反证/挑战（Risk Reviewer） | 模型（可选，仅意见） | 提反证是启发式 | **不产生 BINDING 决策，失败无安全影响** |
| 执行监控（Execution Monitor） | 规则为主 | 滑点/延迟/成交数是确定量，模型只做归纳 | 失败→只读报告缺失 |
| 复盘归因（Post Trade Analyst） | 模型（可选） | 归因是语义任务 | 失败→无复盘，不影响账本 |
| **风险裁决（risk-gate.mjs）** | **纯规则（确定性）** | confidence 免疫、白名单、context 校验、限额 | 绝不允许被模型接管 |
| **决策 schema 校验（decision-schema.mjs）** | **纯规则** | 严格手写校验器，未知字段拒绝 | 绝不允许被模型绕过 |
| **人工发布闸门（human-publish-gate.mjs）** | **规则 + 人** | HMAC 授权 + 单次 nonce + 追加审计 | 绝不允许模型自证 |
| **撮合/账本/下撤单** | **纯规则（冻结引擎）** | 资金安全，零 AI 参与 | 绝不允许 AI 触碰 |

**原则：能规则化的全部规则化。模型只出现在"生成/理解/多轮推理"环节，且只产出建议，不产出可执行意图。**

---

## 2. 七类角色定义

来源：`server/ai/agent-roles.mjs` 的 `AGENT_ROLES`（冻结数组）。七类角色统一遵循同一契约：输入为结构化 `input`，输出必须符合 `outputSchema`，经 `validateRoleOutput` 校验。

### 2.1 角色总表

| # | 角色 id | 名称 | 职责 | 调用时机 | llmRequired | BINDING? |
|---|---------|------|------|---------|-------------|----------|
| 0 | `coordinator` | 协调者 | 编排六类分析角色，聚合输出，维护 run 状态机 | 每次 run 入口 | true | 否（编排逻辑本身由 runner 状态机保证） |
| 1 | `market_analyst` | 行情分析师 | 解读行情/订单簿/资金费率，产出观察与机会 | 新 run 第一步 | true | 否 |
| 2 | `strategy_researcher` | 策略研究员 | 观察→可回测假设（须经回测+OOS+模拟 Gate） | 观察产出后 | true | 否（假设须过 Gate） |
| 3 | `portfolio_analyst` | 组合分析师 | 评估集中度/相关性/敞口，给组合级建议 | 有组合快照时 | true | 否（非执行） |
| 4 | `risk_reviewer` | 风险审查员 | 挑战假设、提反证 | 交叉审核阶段 | true | **否（BINDING 由 risk-gate 决定）** |
| 5 | `execution_monitor` | 执行监控 | 观察 paper 成交/滑点/延迟，产出执行质量报告（只读） | 有 paper 成交后 | true | 否（只读） |
| 6 | `post_trade_analyst` | 交易复盘 | 成交后归因与绩效分析 | 成交结算后 | true | 否 |

### 2.2 每个角色的输入输出 Schema（代码事实，直接引用）

**coordinator**
```json
{ "taskId": "string", "plan": "string[]", "assignedRoles": "string[]", "handoff": "string", "nextStep": "string" }
```

**market_analyst**
```json
{ "observation": "string", "opportunity": "string|null", "symbols": "string[]", "regime": "string|null", "confidence": "number", "dataRefs": "string[]" }
```

**strategy_researcher**
```json
{ "hypothesis": "string", "entryRule": "string", "exitRule": "string", "backtestRef": "string|null", "oosValidated": "boolean", "paperGate": "boolean" }
```

**portfolio_analyst**
```json
{ "concentration": "number", "correlationNote": "string", "exposure": "number", "recommendation": "string", "dataRefs": "string[]" }
```

**risk_reviewer**
```json
{ "counterEvidence": "string[]", "riskFlags": "string[]", "opinion": "string", "bindingDecision": "N/A（由 risk-gate.mjs 决定）" }
```
> 注意：`bindingDecision` 字段在 schema 里被**硬编码为字符串字面量** `"N/A（由 risk-gate.mjs 决定）"`，这是设计意图的显式表达——风险审查角色在结构上就无法给出绑定决策。

**execution_monitor**
```json
{ "fillsObserved": "number", "slippage": "number|null", "latencyMs": "number|null", "executionQuality": "string", "dataRefs": "string[]" }
```

**post_trade_analyst**
```json
{ "pnlAttribution": "string", "lessonsLearned": "string[]", "performanceNote": "string", "dataRefs": "string[]" }
```

### 2.3 与冻结编排器角色词汇的映射（`roles-mapping.mjs`）

这是**OWNER-DECIDED DRAFT**（`ROLE_MAPPING_STATUS` 明确标注，未重命名任何冻结代码）：

| order | 需求角色 | 代码角色 | 类型 | 语义 |
|---|---|---|---|---|
| 1 | Market Analyst | SPOTTER | llm | 发现机会 |
| 2 | Strategy Researcher | PRIOR | llm | 观察→先验假设 |
| 3 | Risk Officer | EDGE | llm-and-server | 反证在 LLM 层；BINDING 在 risk-gate.mjs |
| 4 | Execution Planner | TAKER | deterministic | 仅提案；KELLY 仓位（确定性，当前 BLOCKED） |
| 5 | Performance Analyst | CLOSER | llm | 复盘/失效模式 |
| 6 | Supervisor | null | server-and-human | 无代码角色；监管 = 服务器风控 + 人工签字 |

> 关键结论：**七类角色（agent-roles.mjs）是"可编排的 LLM 分析角色"，六角色映射（roles-mapping.mjs）是"对冻结编排器的词汇对账表"。两者不冲突：前者是新增编排层，后者是既有引擎的语义标注。** 方案落地时统一以 `agent-roles.mjs` 为编排层真相，`roles-mapping.mjs` 作为对外说明。

---

## 3. 三模式运行（REAL / MOCK / DETERMINISTIC）

### 3.1 判定逻辑（逐级 fail-closed）

```
输入：一次 runRole(roleId, input)
  │
  ├─ routeModel(roleId, providerStatus)
  │     ├─ roleId 未知          → status=UNAVAILABLE, code=UNKNOWN_ROLE
  │     ├─ providerStatus 空或 !callable → status=BLOCKED, code=NO_CALLABLE_PROVIDER
  │     │        └─ 有 deterministicFallback → 执行确定性降级 → status=DETERMINISTIC
  │     │        └─ 无 fallback               → status=BLOCKED（诚实：不虚构活动）
  │     └─ callable=true → status=READY → 走 gateway
  │              └─ gateway.dataMode=mock/isReal=false → 框架演示（output 通常不满足 schema → OUTPUT_INVALID，诚实）
  │              └─ gateway.dataMode=real/isReal=true  → 真实调用（当前物理 BLOCKED）
```

### 3.2 三模式对照表

| 模式 | 触发条件 | 实际发生 | 费用 | 诚实标注 |
|------|---------|---------|------|---------|
| **REAL** | provider `callable=true` + 凭据已解析 + egress 允许 | 真实出网推理调用 | 真实计费（metered） | `isReal=true`，`dataMode=real` |
| **MOCK** | gateway 在 MOCK-ONLY 状态下被调用（框架演示） | 模拟后端产出 mock 结构 | mock 定价，`no real spend` | `dataMode=mock`，`isReal=false`，`mockDisclaimer` |
| **DETERMINISTIC** | 无 callable provider + 提供 `deterministicFallback` | 规则/确定性研究管线（如 G24 策略扫描） | 0 付费调用 | `deterministic=true`，`status=DETERMINISTIC` |

### 3.3 诚实性保障（不冒充）

代码里已经固化的四条硬规则，**不得削弱**：

1. **`registered ≠ configured ≠ verified ≠ callable`**（`provider-interface.mjs` 四字段分离）：
   - `registered`：代码事实（注册表里存在该条目）
   - `configured`：凭据事实（secretRef 能解析到非空值）
   - `verified`：仓库内测试事实（有测试直接实例化了该适配器，**不是连通性**）
   - `callable`：真实、有凭据、允许出网的调用才为 true
   - 当前所有条目 `callable=false`，`configured=false`（0 真实 key）。

2. **`data_mode` 由服务器在持久化时写，模型不可自报**（`decision-schema.mjs` 明确：`data_mode` 不是 decision 字段）。

3. **状态接口永不返回 `CONNECTED` 除非真实 200 + 有内容**（`README.md` 红线 4，`testProvider` 的实现符合此语义：无凭据返回 `BLOCKED` 而非 `CONNECTED`/`FAILED`）。

4. **Mock 不冒充 Real**：`runtime.mjs` 里 `dataMode=real` 无凭据 → `PROVIDER_BLOCKED` 且不落库；`createDecision` 的 mock 分支强制 `providerId === MOCK_PROVIDER_ID`，否则 `DATA_MODE_MISMATCH`。

### 3.4 切换边界（当前与未来）

- **当前**：`routeModel` 恒返回 `BLOCKED`（因为 `providerStatus.callable` 恒 false），所有 `runRole` 走到 DETERMINISTIC 分支（若提供 fallback）。
- **未来接入真实 provider 后**：只需让 `providerStatus.callable` 变为 true（即 `testProvider` 返回 `CONNECTED` + 凭据解析成功），`routeModel` 自动切换 READY → 走 gateway 真实分支。**切换点唯一，且是 fail-closed 的**：凭据消失/验证失败 → 自动回落 BLOCKED/DETERMINISTIC，不产生付费调用。

---

## 4. 编排流水线（任务分配 → 结构化输出 → 交叉审核 → 失败重试 → 费用统计 → 证据保存）

### 4.1 Mermaid 流程图

```mermaid
flowchart TD
    START([新 run 请求]) --> COORD[coordinator 协调者<br/>分配角色 & 维护状态机]
    COORD --> MA[market_analyst<br/>行情观察]
    MA --> SR[strategy_researcher<br/>策略假设]
    SR --> SRG{策略 Gate<br/>回测 + OOS + 模拟}
    SRG -- 未通过 --> SR
    SRG -- 通过 --> PA[portfolio_analyst<br/>组合分析]
    PA --> RR[risk_reviewer<br/>交叉审核 · 反证]
    RR --> REVIEW{审核意见}
    REVIEW -- 存疑 --> SR
    REVIEW -- 通过(意见) --> RG[risk-gate.mjs<br/>确定性硬门禁<br/>BINDING 决策]
    RG -- HOLD --> HOLD[记录 HOLD 结论]
    RG -- APPROVED --> EM[execution_monitor<br/>paper 执行监控]
    EM --> PTA[post_trade_analyst<br/>复盘归因]
    HOLD --> SUM
    PTA --> SUM[summarize<br/>费用统计 + 证据汇总]
    SUM --> EVID[evidence 证据保存]
    EVID --> END([run 结束])

    subgraph 每角色执行
      RT[routeModel 路由判定]
      RT -->|callable| GW[gateway 调用<br/>路由/重试/熔断/计费]
      RT -->|无 provider| DF[确定性降级<br/>deterministicFallback]
      GW --> VAL[validateRoleOutput<br/>结构化校验]
      DF --> VAL
      VAL -->|非法| RETRY[失败重试<br/>bounded retry]
      RETRY -->|重试耗尽| BLOCKED[标记 BLOCKED/ERROR]
      VAL -->|合法| REC[记录 step + evidence]
      BLOCKED --> REC
    end
```

### 4.2 流水线各环节落地（对照 `multi-agent-runner.mjs`）

| 环节 | 实现 | 状态 |
|------|------|------|
| 任务分配 | `coordinator` 角色 + runner 的 `runRole` 顺序调度 | 已实现（骨架） |
| 结构化输出 | `validateRoleOutput(roleId, output)` 校验字段存在性 | **部分实现**（仅字段存在，见 §7 缺口） |
| 交叉审核 | `crossReview(targetRoleStep, reviewerInput)` 复用 `risk_reviewer` | 已实现（降级为确定性意见） |
| 失败重试 | gateway 内 bounded retry（`maxRetries=2`，仅 timeout/transient 可重试）+ 多候选 failover | 已实现（MOCK 层） |
| 费用统计 | `cost = { calls, total, currency, mock }`，任一 step `isReal=true` → `mock=false` | 已实现 |
| 证据保存 | `steps[]` 每角色记录 routing/validation/evidence/evidenceId/cost/ts | 已实现（进程内存，见 §7 缺口） |

### 4.3 终止条件（防无限对话死循环）

- 每个 `runRole` 是**单次有界调用**（timeout 45s 默认 + 最多 2 次重试），不存在"两个 Agent 无限对话"。
- 交叉审核是**单向一次挑战**（`risk_reviewer` 审一次，结论为意见），不形成 agent↔agent 循环。
- 编排拓扑是**有向无环 + 确定性门禁**：协调 → 分析 → 研究 → (Gate) → 组合 → 审核 → (risk-gate) → 执行 → 复盘。策略 Gate 未过可回退 `SR`，但由确定性 Gate 收敛，不依赖模型自收敛。
- Supervisor 的 `runSupervisorLoop` 显式用 `maxTicks` 上界 + `stop()` 句柄 + 健康阈值暂停，**绝不建无限循环**（当前 fail-closed 拒绝启动）。

---

## 5. Provider Center 复用（未来接真实 provider）

### 5.1 现有能力（复用，不重复开发）

| 组件 | 职责 | 复用于 |
|------|------|--------|
| `provider-interface.mjs` | 注册表 + 归因 + 结果规范化 + 错误分类 | 统一 envelope、归因守卫、`callable` 判定 |
| `provider-gateway/gateway.mjs` | 编排器：路由/超时/重试/熔断/计费/证据 | 真实调用的统一入口（当前 MOCK） |
| `provider-gateway/catalog.mjs` | 模型目录（4 mock 描述符） | 真实目录替换点 |
| `provider-gateway/router.mjs` | 策略路由（explicit/cost/latency/risk/round-robin） | 真实 provider 的选路 |
| `runtime.mjs` + `provider-adapter.mjs` | 真实传输（buildRequest/performRequest/classifyResponse） | **真实 egress 的真正落点** |
| `credential-domain.mjs` | 凭据域隔离（AI_PROVIDER vs TRADING） | 凭据解析，防跨域污染 |
| `provider-gateway/pricing.mjs` | mock 计费 | 未来替换为真实 metered cost |

### 5.2 未来接真实 provider 的最小改动路径（非冻结区）

1. 在 `runtime.mjs` 的 `providerRegistryFromEnv` 已有 6 个 node provider 行（openai/minimax/qwen/deepseek/openrouter/ollama），只需注入真实 env key，`resolveSecret` 自动解析。
2. `testProvider` 打通真实连通性（返回 `CONNECTED` + `finish_reason` + `usage`）。
3. 将 `provider-interface.mjs` 中对应条目的 `callable` 从 false 翻转为"凭据已解析 + 已验证"的运行时判定（当前是静态 false，未来需改为动态解析）。
4. `catalog.mjs` 的 mock 描述符替换为真实模型目录 + 真实定价（或接入 provider 的 metered usage）。
5. `gateway.mjs` 的 `attemptOnce` 从调用 `createMockProvider.complete` 切换为调用 `provider-adapter.mjs` 的真实传输。

### 5.3 授权预算约束（HAS_PAID_API_BUDGET）

- `supervisor/config.mjs` 的 `HAS_PAID_API_BUDGET` 是外部授权信号之一，默认 false；`evaluateStartGate` 缺它即 `canStart=false`（`MISSING_AUTH:HAS_PAID_API_BUDGET`）。
- 真实调用须遵守两层预算：
  - **硬上限（未来实现）**：每次 `gateway.request` 支持 `maxCostUsd` 参数（已存在于 `normalizeRequest`，当前未强制），超限拒绝。
  - **日/月预算告警**：`metrics.mjs` + `provider-gateway/logging.mjs` 已有记账框架，未来接预算告警。
- **成本归属**：`cost.mock` 标记 + `computeMockCost` 的 `provenance: "MOCK_PRICING"`，真实计费时须替换为 `provenance: "METERED"`，绝不混用。

---

## 6. 权限边界（AI 与确定性风控的隔离）

这是整套系统的安全核心，代码里已用**结构**而非**约定**固化：

### 6.1 隔离图

```
┌─────────────────────────────────────────────────────────────┐
│  AI 层（只读建议 / 非执行）                                     │
│  agent-roles → multi-agent-runner → gateway（MOCK/未来 REAL）   │
│  产物：观察 / 假设 / 建议 / 意见 / 决策候选（decision 对象）      │
└───────────────────────────┬─────────────────────────────────┘
                            │ 唯一交界：decision 对象（schema 严格校验）
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  确定性硬门禁（不可被 AI 绕过 / 修改 / 扩权）                     │
│  ① decision-schema.mjs  严格校验器（未知字段拒绝，类型不强制转换） │
│  ② risk-gate.mjs        唯一 BINDING 风险裁决（confidence 免疫） │
│  ③ human-publish-gate.mjs 人工发布闸门（HMAC+nonce+审计）        │
│  ④ 冻结引擎             撮合/账本/下撤单（零 AI 参与）            │
└─────────────────────────────────────────────────────────────┘
```

### 6.2 硬约束清单（代码已实现，逐条可追溯）

| # | 约束 | 实现位置 | 反例测试 |
|---|------|---------|---------|
| 1 | AI 只给建议，不执行 | `runRole` 无任何执行路径 | 结构保证 |
| 2 | `confidence` 仅审计，risk-gate 不读它 | `risk-gate.mjs` 注释 + `confidence_ignored` | `t3_risk_gate.mjs` |
| 3 | 决策必须是 `decision` 对象，经 schema 校验 | `validateDecision`（未知字段/类型/HOLD 形状） | `t1_schema.mjs` |
| 4 | `data_mode` 服务器写，模型不可自报 | `toDecisionRow` 持久化时写 | `t5_data_mode.mjs` |
| 5 | 执行只接受已存 `PASS` 裁决，`decision_id` 幂等 | `executeApprovedDecision` | `t4_idempotency.mjs` |
| 6 | AI 不得改账本/扩权 | AI 层无任何账本/权限写接口 | 结构保证 |
| 7 | 策略发布/生产部署/真实交易授权需人工 | `human-publish-gate.mjs` | `human-publish-gate.test.mjs` |
| 8 | 凭据域隔离，AI 凭据读不到交易凭据 | `credential-domain.mjs`（crossDomainBlocked） | `t7_redaction`/F-05 |
| 9 | 真实 egress 判定（synthetic 上下文不得解锁真实成交） | `isRealEgressNetworkContext` | C9/F-16 |
| 10 | Supervisor 连续运行需全部外部授权 | `evaluateStartGate` | `supervisor-gate.test.mjs` |

### 6.3 关键反例（为什么 AI 无法绕过）

- 模型说 confidence=0.99 不能把 reject 变 approve：`riskCheck` 从不读 `d.confidence`（只在 `HOLD` 分支和审计里带出 `confidence_ignored`）。
- 模型自己造一个"已验证"的 mark 价格：`riskCheck` 要求 `mark_quality==="verified"` 且该行由真实出网 `fetchVerified` 写入，模型无法伪造。
- 客户端/模型传 `approved:true`：`findClientSuppliedApproval` 显式 DENY，而不是忽略。
- 复用一个旧的授权：`contentHash` 由服务器从实际内容计算，改了策略内容就 hash 不匹配。

---

## 7. 评测与幻觉治理

### 7.1 结构化输出校验（`validateRoleOutput`）

当前实现（`agent-roles.mjs`）：

```js
// 现状：仅校验"字段存在性"（key in output），不做类型/枚举/范围校验
for (const key of Object.keys(schema)) {
  if (!(key in output)) return { ok: false, code: "MISSING_FIELD", field: key };
}
```

**已覆盖**：字段缺失检测（`MISSING_FIELD`）、非对象检测（`NON_OBJECT_OUTPUT`）、未知角色（`UNKNOWN_ROLE`）。

**缺口（需扩展）**：
1. **类型校验缺失**：schema 里 `confidence: "number"` 只声明了类型名，但 `validateRoleOutput` 不校验实际类型。一个 `confidence: "0.9"`（字符串）能通过。
2. **枚举/范围缺失**：`paperGate`/`oosValidated` 应为 boolean，`concentration` 应为 [0,1] 数值，当前无约束。
3. **字段白名单缺失**：`decision-schema.mjs` 有严格"未知字段拒绝"，但 `validateRoleOutput` 不拒绝多余字段。

**建议扩展**（对齐 `decision-schema.mjs` 的严格风格）：把 `outputSchema` 从 `{field: "typeName"}` 升级为 `{field: {type, enum?, range?, nullable?, required}}`，`validateRoleOutput` 做全量类型/枚举/范围/白名单校验。这是一处纯新增，不碰冻结区。

### 7.2 证据可追溯

| 层 | 证据 | 状态 |
|----|------|------|
| gateway 层 | `evidence-archive.mjs`：inputHash + outputRef + output + latency + cost + policy + switchReason + circuitState | 已实现（**进程内存，append-only**） |
| 决策层 | `decision-store.mjs`：inputSnapshotSha256 + requestPayloadSha256 + responsePayloadSha256 + promptVersion + dataMode | 已实现（落 D1 表） |
| 人工闸门层 | `AppendOnlyAuditLog`：hash-chained append-only，`verifyChain()` | 已实现（进程内存，P1 待持久化） |
| 归因层 | `assertResponseAttribution`：响应 providerId 必须精确等于请求 providerId，绝不静默重归属 | 已实现（硬守卫） |

**缺口（需扩展）**：
1. gateway 证据是内存态，run 结束后丢失 → 需落库（复用 `decision-store` 或独立证据表）。
2. 证据哈希链当前在 `AppendOnlyAuditLog`（内存），`human-publish-gate` 的 nonce/revocation 也是内存态（P0 已知限制）→ P1 落 D1 + 外部 WORM 锚（`real-backends/real-worm.mjs` 已备好适配器，BLOCKED）。

### 7.3 幻觉治理策略（四层）

1. **契约拦截**：模型输出必须 JSON 且通过 schema 校验；`stripFences` 剥除 markdown 围栏；非法输出 → `OUTPUT_INVALID` 不落库。
2. **归因守卫**：`assertResponseAttribution` 杜绝把 A 模型的输出冒充成 B 模型。
3. **确定性兜底**：无 provider → 确定性降级（DETERMINISTIC 状态），绝不编造 LLM 推理。
4. **兜底话术**：`multi-agent-runner.summarize()` 的 `note` 字段明确区分"全确定性"vs"含 gateway 调用（MOCK-ONLY）"，前端据此显示诚实状态。

### 7.4 评测集设计（离线，建议）

| 指标 | 定义 | 目标 | 测量方式 |
|------|------|------|---------|
| 结构化通过率 | 角色输出通过 validateRoleOutput 的比例 | ≥95% | 固定评测集回放 |
| 决策 schema 通过率 | decision 通过 validateDecision 的比例 | 100%（硬门禁） | 契约测试 t1 |
| 幻觉率 | 引用不存在 dataRef / 编造 backtestRef 的比例 | 0（确定性降级下天然为 0） | 证据反查 |
| 归因正确率 | 成功响应 providerId 与请求一致 | 100% | assertResponseAttribution |
| 降级正确性 | 无 provider 时 status 恒为 BLOCKED/DETERMINISTIC，不出现 READY | 100% | routeModel 单测 |
| 幂等性 | 同 decision_id 不触发二次引擎调用 | 100% | t4_idempotency |
| 费用诚实性 | mock 调用 cost.mock=true 且 total 不入真实账 | 100% | cost 审计 |

---

## 8. 上下文预算（单次 run 的 token 预算表）

| 区块 | Token 预算 | 压缩/治理策略 |
|------|-----------|--------------|
| 系统提示词（角色 + 契约） | ~400–600 | 固定模板，版本化（`PROMPT_VERSION`） |
| 七类角色 schema 注入 | ~200–400 | 按需只注入当前角色 schema，非全量 |
| 市场上下文（mark price/ts/source） | ~50–100 | 结构化注入，非原文 |
| 检索/历史证据（如需 RAG） | 0（当前无 RAG） | 未来若加知识库，预算 ≤2000 |
| 历史对话/记忆 | 0（当前无长期记忆） | 短期会话内存，跨 run 不保留 |
| 工具结果 | ~100–200 | 结构化，脱敏（`describeSecret` 只出 last4） |
| 输出 | 受限 | 角色 schema 约束 + 严格校验 |

**当前结论**：无真实 LLM 调用，上下文预算为"零实际占用"；上表是未来接真实 provider 后的预算框架。【待确认：各角色实际 prompt 模板尚未细化到 token 级。】

---

## 9. 成本估算

> 诚实声明：**当前 0 真实付费调用**（0 key、egress 禁用、gateway MOCK-ONLY），所有"成本"均为 mock 定价演示。以下为未来接真实 provider 后的量级估算，**【以实测为准】**，不引用任何真实报价。

**单次调用估算**（假设每角色 prompt ~800 token、completion ~300 token，按 catalog mock 单价上限 ~0.0018 USD/1K completion）：

- 单角色：~（800/1000 × 0.0012）+（300/1000 × 0.0018）≈ 0.00096 + 0.00054 ≈ **0.0015 USD**
- 单次 run（7 角色 + 1 交叉审核 = 8 次调用）：≈ **0.012 USD**

**月度成本**（假设日活 X 次 run）：

| 日活 run 数 | 月度调用数 | 月度成本（估） | 备注 |
|------------|-----------|---------------|------|
| 100 | 24,000 | ~36 USD | 量级估算 |
| 1,000 | 240,000 | ~360 USD | 需预算告警 |
| 10,000 | 2,400,000 | ~3,600 USD | 需严格 maxCostUsd 硬上限 |

**约束**：真实接入后必须叠加 `maxCostUsd` 单次硬上限 + `HAS_PAID_API_BUDGET` 日/月预算告警，超限熔断。【待确认：真实 provider 单价、每日 run 频次上限由运营侧定义。】

---

## 10. 风险与待确认

### 10.1 已识别的缺口（按优先级）

| 优先级 | 缺口 | 影响 | 建议 |
|--------|------|------|------|
| P0 | `validateRoleOutput` 只做字段存在性校验 | 类型/枚举错误可能漏网 | 升级为全量校验（§7.1） |
| P1 | gateway 证据为进程内存 | run 结束证据丢失 | 落库 + WORM 锚（real-worm 已备好） |
| P1 | 人工闸门 nonce/revocation 内存态 | 跨实例重放 | 落 D1（real-d1 已备好） |
| P1 | `maxCostUsd` 参数已定义但未强制 | 真实接入后可能超预算 | 在 gateway 强制拦截 |
| P2 | provider-interface 的 `callable` 是静态 false | 真实接入需动态化 | 运行时判定（凭据解析 + testProvider） |
| P2 | catalog 为 4 mock 描述符 | 真实模型目录缺失 | 替换为真实目录 + metered 定价 |

### 10.2 待确认事项

1. **七类角色 vs 六角色映射**：`roles-mapping.mjs` 标注 OWNER-DECIDED DRAFT，需 Owner 拍板词汇对账表（`renamePerformed=false`）。【待确认】
2. **真实 provider 选型**：接 MiniMax / Qwen(百炼) / DeepSeek / OpenAI / OpenRouter / Ollama 中的哪一个，预算额度多少。【待确认】
3. **RAG/知识库**：当前无 RAG，若未来要喂入研报/文档，需数据工程师给出切分与向量方案。【待确认——可协作 data-engineer】
4. **角色 prompt 模板**：七类角色的具体系统提示词（除 decision 的 `buildDecisionPrompt` 外）尚未细化。【待确认】
5. **评测集规模**：离线评测集需多少样本、覆盖哪些角色。【待确认】

### 10.3 红线重申（方案不得触碰）

- 不碰冻结区 `server/engine/**`（零改动、零新增）。
- AI 不产生可执行意图，只产出受 schema 约束的 `decision` 候选，最终由 `risk-gate.mjs` 裁决。
- AI 不改账本、不扩权、不发布准入证据、不绕过人工闸门。
- 无真实授权时，诚实走确定性研究，**不冒充真实 LLM 执行**。
- 幻觉不可消除，只可治理：契约拦截 + 归因守卫 + 确定性兜底 + 诚实话术。

---

*生成：安智体（agent-app-engineer） · 依据 `server/ai/` 代码事实梳理 · 未修改任何文件*
