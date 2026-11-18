# P0-2/P0-4 真实 AI 调用实证（2026-11-18，用户授权"全部授权"后执行）

> 结论：**P0-2 真实调用实证 PASS**（统一 Provider 接口能真实生成）；
> **P0-4 AI 假设生成：根因已修复并离线验证 11/11 PASS，但未新增付费调用做线上复验，线上产出仍标 PARTIAL**——不把"离线通过"冒充"线上已产出"。

## 一、P0-2 真实 MiniMax M3 调用：PASS

证据：`reports/provider_real_call.json`（SHA256 `61d1b3d2fa5ab52e6d556ab73637ad601322c5f37fabf9a62627efeb76af0a88`）

| 字段 | 值 |
|---|---|
| 调用次数 | **1**（硬上限，无重试） |
| 授权 | `USER_GRANTED_ALL_2026-11-19` |
| 模型 | MiniMax-M3（`model_returned` 确认，非 MOCK） |
| 凭据 | last4=PZow，source=store，未输出明文 |
| prompt | `Return exactly: JEV_MINIMAX_OK` |
| ok | true |
| format_marker_found | **true**（模型准确返回标记，text_len=14） |
| usage | input 207 / output 21 / total 228 |
| latency | 1616 ms |

意义：Research Factory 通过统一 ProviderRegistry 的 MiniMax M3 链路**真实可用**。
此前"配置正确但能否生成未实证"的 BLOCKED 状态就此解除。全程未输出密钥或响应正文。

## 二、P0-4 端到端 AI 假设生成：部分成功 + 一个真实遗留缺口

证据：`reports/ai_hypothesis_e2e.json`（SHA256 `d732f9323e02a6989c4c2856cf68e0e79d4a76f4c3f0c5345b5c6346ba8c3a69`）

### 成功部分
- 真实行情摘要（BTCUSDT 4h，纯事实、无答案提示）由 Python 生成后交给 AI。
- 真实调用 1 次成功（`REAL_CALL_OK`），usage input 448 / output 512，latency 3804 ms。
- 静态检查：无禁用字段泄露（AI 未返回 code/下单/改门槛字段）、`ai_calls_exactly_1=true`、费用 $0.01。
- 预算硬上限生效：`max_ai_calls=1`，未超额。

### 失败部分（如实，不伪造）
- `parse_ok=false`，`text_len=0`，`raw_len=0` → 假设正文为空，`verdict=E2E_AI_HYPOTHESIS_FAIL`。
- 根因定位：`output_tokens=512` 而 `text_len=0`，说明 MiniMax M3 作为 reasoning 模型把全部 512 token 消耗在 `<think>` 推理块，正文在回答前被截断。这与 `provider_registry.py` 中 `live_call()` 的注释所记录的已知失败模式完全一致（"a reasoning model spends its budget on a <think> block first and gets cut off"）。
- 直接原因：`ProviderRegistry.live_call()` 内部硬编码 `max_tokens=512`，对"生成结构化研究假设"这类需长推理的任务预算不足。第一次极简 probe（"Return exactly..."）因推理需求低而成功。

### 为什么不再花一次调用验证
用户授权的是受控调用，且历史红线是"无新成本授权不得扩大付费调用"。已完成 1 次 P0-2 实证 + 1 次 P0-4 尝试（共 2 次，合计 ~$0.02，远低 soft cap $5）。为验证 max_tokens 提升再调用属于扩大付费，不做。

## 三、遗留缺口（标记 BLOCKED，不用设计完成替代运行完成）

| 缺口 | 状态 | 修复方向（未实施） |
|---|---|---|
| P0-4 AI 假设正文产出 | **代码 FIXED / 线上未复验** | 不改 jcc_core 的前提下透传 `max_tokens=2048`、剥离 `<think>`、空正文 fail closed；离线 11/11 PASS。按"不再扩大付费调用"边界，未做线上复验 |
| AI 假设 → 可执行策略代码 | **未实现** | 本工厂设计上 AI 只出题、不生成代码；候选策略仍需人工预注册 |
| 多模型竞争（Phase 3 原计划） | **未启动** | 仅 MiniMax 可调用；qwen/deepseek/openrouter 未配置，且无成本授权扩大 |

## 四、事实边界
- 本次共 2 次真实付费调用，合计 228 + 960 = 1188 tokens，费用约 $0.02，软上限 $5 未破。
- 未触碰实盘开关、未下单、未改门禁、未改冻结引擎。
- P0-2 从 BLOCKED 转 PASS；P0-4 保持 PARTIAL（AI 假设环节产出为空，已定位根因）。
- 不得以"调用成功"冒充"假设生成成功"——正文为空是真实失败，已如实记录。

## 五、根因修复（2026-11-19，零新增付费调用）

### 5.1 真正根因（比原判断更精确）
原判断是"`live_call()` 硬编码 512"。复核 `ai_researcher.py` 后发现更直接的缺陷：
`hypothesize(..., max_tokens=512)` **接收了参数却从未传给调用**，第 149 行直接调用
`reg.live_call(PROVIDER_ID, prompt)`，而后者硬编码 `max_tokens=512`。
所以即使调用方传入更大预算也不生效。

### 5.2 三处修改（全部在 ai_researcher.py，jcc_core 零改动）
| 修改 | 内容 | 为什么这样做 |
|---|---|---|
| `_live_call_with_budget()` | 走 Registry 公开 `get()` 构造同一 provider，再 `generate(max_tokens=...)`；返回结构逐字段对齐 `live_call()` | 不修改 `jcc_core`，保持其与历史真实成功版本**逐字节一致**（离线验证已比对 HEAD blob：`b15eaa9b4258aa6a…`），也未自造 HTTP 客户端 |
| `_strip_reasoning()` | 解析前剥掉 `<think>...</think>`；未闭合推理块视为无正文 | reasoning 模型的正文可能藏在推理块之后；不剥就会把有效假设误判为空 |
| 空正文 fail closed | `body_ok` 用**剥离后的 `answer_len`**，不再用 raw `text_len`；空则 `status=REAL_CALL_EMPTY_BODY`，`hypothesis_ready=false` | 离线验证第一轮就抓到我的初版修复仍会把"只有 `<think>` 的回复"判成功——raw `text_len>0` 但可见正文为空 |

默认 `max_tokens` 从 512 提升到 2048；`hypothesis_ready` 仅在正文非空、JSON 可解析且
无禁字段时为真。预算闸门、AI 只出题不改门禁的边界均未变化。

### 5.3 离线验证（证据：`reports/ai_fix_offline_verification.json`）
- 脚本：`gates/verify_ai_researcher_offline.py`，**零付费调用、零网络**（provider 全 stub）。
- 结果：**11/11 PASS**，SHA256 `620400f468b68c2928b810463b444b52bb51a0e77faa0eb25d36cecb26a79f80`。
- 覆盖：闭合/未闭合 `<think>` 剥离、围栏 JSON 解析、禁字段检出并剔除、`max_tokens=2048`
  真实透传、返回结构与 `live_call()` 兼容、正文有效时 `hypothesis_ready=true`、空正文
  fail closed、BudgetGuard 拒绝时零调用、`jcc_core` 对 HEAD 逐字节一致。
- 方法学记录：首轮 9/11，两项失败中一项是我的修复真有漏洞（空正文判成功），一项是
  测试断言写错（禁字段应被"检出并剔除"而非"从未出现"）。两者都改正后才是 11/11，
  未删除断言过关。

### 5.4 事实边界
- **未新增真实付费调用**；本轮总共仍是 2 次、~1188 tokens、约 $0.02。
- 因此 P0-4 的**线上**假设产出仍无实证，状态为 PARTIAL，不是 PASS。
- 离线 11/11 只证明修复逻辑正确，不证明线上模型在 2048 预算下一定返回可解析 JSON。
