# T5 — MiniMax 真实调用适配器准备与最小验证方案

> 生成时间：2026-12-15（北京）
> 状态：**适配器已就绪，真实调用待授权**。当前保持 DETERMINISTIC 降级。

## 一、当前状态（诚实核验）

| 项 | 状态 | 证据 |
|----|------|------|
| MiniMax 凭据 | present（length=125, last4=PZow） | `process.env.MINIMAX_API_KEY` 动态检测 |
| 凭据域解析 | `resolveDomainSecret(AI_PROVIDER, "MINIMAX_API_KEY")` → `present:true` | credential-domain.mjs |
| 真实调用 | **NOT_RUN**（从未出网） | 无 realCallSucceeded 证据 |
| 四态判定 | **MOCK**（credentialPresent=true + realCallSucceeded=false） | provider-verification 25 PASS |
| 适配器 | 完整 OpenAI-compatible 通用适配器 | provider-adapter.mjs |

### 状态不一致（如实记录）

`provider-interface.mjs` 的 `PROVIDER_GATEWAY_TARGETS.minimax` 是**编译期静态快照**，记录
`connected:false, "0 real keys"`；而 `credential-domain.mjs` 的 `resolveDomainSecret` 是
**运行时动态检测**，返回 `present:true`。两者口径不同：

- registry 快照未在运行时刷新，仍反映「历史无 key」状态。
- 动态检测确认当前环境确实存在 `MINIMAX_API_KEY`（length 125）。

**结论**：凭据「存在」已确认，但「有效性」未验证（凭据存在 ≠ 调用成功）。四态判定仍为
MOCK，这是诚实的。

## 二、适配器安全边界（已核验，25 PASS）

| 边界 | 实现 | 状态 |
|------|------|------|
| 凭据不落文件 | `secretRef` 只存 env 名，值运行时解析 | PASS |
| SSRF 防护 | `assertAllowedUrl` https-only + 拒私有网段/metadata | PASS |
| 凭据脱敏 | `describeSecret` 只返回 last4 | PASS |
| 七类错误 | NOT_CONNECTED/AUTH_FAILED/MODEL_UNAVAILABLE/TIMEOUT/RATE_LIMITED/INVALID_RESPONSE/SERVER_ERROR | PASS |
| 重试 | RETRYABLE 白名单（AUTH_FAILED 不重试） | PASS |
| 超时 | 默认 45s，上限 120s | PASS |
| maxTokens | 默认 512，上限 8192 | PASS |
| 模型输出权威 | OUTPUT_AUTHORITY 只有 ADVISORY/EXECUTABLE（默认 ADVISORY） | PASS |

## 三、最小真实请求方案（待授权）

**授权前提**：需用户明确授权「真实出网调用 MiniMax」+「费用预算」。

### 首轮验证（建议预算 ≤ $1）

1. **最小请求**：单条 message，maxTokens=16，测 HTTP 状态 + 实际模型 + 结构化输出 + token + 费用。
2. **验证点**：
   - HTTP 状态（200/401/429 等）
   - 实际返回的 model 字段（确认不是幻觉）
   - 结构化输出（JSON schema 约束是否被遵守）
   - usage 字段（prompt_tokens / completion_tokens / total_tokens）
   - 费用估算（按 MiniMax 官方定价）
   - 调用证据（真实 response body 摘要 + last4 凭据）

### 首月预算（建议 ≤ $10）

- 仅用于七角色任务编排的验证性调用。
- 每次调用前检查 `research_budget` 表（spent_usd < limit_usd 才允许）。
- 超预算 fail-closed，自动回退 DETERMINISTIC。

### 七角色真实协作验证

coordinator / market_analyst / strategy_researcher / portfolio_analyst / risk_reviewer /
execution_monitor / post_trade_analyst 各做一次最小结构化调用，验证：
- 角色 prompt 是否被正确路由
- 结构化输出 schema 是否被遵守
- 模型输出只作为研究建议（ADVISORY），不触碰交易账本

## 四、安全红线（不可越过）

1. 模型输出只能是**研究建议**（ADVISORY），绝不直接控制交易账本。
2. 模型无权修改风险门禁、签发正式准入、扩大自身权限。
3. 未获费用或出网授权时，继续 DETERMINISTIC 降级，不阻塞其他研究。
4. 真实调用失败不视为「必须人工解决的异常」，记录后继续。

## 五、当前裁定

- 真实 AI 调用：**NOT_RUN**（未授权，未出网）
- 四态：**MOCK**
- 预算：未动用（$0 / $10 上限）
- 下一步：等待用户授权后执行「三、最小真实请求方案」
