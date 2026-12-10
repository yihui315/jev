# G9 完整数据映射报告

## 目标

补齐 PUBLIC_PAPER 下 ticker、scores、agent_log 的映射，每个数据字段标注来源/更新时间/数据域/是否过期/是否 DEMO/是否 PAPER/是否 UNAVAILABLE。禁止前端随机生成收益/胜率/Agent 执行结果。无数据模块明确显示 UNAVAILABLE。

## JEV 后端可用数据源（真实端点）

| 端点 | 数据 | 状态 |
|---|---|---|
| `/api/jev/health` | 服务信息 | LIVE |
| `/api/jev/market/ticker?symbols=...` | Binance 24hr 真实行情 | REST_POLLING |
| `/api/jev/market/klines/depth/trades` | 真实市场数据 | REST_POLLING |
| `/api/jev/paper/account` | 权威账本（equity/positions） | LIVE（server-authoritative） |
| `/api/jev/paper/orders` (GET) | 订单/成交投影 | LIVE |
| `/api/jev/paper/equity` | 权益快照曲线 | NO_DATA（表未建） |
| `/api/jev/agents/status` | Agent 状态 | BLOCKED |
| `/api/jev/strategies/status` | 策略状态 | NO_DATA |

## 8 个面板的数据映射结果

| 面板 | 数据来源 | 更新时间 | 数据域 | 状态 |
|---|---|---|---|---|
| **ticker** | `binance:/ticker/24hr`（REST 轮询） | 每次 fetchSnapshot | PUBLIC（真实行情） | **LIVE** |
| **scores** | `strategies/status` → NO_DATA | — | UNAVAILABLE | **UNAVAILABLE（不伪造）** |
| **agent_log** | `agents/status` → BLOCKED | — | UNAVAILABLE | **UNAVAILABLE（不伪造）** |
| **wallet** | `paper/account` 权威账本 | 每次 fetchSnapshot | PUBLIC_PAPER | **LIVE（$10,000.00 权威）** |
| **trade_tape** | `paper/orders` 服务端投影 | 每次 fetchSnapshot | PUBLIC_PAPER | **LIVE 或 NO FILLS** |
| **risk** | `account.daily_loss_locked/drawdown_locked` | 每次 fetchSnapshot | PUBLIC_PAPER | **LIVE** |
| **quant_metrics** | 权益曲线（DEMO 模式 fixture；PAPER 模式 equity 端点） | 按需 | DEMO/PUBLIC_PAPER | 部分 |
| **match_river** | 成交/信号/风控/市场事件 | 按需 | DEMO/PUBLIC_PAPER | 部分 |

## 关键实现（`src/terminal/adapters/real.ts`）

1. **ticker 真实映射**：`mapTicker()` 解析 Binance 24hr 数据 → `{symbol, price, change_pct, up}`，source 标注 `binance:/ticker/24hr (REST_POLLING)`。
2. **trades 真实映射**：`mapTrades()` 解析 `paper/orders` 服务端投影 → `TradeRow`（按成交 ID 去重），source 标注 `server projection`。
3. **scores/agent_log 诚实标记**：空数组 + 前端组件显式渲染 "UNAVAILABLE" + source 说明（`strategies/status → NO_DATA` / `agents/status → BLOCKED`），绝不伪造 Agent 调用或策略评分。

## 前端 UNAVAILABLE 状态展示（4 个组件）

- **ScoreLadder**：scores 空 → 显示 "STRATEGY SCORES UNAVAILABLE / source: strategies/status → NO_DATA / no synthetic score produced"
- **AgentLog**：agent_log 空 → 显示 "AGENT EXECUTION LOG UNAVAILABLE / source: agents/status → BLOCKED / no fabricated agent calls"
- **TradeTape**：trades 空 → 显示 "NO FILLS / source: paper/orders (server projection)"
- **StatusBar**：连接状态 "REST OK · SSE BLOCKED"（如实标注）

## 实机验证（`#real` 模式 Playwright 实测）

```
ticker:  LIVE FEED BTC/USDT 49027.11 +3.97% ETH/USDT 1483.87 ...（真实 Binance 行情）
wallet:  WALLET PAPER ALL POSITIONS $10,000.00（权威账本）
ladder:  SCORE LADDER UNAVAILABLE source: strategies/status → NO_DATA
tape:    TRADE TAPE NO FILLS source: paper/orders (server projection)
agent:   AGENT LOG UNAVAILABLE source: agents/status → BLOCKED
```

## 诚实性声明

- **绝不伪造**：scores 和 agent_log 无真实数据源，明确标记 UNAVAILABLE/BLOCKED，不随机生成。
- **不建立第二套账本**：wallet 权益唯一权威是服务端 `paper/account`，前端只读。
- **数据域严格**：DEMO（fixture）/ PUBLIC_PAPER（真实 paper 账本）/ UNAVAILABLE（无数据）。

## 结论

G9 **PASS**：ticker 接入真实 Binance 行情、wallet/risk/trades 接入权威账本，scores/agent_log 如实标记 UNAVAILABLE 不伪造，每字段来源/域/状态可追溯。
