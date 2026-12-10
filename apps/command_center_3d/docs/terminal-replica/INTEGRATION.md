# 前后端联调证据（G4）

## 联调拓扑

```
终端前端 (terminal.html #real)
  └─ vite proxy /api/jev → 127.0.0.1:4791
       └─ server/trading_api.mjs（本地交易 API 适配器）
            └─ import 冻结引擎 paper-server.mjs（engine_modified=false）
                 └─ D1 兼容 SQLite（server/runtime/trading_desk.sqlite）
                      └─ 真实公开行情 data-api.binance.vision（REST 轮询）
```

## 后端启动命令

```bash
cd apps/command_center_3d
JCC_ENGINE_DIR=".../server/engine/_lib" node server/trading_api.mjs
# 监听 127.0.0.1:4791
```

## 真实端点验证

| 端点 | 结果 |
|---|---|
| `GET /api/jev/health` | 200，`ok:true`，`engine_modified:false`，`real_money:false` |
| `POST /api/jev/paper/session` | 200，`session:created` |
| `GET /api/jev/paper/account` | 200（带 cookie），权威 `account`+`summary` |
| `POST /api/jev/paper/orders` | 201 成交 / 400 风控拒绝 |

## 权威账本字段（server-authoritative-paper）

```
data.account: initialCash=10000, cash, positions, orders, trades,
              equityPeak, dayStartEquity, realizedPnl
data.summary: equity, cash, availableCash, unrealizedPnl, realizedPnl,
              totalPnl, dailyPnl, drawdown, exposurePct,
              dailyLossLocked, drawdownLocked
```

## 前端联调实测

`terminal.html#real` 模式下，浏览器实际发起并成功：

1. `POST /api/jev/paper/session` → bootstrap session cookie
2. `GET /api/jev/paper/account` → 200，前端 WALLET 面板显示 **$10,000.00**（权威 summary.equity）
3. 轮询 `/api/jev/health` + `/paper/account`（1s 周期，REST 轮询，非 WS）

## 交易链路实测（真实风控 + 成交）

```
下单 BTCUSDT BUY 0.001 (confirmationId 幂等)
  → validateInput 字段校验（拒绝 qty 等不允许字段 → INVALID_ORDER）
  → 风控白名单/步长/最小下单量校验
  → 成交 FILLED
  → 账户更新：equity 10000→9999.96（扣手续费）
  → 仓位新增 BTCUSDT
  → 订单 1 笔、成交 1 笔
```

## 安全红线（全部确认）

- `real_money: false`、`real_exchange_orders: false`
- WebSocket 是 BLOCKED，仅 REST 轮询（绝不伪造 WS LIVE）
- 前端只读账本，不自行结算；权益权威来自服务端
- 风控由确定性引擎执行，AI 无绕过权限
- 订单字段白名单校验，拒绝前端注入盘口/账户/成交数据

## 结论

G4 联调 **PASS**。前端通过 JEV 现有 `/api/jev` 单一适配器，读到了真实 paper 账本与风控状态，并完成了一笔真实的模拟成交链路。
