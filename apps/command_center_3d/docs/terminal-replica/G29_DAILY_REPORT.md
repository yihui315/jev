# G29 — 30 天长期模拟验证

## 状态：NOT_RUN（真实时间，需 30 天流逝）

## 目标

连续 30 天真实运行 autopilot，每日自动归档 11 项指标，30 天后形成长期验证报告。

**硬约束（不可绕过）**：30 天必须真实流逝，绝不加速、绝不回填、绝不伪造天数。每日归档一条（按日历日去重），缺失天数 = 缺口，计入报告。不足 30 天 → `NOT_RUN`。

## 交付物

| 文件 | 作用 |
|------|------|
| `scripts/g29_daily_report.mjs` | 每日归档 + 30 天汇总判定（复用 G28 的 collect） |
| `scripts/g29_daily_report_tests.mjs` | 判定逻辑单测（12 PASS / 0 FAIL） |
| `docs/terminal-replica/g29-daily-log.jsonl` | 每日指标归档（首日快照已写入） |
| `docs/terminal-replica/G29_DAILY_REPORT.md` | 本文档 |

## 11 项指标（与 G28 同一指标集）

与 G28 完全一致，见 `G28_UNATTENDED.md`。每日从 engine 权威账本 + autopilot 心跳 + JSONL 账本读取真实数据。

## 运行方式

```bash
# 每日采集并归档 + 输出汇总（建议用 cron / 计划任务每日执行一次）
node scripts/g29_daily_report.mjs

# 仅输出汇总（不采集）
node scripts/g29_daily_report.mjs --summary
```

## 判定逻辑（纯函数，已单测）

`judgeG29(logs)`：

| 条件 | status |
|------|--------|
| 0 个日历日 | NOT_RUN |
| < 30 个日历日 | NOT_RUN（标注剩余天数，真实时间不加速） |
| ≥ 30 天但日期有缺口 | PARTIAL（含缺口明细） |
| ≥ 30 天连续无缺口 | PASS |

## 当前进度

- 覆盖日历日：**1 / 30**（首日 2026-12-12 已归档）
- 距 30 天门槛还差 **29 天**（真实时间）

## 首日快照（2026-12-12）

| 指标 | 值 |
|------|-----|
| uptimeMs | 90187209（25.05h） |
| tickCount | 29 |
| marketFetchOk | 1.0 |
| decisionCount | 58 |
| riskApprovedCount | 0 |
| riskRejectedCount | 0 |
| paperFillCount | 0 |
| equityUsd | 10000 |
| realizedPnlUsd | 0 |
| maxDrawdownPct | 0 |
| restartCount | 0 |

## 诚实说明

G29 与 G28 一样是**真实时间任务**。当前系统已连续运行 25 小时，但 30 天验证需要真实等待 30 天。

首日数据显示：autopilot 稳定运行、零重启、零异常，但**全程 HOLD 零成交**——因为 G24/G25 无策略通过硬门禁。这是系统的正确行为：在 30 天验证期内，若持续没有合格策略，则持续 HOLD，不产生任何无效交易。

要真正完成 G29（PASS），需要：
1. 让 autopilot 真实连续运行 30 天（无人值守）
2. 每日执行一次 `node scripts/g29_daily_report.mjs` 归档指标
3. 30 天后 `judgeG29` 自动判定 PASS/PARTIAL
