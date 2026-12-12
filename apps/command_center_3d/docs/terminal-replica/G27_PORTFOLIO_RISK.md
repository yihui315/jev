# G27 — 组合与风险管理

> 生成时间：2026-12-12（GMT+8）
> 基线：27a7445（G26 PASS）
> 硬约束：fail-closed，任一检查失败整体 HOLD，AI 不得绕过

G27 在「单笔决策级 `risk-gate.mjs`」与「策略级 `strategy-registry.mjs`」之上，新增**组合级 / 账户级风控层** `server/research/portfolio-risk.mjs`，回答「当前组合作为一个整体是否仍允许继续交易」。

---

## 一、三层风控架构

| 层 | 模块 | 职责 |
|---|---|---|
| 决策级 | `ai/risk-gate.mjs` | 单笔决策：symbol 白名单 / notional 上下限 / quantity / context 新鲜度 |
| **组合级（G27 新增）** | **`research/portfolio-risk.mjs`** | **仓位 / 相关性 / 集中度 / 日亏损 / 回撤 / 频率 / 数据过期 / 自动暂停** |
| 策略级 | `engine/_lib/strategy-registry.mjs` | 策略版本释放判定 / Kelly 仓位 / 权益快照回撤 |

组合级是纯函数、确定性、可注入（nowMs / limits / 输入数据），不依赖 D1、不触网；结论是确定性裁决，与 risk-gate 一样不可被 LLM 覆盖。

---

## 二、八项检查

| # | 检查 | 阈值（默认） | 触发 code |
|---|---|---|---|
| 1 | 仓位限制 | 单标的市值 ≤ $10000 且占比 ≤ 50% | `PORTFOLIO_POSITION_LIMIT` |
| 2 | 资产相关性 | \|ρ\| ≥ 0.85 的高相关簇敞口占比 ≤ 70% | `PORTFOLIO_CORRELATION` |
| 3 | 资金集中度 | 单一资产占权益 ≤ 60% | `PORTFOLIO_CONCENTRATION` |
| 4 | 日亏损限制 | 当日已实现净亏损 ≤ 5% | `PORTFOLIO_DAILY_LOSS` |
| 5 | 最大回撤限制 | 组合权益回撤 ≤ 20% | `PORTFOLIO_MAX_DRAWDOWN` |
| 6 | 交易频率限制 | 当日 ≤ 20 笔，24h 窗口 ≤ 100 笔 | `PORTFOLIO_TRADE_FREQUENCY` |
| 7 | 数据过期保护 | 行情 ≤ 60s，权益快照 ≤ 1h | `PORTFOLIO_DATA_STALE` |
| 8 | 策略自动暂停 | 任一硬风控触发 → 暂停相关策略 | （由 1–7 触发） |

---

## 三、fail-closed 语义

- `checkPortfolio(input)` 全跑 8 项（实为 7 项检查 + 自动暂停派生），**任一 fail → `approved=false` + `code=PORTFOLIO_HOLD`**。
- 数据缺失/过期即拒绝，绝不假设「最后已知价格可用」。
- 无有效权益峰值无法判定回撤时，同样 fail-closed（`PORTFOLIO_MAX_DRAWDOWN`）。
- 自动暂停：任何组合级硬风控触发 → 暂停所有活跃策略（保守 fail-closed，组合风险下不放行任何策略）。

---

## 四、验收（真实退出码）

| 测试 | 结果 | 退出码 |
|---|---|---|
| g27_portfolio_risk_tests | 20 PASS / 0 FAIL | 0 |

覆盖：8 项检查各自的正向 + 反向（超限被拒），以及顶层 `checkPortfolio` 的健康通过 / 多触发整体 HOLD + 自动暂停。

---

## 状态分类

| 项 | 状态 |
|---|---|
| 仓位限制 | **PASS** |
| 资产相关性 | **PASS** |
| 资金集中度 | **PASS** |
| 日亏损限制 | **PASS** |
| 最大回撤限制 | **PASS** |
| 交易频率限制 | **PASS** |
| 数据过期保护 | **PASS** |
| 策略自动暂停 | **PASS** |
| fail-closed 整体 HOLD | **PASS** |
| **G27 整体** | **PASS** |
