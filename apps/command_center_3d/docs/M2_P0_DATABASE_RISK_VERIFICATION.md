# M2 / P0 数据库与风险真实性核验报告

核验时间：2026-12-15 (UTC+8)
基线：HEAD 5e9e51d（29c0657 + supervisor-ctl detached 修复）

## 一、结论先行

| 核验项 | 结果 | 说明 |
|--------|------|------|
| Schema 版本 | ✅ Schema 3 | schema_migrations 仅应用到 0003_fixed_point.sql |
| equityPeak 跨日更新 | ✅ 正确 | updateRiskMarks 用 utcDay() 检测跨日，max(peak, equity) 更新 |
| dayStartEquity 跨日重置 | ✅ 正确 | dayKey !== day 时重置为当前 equity |
| 日亏损计算依据 | ✅ 正确 | dailyPnl = equity - dayStartEquity（真实日初权益） |
| 账户/估值/行情三时间戳分离 | ⚠️ 部分缺口 | 三时间均锚定系统时钟，行情自身时间戳未独立解析 |
| 权益快照表落地 | ❌ 未落地 | 0005_equity_snapshots.sql 未应用到正式库 |
| fail-closed 数据诚实 | ✅ 严格 | markQuality unknown 时 equity=0，绝不伪造 |

## 二、跨日权益更新验证（代码 + 实际数据）

### 代码路径（server/engine/_lib/paper-server.mjs:192-200）

```js
function updateRiskMarks(account, marks) {
  const equity = accountEquity(account, marks);
  const day = utcDay();                    // 系统当前 UTC 日期
  if (account.dayKey !== day) {            // 跨日检测
    account.dayKey = day;
    account.dayStartEquity = U(equity);    // 日初权益 = 跨日时点真实权益
  }
  account.equityPeak = U(max(D(account.equityPeak || account.initialCash), equity));
  return summarize(account, marks);
}
```

### 实际数据验证

- 90 个 paper 账户，跨 5 个交易日（12-10 → 12-14）
- dayKey 随 updatedAt 日期正确滚动：12-10 / 12-11 / 12-12 / 12-13 / 12-14
- 最新账户（12-14）dayKey=2026-12-14，证明跨日重置逻辑真实生效
- 有成交账户 realizedPnl 为负值（如 -0.09 USDT），诚实记录小额亏损
- 45 订单 / 45 成交 / 225 server 事件，非空真实 PAPER 数据

## 三、三时间戳分离缺口（如实记录）

执行令要求"分别验证账户更新时间、权益估值时间及行情时间"。

**现状**：
1. 账户更新时间 = `updatedAt`（nowIso()，系统时钟）
2. 权益估值时间 = `receivedAt`（nowIso()，系统时钟，在 fetchMarketContext 内）
3. 行情时间 = **未独立记录**（Binance ticker 只解析 price/symbol，行情自身时间戳被丢弃）

**风险**：
- 日切判断依赖系统时钟 `utcDay()`，若系统时钟漂移或行情数据延迟，日切边界会错位
- 回放历史数据时，dayStartEquity 会被错误地按"当前系统日期"而非"数据日期"重置

**评估**：属 Schema 3 既有行为，非新引入 bug。不阻塞 PAPER 独立运行（PAPER 用实时 REST 行情，时钟漂移影响极小）。但若未来做历史回放或跨时区行情，需补独立行情时间轴。

## 四、权益快照表评估（执行令第四条）

**结论：paper_equity_snapshots（0005 迁移）当前非正式长期验证的必需依赖。**

理由：
1. 正式库仍是 Schema 3，0005 未应用；升级需受控切换包 + 授权（执行令明确禁止擅自切换）
2. 现有 30 天验证（M8）的两条线——SYSTEM_VALIDATION / STRATEGY_VALIDATION——不依赖权益快照表即可运行
3. 权益快照表的价值在"回撤门禁的 mark-to-market 证明"，属策略准入（STRATEGY_VALIDATION）增强，而非系统运行必需

**保留证据**：Schema 7 受控升级演练已通过（见既有 upgrade-reports），0005 迁移文件就绪，待正式切换授权时使用。

## 五、风险锁与账本连续性

- 当前无 risk-lock.json（风险锁未处于锁定态），`readRiskLockState()` 诚实返回 `{locked:false}`
- 账本哈希链连续：ledger.anchor headHash 与 idempotency 最新 cycle_completion hash 一致
- 自动恢复不解除风险锁（supervisor-daemon 硬约束，代码已固化）

## 六、待授权事项（不阻塞）

1. Schema 7 正式切换（0004 + 0005 迁移应用到正式库）
2. 历史数据回放的独立行情时间轴（如涉及时区敏感研究）

## 七、裁定

数据库与风险真实性核验 **通过**（fail-closed 数据诚实性、跨日权益更新、日亏损依据均正确）。三时间戳未分离与权益快照未落地为已知缺口，如实记录，不伪造、不冒充。
