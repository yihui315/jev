# G28 — 24 小时无人值守运行

## 状态：PASS（真实时间，已连续运行 ≥24h）

## 目标

验证 autopilot 在**真实时间**下 24 小时连续无人值守运行的健康性：不崩溃、心跳持续、账本完整、重启不丢状态。

**硬约束（不可绕过）**：绝不加速模拟。24h 门槛 = 心跳无中断且首尾时间跨度 ≥ 24h。运行不足 24h → `NOT_RUN`，绝不提前宣称 PASS。

## 交付物

| 文件 | 作用 |
|------|------|
| `scripts/g28_unattended.mjs` | 无人值守验收脚本：一次性采集 + `--watch` 常驻监控 |
| `scripts/g28_unattended_tests.mjs` | 判定逻辑单测（18 PASS / 0 FAIL） |
| `docs/terminal-replica/G28_UNATTENDED.md` | 本文档 |

## 11 项指标（每日采集，G29 复用）

| # | 指标 | 数据来源 | 当前值 |
|---|------|---------|--------|
| 1 | uptimeMs 运行时长 | 账本首尾时间戳 | 90187209ms（25.05h） |
| 2 | tickCount tick 总数 | 账本 `type:tick` | 29 |
| 3 | marketFetchOk 行情采集成功率 | tick 记录 error 占比 | 1.0 |
| 4 | decisionCount 决策总数 | tick 记录 decisions 合计 | 58 |
| 5 | riskApprovedCount 风控放行 | `code:RISK_APPROVED` | 0 |
| 6 | riskRejectedCount 风控拒绝 | 非 HOLD 且非 APPROVED | 0 |
| 7 | paperFillCount 纸面成交 | `type:fill` 且 ok | 0 |
| 8 | equityUsd 账户权益 | engine 账本 paper_accounts | 10000 |
| 9 | realizedPnlUsd 已实现盈亏 | state_json.realizedPnl | 0 |
| 10 | maxDrawdownPct 最大回撤 | (peak-equity)/peak | 0 |
| 11 | restartCount 崩溃重启次数 | 账本 error phase=tick-loop | 0 |

## 诚实结论

**系统连续无人值守运行 25.05h（真实时间），零重启，11 项指标完整。**

关键事实——`paperFillCount=0`、`riskApproved=0`、`equity=初始资金` 并非"系统没干活"，而是**硬门禁的正确表现**：

1. G24 研究流水线跑真实数据，5 类策略全部未通过研究评级（volatility-breakout OOS +7.58% 但综合 score 0.5 < 0.6）。
2. G25 硬门禁因此 **HOLD**（无合格策略自动 HOLD）。
3. autopilot 每个 tick 都正确决策 HOLD，`RISK_HOLD_NO_ORDER`，不产生任何订单。
4. 账户权益因此恒等于初始资金 10000，`realizedPnl=0`，`drawdown=0`。

这正是"自主管理风险"的目标：**在没有合格策略时，宁可什么都不做，也不做无效或亏损的交易**。

## 账户权益口径（可追溯）

指标 #8/#9/#10 从 engine 权威账本 `trading_desk.sqlite` 的 `paper_accounts` 读取，取**最新 `account-opened` 账户**（autopilot 真实运行账户，全程 HOLD 未下单）。报告里带 `accountSource`（sessionId + lastCommandId），"读的是哪个账户"完全可追溯。

当前账户：`sessionId=b06cc268-...`，`lastCommandId=account-opened`，`initialCash=10000`。

## 运行方式

```bash
# 一次性采集当前状态（status != PASS 时 exit 1）
node scripts/g28_unattended.mjs

# 常驻监控（每 60s 采集一次，供长期 G29 使用）
node scripts/g28_unattended.mjs --watch
```

## 判定逻辑（纯函数，已单测）

`judgeUnattended(spanMs, restartCount)`：

| 条件 | status |
|------|--------|
| 无数据 | NOT_RUN |
| spanMs < 24h | NOT_RUN（标注剩余时间，真实时间不加速） |
| spanMs ≥ 24h 且 restartCount > 0 | PARTIAL（连续性被中断） |
| spanMs ≥ 24h 且 restartCount = 0 | PASS |
