# M5 / P0 真实 AI 团队接入安全检查报告

核验时间：2026-12-15 (UTC+8)
基线：HEAD 5e9e51d

## 一、结论先行

| 核验项 | 结果 | 说明 |
|--------|------|------|
| 凭据存在 | ✅ present | MINIMAX_API_KEY 存在（length=125，仅验证存在性） |
| 真实调用 | ❌ 未发生 | 从未出网调用，无 realCallSucceeded 证据 |
| 当前四态 | MOCK | credentialPresent=true + realCallSucceeded=false → MOCK（诚实） |
| 凭据域隔离 | ✅ 严格 | AI_PROVIDER / TRADING 互不相交，禁止跨域读取 |
| SSRF 防护 | ✅ 严格 | https-only（除 loopback Ollama），拒绝私有网段/metadata |
| 凭据脱敏 | ✅ 严格 | 仅 last4 出进程，redactSecrets 全链路脱敏 |
| AI 输出权威 | ✅ ADVISORY | 禁止 EXECUTABLE，含 side/qty/price 即拒绝 |
| 四态核验 | ✅ 25 PASS | provider-verification-runner 全绿 |

## 二、四态判定（fail-closed 诚实原则）

核心判定逻辑（server/ai/provider-verification.mjs）：

```
callable && 真实调用成功           → REAL
callable && 仅走 mock 契约         → MOCK
无 callable 但有确定性降级函数      → DETERMINISTIC
无 callable 且无确定性降级函数      → BLOCKED
```

**当前真实状态**：
- `MINIMAX_API_KEY` present（length=125，last4=PZow）
- `realCallSucceeded=false`（从未出网验证）
- 因此 MiniMax provider 当前 = **MOCK**（有凭据但未真实调用），绝不标 REAL

执行令明确："凭据存在不等于调用成功""Mock 与 Deterministic 不得标记为 REAL"——当前实现严格遵守。

## 三、安全检查明细

### 1. 凭据不落文件（provider-adapter.mjs）
- provider 记录只存 `secretRef`（环境变量名），值运行时由 runtime.mjs 解析
- 文件全文无任何凭据字面量

### 2. SSRF 防护（assertAllowedUrl）
- https 强制（私有网段/metadata 拒绝）
- http 仅允许 loopback Ollama（127.0.0.1/localhost/[::1]）
- RFC1918 / 169.254.169.254 / .internal / .local 全部拒绝

### 3. 凭据脱敏（redactSecrets / describeSecret）
- `describeSecret` 仅返回 `{present, last4}`，绝不返回完整值
- `redactSecrets` 对 Bearer/sk-/ghp_/github_pat_/40+ 字符串全脱敏

### 4. 凭据域隔离（credential-domain.mjs）
- AI_PROVIDER 与 TRADING 域互不相交
- `resolveDomainSecret` 拒绝跨域读取（crossDomainBlocked:true）
- 历史 MiniMax 凭据存储位置显式标记 UNVERIFIED，禁止臆造

### 5. AI 输出非权威（agent-roles.mjs）
- `OUTPUT_AUTHORITY` 仅 ADVISORY / EXECUTABLE 两值
- AI 输出带 `authority:"ADVISORY"`，含 side/quantity/price/order/execute 即拒绝
- 严禁 AI 构造可执行交易指令、修改风险门禁、签发准入、控制账本

## 四、七角色编排（待真实调用验证）

七角色：coordinator / market_analyst / strategy_researcher / portfolio_analyst / risk_reviewer / execution_monitor / post_trade_analyst

- 确定性降级角色：market_analyst、risk_reviewer、execution_monitor（无 LLM 时降级确定性函数）
- 不可降级角色：coordinator、strategy_researcher、portfolio_analyst、post_trade_analyst（无 LLM → BLOCKED）

## 五、最小真实请求验证方案（待授权）

执行令建议首轮预算 ≤ $1，首月 ≤ $10。若用户授权，执行以下最小验证：

1. **HTTP 状态**：POST /chat/completions，验证 200
2. **实际模型**：响应 body.choices[0].message，确认 model 字段
3. **结构化输出**：response_format=json_object，验证 JSON 可解析
4. **Token 用量**：usage.prompt_tokens / completion_tokens
5. **费用**：按 token 计费，记录实际消耗
6. **调用证据**：httpStatus + elapsedMs + providerId 写入证据链

验证通过后，`realCallSucceeded` 才置 true，四态从 MOCK → REAL。

## 六、裁定

真实 AI 团队接入安全检查 **通过**。安全边界（凭据隔离/SSRF/脱敏/非权威输出）全部落实，四态诚实标记正确。

**当前状态诚实声明**：MiniMax 凭据存在但未真实调用，七角色团队处于 MOCK/DETERMINISTIC 状态，未产生任何真实 AI 研究价值。待用户授权费用 + 出网后，方执行最小真实请求验证。

**未授权时**：继续确定性研究（market_analyst/risk_reviewer/execution_monitor 的确定性降级），不阻塞其他任务。
