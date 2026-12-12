# G30 — 最终运营准入报告

## 状态：BLOCKED（真实时间，30 天验证未满）

## 目标

综合 G22–G29 全部证据，判定系统是否具备"真实资金运营准入"资格。

**核心原则**：
- **准入 ≠ 保证盈利**。历史验证不代表未来收益。
- G28（24h 无人值守）+ G29（30 天长期模拟）是运营准入的**硬前提**。
- 30 天证据不完整 → 运营准入 **BLOCKED**（无论其他阶段多绿）。

## 交付物

| 文件 | 作用 |
|------|------|
| `scripts/g30_admission.mjs` | 运营准入判定脚本（证据驱动） |
| `scripts/g30_admission_tests.mjs` | 判定逻辑单测（10 PASS / 0 FAIL） |
| `docs/terminal-replica/G30_ADMISSION.md` | 本文档 |

## 各阶段验收状态（G22–G29）

| 阶段 | 状态 | 证据 |
|------|------|------|
| G22 工程缺陷修正 | **PASS** | g22_gate_tests 13 PASS；restart_recovery_test 8 PASS；冻结文件 byte-identical |
| G23 长期运行基础 | **PASS** | g23_durability_tests 7 PASS；对账捕获篡改/孤儿fill/资金不守恒 |
| G24 自主策略研究中心 | **PASS** | g24_research_tests 8 PASS；真实数据 5 策略流水线；诚实无策略通过 |
| G25 策略验证硬门禁 | **PASS** | g25_gate_tests 5 PASS；Walk-forward/OOS/流动性/回撤/过拟合 |
| G26 真实 AI 多智能体 | **PASS** | g26_multi_agent_tests 13 PASS；确定性降级零付费 |
| G27 组合与风险管理 | **PASS** | g27_portfolio_risk_tests 20 PASS；8 项组合级风控 fail-closed |
| G28 24 小时无人值守 | **PASS** | 真实时间 25.05h 连续运行零重启 |
| G29 30 天长期模拟 | **NOT_RUN** | 覆盖 1/30 天（真实时间未满） |

## 运营准入判定：BLOCKED

**硬性阻断项**：
- ✗ G29 未通过（30 天长期模拟仅覆盖 1 天）

## 判定逻辑（纯函数，已单测）

`judgeAdmission(stages, g29Status, g29DistinctDays)`：

| 硬前提 | 未过时的结果 |
|--------|-------------|
| G28 PASS（24h 无人值守） | BLOCKED |
| G29 PASS（30 天长期模拟） | BLOCKED |
| G25 PASS（策略硬门禁） | BLOCKED |
| G27 PASS（组合风控） | BLOCKED |
| 全部通过 | CONDITIONAL（有条件准入，准入≠保证盈利） |

软前提（不阻断）：G24（研究流水线）、G26（多智能体）未全通过仅记入提示。

## 诚实结论

**系统当前状态：BLOCKED，未获真实资金运营准入。**

原因单一且明确：G29 的 30 天长期模拟验证需要**真实时间流逝 30 天**，当前仅覆盖 1 天。这不是"代码没写完"，而是**时间没到**。

同时必须诚实指出：
1. **准入 ≠ 保证盈利**。即使 30 天验证完成且准入通过，系统也只在"有策略通过 G25 硬门禁"时才真正下单。
2. **当前无任何策略通过 G25 硬门禁**（G24 研究流水线诚实结论：5 类策略全部未过评级）。这意味着系统当前的设计行为是**持续 HOLD，不做任何交易**——这是"自主管理风险"的正确表现，而非"系统没能力"。
3. G26 的 AI 多智能体当前走**确定性降级**（无真实 LLM provider），这是诚实的，不虚构 Agent 活动。

## 后续步骤（30 天后）

1. autopilot 真实连续运行满 30 天（无人值守）
2. 每日执行 `node scripts/g29_daily_report.mjs` 归档 11 项指标
3. 30 天后 `judgeG29` 判定 PASS/PARTIAL
4. 重新运行 `node scripts/g30_admission.mjs` 生成最终准入判定
5. 若准入 CONDITIONAL，仍需策略验证清单非空（G25 通过）才真正下单

## 运行方式

```bash
node scripts/g30_admission.mjs            # 输出准入判定报告
node scripts/g30_admission.mjs --json     # 输出纯 JSON
```
