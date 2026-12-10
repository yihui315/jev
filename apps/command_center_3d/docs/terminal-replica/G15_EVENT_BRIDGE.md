# G15 实时通信层 Event Bridge 报告

## 执行结论：PASS（独立只读 Event Bridge，SSE 实现）

冻结文件未修改，通过独立只读 Event Bridge 实现 SSE 事件推送，如实标注 REST 轮询生成事件流。

## 1. 冻结边界审查

| 冻结文件 | 状态 |
|---|---|
| `server/trading_api.mjs` | ✅ 未修改（byte-identical to HEAD，261 vitest 冻结断言不破坏） |
| `src/trading/api/client.ts` | ✅ 未修改 |

Event Bridge 是**独立进程**（`server/event-bridge.mjs`，端口 4792），不触碰冻结文件，不建立第二套账本，不修改冻结撮合引擎。

## 2. Event Bridge 架构

```
前端 (4781) ──REST──▶ JEV 后端 (4791, 冻结)  [权威账本 + 行情]
   │                      ▲
   │ SSE                  │ 只读轮询 (poll 1s)
   ▼                      │
Event Bridge (4792) ──────┘  [独立只读服务]
```

- Event Bridge **只读轮询** JEV 权威后端（`/paper/account`、`/market/ticker`）
- 通过 SSE 推送给前端（`/events` 端点）
- 端口 4792，独立于 4791/4781

## 3. 实现能力清单

| 能力 | 状态 | 说明 |
|---|---|---|
| 权威账户状态读取 | ✅ | `/paper/account` → account cash 10000（session cookie 引导） |
| 行情事件 | ✅ | `/market/ticker` → 真实 Binance 行情 |
| 策略信号事件 | BLOCKED | 无真实策略信号源（strategies=NO_DATA），不伪造 |
| 模拟成交事件 | ✅（变化检测） | account/orders 变化时推送 account 事件 |
| 风险事件 | ✅（变化检测） | account 变化含 risk 状态 |
| AI Agent 日志 | BLOCKED | agents=BLOCKED，不伪造 Agent 活动 |
| SSE 推送 | ✅ | `text/event-stream`，hello/snapshot/ticker/account/heartbeat |
| 心跳 | ✅ | 15s heartbeat |
| 事件序列号 | ✅ | SSE `id` 字段递增（1→N） |
| 断线重连 | ✅ | 前端 EventSource 自动重连 + 指数退避 |
| 快照重新同步 | ✅ | 连接即发 snapshot 事件（含完整 account+ticker） |
| 重复事件处理 | ✅ | account/ticker 哈希变化检测，无变化不重复推送 |
| 数据过期处理 | ✅ | 前端 pollMs×3 未更新 → stale |
| REST 降级 | ✅ | Event Bridge 不可达 → 前端降级纯 REST，标 SSE BLOCKED |

## 4. 诚实性标注（关键）

| 项 | 标注 |
|---|---|
| WebSocket | **BLOCKED**（后端冻结硬规则，stream.binance.com:9443 超时） |
| SSE 通道 | `channel: "SSE"`（明确非 WS） |
| 事件来源 | `source: "REST_POLLING (event bridge, read-only)"` |
| 事件延迟 | 明确标注"REST polling-generated events; latency = poll interval" |
| 连接状态显示 | 仅在实际连接+消息验证后显示 "SSE CONNECTED" |

**关键区分**：Event Bridge 的 SSE 是「REST 轮询生成的事件流」，非「原生事件推送」。事件延迟 = 1s 轮询周期，不会比直接 REST 轮询更快。已在 `/health` 和 SSE 事件中明确标注，不混淆来源与延迟。

## 5. 实测验证

- Event Bridge `/health`：`ok:true, channel:SSE, websocket:BLOCKED`
- SSE `/events` 订阅：hello → snapshot（含 account cash 10000 + 真实 ticker）→ ticker（每秒）→ heartbeat（15s）
- 前端真实模式：Footer 显示 `REST OK · SSE CONNECTED`（SSE 请求 1 次，无重连）
- 事件序号 id 递增（1→5）

## 6. 冻结约束遵守

- ✅ 冻结文件未修改（`trading_api.mjs` byte-identical）
- ✅ 不建立第二套账本（Event Bridge 只读，不写账本）
- ✅ 不修改冻结撮合引擎
- ✅ 不伪造 WS LIVE（明确 BLOCKED）
