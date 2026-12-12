# JEV/WTIP 量化系统 — 后端接口契约（backend-engineer 产出）

> 范围：既存三服务的接口契约梳理与规划。权威依据为冻结文件 `server/trading_api.mjs`（未修改）与其原地 import 的冻结引擎 `functions/_lib/{paper-server,paper-ledger,service-auth}.mjs`。不确定处标【待确认】。

---

## 1. 服务边界与职责

| 服务 | 文件 / 端口 | 角色 | 权威性 | 依赖 |
|---|---|---|---|---|
| JEV 权威模拟交易后端 | `server/trading_api.mjs` / 4791 | 唯一权威模拟交易账本 + 唯一真实行情读透传口 | **读写权威**（唯一） | 冻结引擎（原地 import）+ Binance Vision REST + `lib/d1_adapter.mjs`(SQLite) |
| Event Bridge | `server/event-bridge.mjs` / 4792 | 只读事件桥：轮询 4791 → SSE 推送前端 | 只读投影（不建第二账本） | 4791（只读轮询） |
| Autopilot | `server/autopilot.mjs` / 4793 | 100% 自主驾驶闭环（行情→策略→风控→纸面下单→记账→心跳） | 消费者 / **唯一主动下单驱动方**（fail-closed，仅 PAPER） | 4791（读行情/账户 + 下单） |
| 进程管理器 | `scripts/service-manager.mjs` | 端口注册表 + 启停 + watchdog 自愈 | 运维 | 三服务健康端点 + 心跳文件 |
| 对账器 | `server/reconciliation.mjs` | 只读账本对账（不改账、不下单） | 审计 | SQLite（`node:sqlite` 只读） |

**依赖方向（禁止循环）**

```
前端 4781 ──读/下单──▶ 4791 (权威)
前端 4781 ──SSE──▶ 4792 ──只读轮询──▶ 4791
4793 ──读行情/账户 + 下单──▶ 4791
4791 ──import──▶ 冻结 engine ──HTTP──▶ data-api.binance.vision
```

- 4791 不回调 4792/4793；4792 与 4793 互不依赖。
- 任何服务不得直连引擎 DB 文件写账，只能通过 4791 的 `/api/jev/*` 或只读投影（对账器用只读连接）。
- 前端仅经 `/api/jev/*`（Vite 同源代理 → 4791），不触碰 `/api/paper`、`/api/agents`。

---

## 2. REST API 清单与契约

### 2.1 统一响应信封（4791，schema `jcc.jev.trading_api/v1`）

```jsonc
{
  "schema": "jcc.jev.trading_api/v1",
  "ok": true,                          // 外层成功标志
  "data": { /* 业务数据 */ },          // ok 时才保证存在
  "error": "…", "code": "…",           // 失败时出现
  "meta": {
    "generated_utc": "…",              // 必填，服务端生成时间
    "source": "…", "channel": "…",
    "label": "LIVE|BACKFILL|BLOCKED|NO_DATA|UNAVAILABLE|VERIFIED",
    "http_status": 200
  }
}
```

- 响应头：`content-type: application/json; charset=utf-8`、`cache-control: no-store`。
- 关键语义：**下单被拒时外层 `ok:false` 且 HTTP 409，但 `data` 仍承载完整内层信封**（含 `data.order.status=REJECTED`、`data.accepted=false`、`data.rejection`）。客户端必须以 `data.accepted` / `data.order.status` / `data.rejection` 区分「订单被风控拒绝」与其他 409（版本冲突/幂等冲突），不能仅凭 HTTP 409 判类。

### 2.2 路由总表（4791，`/api/jev`）

| 方法 | 路径 | 处理 | 来源 | 标签 |
|---|---|---|---|---|
| GET | `/health` | 本地健康（无 session） | 本地 | LIVE |
| GET | `/system/status` | `systemStatus()` | 本地证据 | VERIFIED |
| GET | `/providers/status` | `providersStatus()` | 本地证据 | BLOCKED |
| GET | `/agents/status` | `agentsStatus()` | 本地证据 | BLOCKED |
| GET | `/strategies/status` | `strategiesStatus()` | 本地证据 | NO_DATA |
| GET | `/datasource/audit` | `dataSourceAudit()` | 本地证据 | VERIFIED |
| GET | `/market/quality` | `evidence(v46_market_quality_latest.json)` | 本地回填 | BACKFILL |
| GET | `/reference/design` | `referenceDesign()` | 本地证据 | VERIFIED |
| GET | `/market/ticker` | 透传 `ticker/24hr` | Binance Vision | LIVE |
| GET | `/market/klines` | 透传 `klines` | Binance Vision | LIVE |
| GET | `/market/depth` | 透传 `depth` | Binance Vision | LIVE |
| GET | `/market/trades` | 透传 `trades` | Binance Vision | LIVE |
| GET | `/market/exchangeInfo` | 透传 `exchangeInfo` | Binance Vision | LIVE |
| POST | `/paper/session` | `ledger.handlePaperSession` | 冻结引擎 | LIVE |
| GET | `/paper/account` | `engine.handlePaperAccount` | 冻结引擎 | LIVE |
| GET | `/paper/orders` | `handlePaperAccount` 投影 orders/trades | 冻结引擎 | LIVE |
| POST | `/paper/orders` | `engine.handlePaperOrders`（真实撮合） | 冻结引擎 | LIVE |
| GET | `/paper/audit` | `paperAudit()`（SQLite 只读投影，session 域） | SQLite | LIVE |
| GET | `/paper/equity` | 查 `paper_equity_snapshots`，空→空数组 | SQLite | LIVE/NO_DATA |
| GET | `/paper/events` | `engine.handlePaperServerEvents` | 冻结引擎 | LIVE |
| GET | `/paper/replay` | `engine.handlePaperReplay` | 冻结引擎 | LIVE |
| POST | `/paper/market/tick` | `engine.handlePaperMarketTick` | 冻结引擎 | LIVE |
| POST | `/paper/orders/{id}/cancel` | `engine.handlePaperOrderCancel` | 冻结引擎 | LIVE |
| — | 其它 | `UNKNOWN_ROUTE` 404 | — | — |

> 说明：`paper/account` 冻结引擎仅接受 GET（非 GET 返回 405）；`paper/market/tick` 冻结引擎仅接受 POST。与既有 `docs/API_MAPPING.md` 中「account=GET/POST」「market/tick=GET」的标注存在出入，以冻结引擎为准，文档需同步修正【待确认】。

### 2.3 重点端点契约（OpenAPI 风格）

#### POST `/api/jev/paper/session`

```jsonc
// 请求体：空对象 {}（可省略）
// 响应 200（新建 session）:
{
  "ok": true, "session": "created",
  "expiresAt": "…ISO…", "expiresIn": 604800
  // + Set-Cookie: nr_paper_session=<token>; Path=/api/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict
}
// 已存在有效 session → 200 { "ok": true, "session": "active", "expiresIn": 604800 }
```
错误码：`CROSS_ORIGIN`(403)、`PAPER_LEDGER_NOT_CONFIGURED`(503)、`PAPER_LEDGER_SECRET_MISSING`(503)、`INVALID_JSON`(400)、`BODY_TOO_LARGE`(413)。

#### GET `/api/jev/paper/account`

```jsonc
// 响应 200 data（engine 内层 envelope）:
{
  "ok": true, "mode": "server-authoritative-paper",
  "account": { "version":1, "generation":1, "initialCash":10000, "cash":…, "reservedCash":…,
    "positions": { "BTCUSDT": { "qty":…, "avgPrice":…, "reservedQty":… } },
    "orders": [/* PaperOrder[] */], "trades": [/* Fill[] */],
    "realizedPnl":…, "equityPeak":…, "dayKey":"…", "dayStartEquity":…, "createdAt":"…", "updatedAt":"…" },
  "marks": { "BTCUSDT": … },
  "summary": { "equity":…, "cash":…, "availableCash":…, "reservedCash":…, "marketValue":…,
    "unrealizedPnl":…, "realizedPnl":…, "totalPnl":…, "dailyPnl":…, "drawdown":…,
    "exposurePct":…, "positions":[…], "dailyLossLocked":false, "drawdownLocked":false },
  "markQuality": "verified|unknown", "version": N, "stateHash": "…"
}
```
- 金额对外为 Number（`<2^53` 无损），DB 内为定点 1e8 INTEGER。
- 错误码：`CROSS_ORIGIN`(403)、401（session 无效）、`PAPER_ACCOUNT_READ_FAILED`(503)。

#### POST `/api/jev/paper/orders`（下单，唯一订单路径）

请求体（字段白名单，多余字段 → `INVALID_ORDER` 400）：

```jsonc
{
  "clientOrderId": "ap-btc-…",       // 8–100, [a-zA-Z0-9._:-]
  "confirmationId": "cf-…",          // 8–100, 同上
  "symbol": "BTCUSDT",               // 白名单：BTC/ETH/ORDI/1000SATS
  "side": "BUY|SELL",
  "type": "MARKET|LIMIT",
  "quantity": 0.001,                 // >0，符合 LOT_SIZE
  "limitPrice": null                  // MARKET 必须省略/空；LIMIT 必须 >0 且符合 tickSize
}
```

响应：
- 201（成交/挂单成功）：内层 `{...accountResponse, order, fills, duplicate:false, accepted:true, rejection:null}`。
- 200（幂等重放）：`{...accountResponse, duplicate:true, order, orderId, orderStatus, accepted, rejection}`。
- 409（订单被拒）：内层 `{...accountResponse, order:{status:"REJECTED", rejectionCode, reason}, fills:[], duplicate:false, accepted:false, rejection:{code,reason}}`；外层 `ok:false, code:"ENGINE_HTTP_409"`，`data.rejection.code` 可为 `DAILY_LOSS_LIMIT / MAX_DRAWDOWN / MAX_EXPOSURE / INSUFFICIENT_CASH / INSUFFICIENT_POSITION / MARKET_BOOK_* / SYMBOL_NOT_ALLOWED …`。
- 其它错误码：`INVALID_ORDER`(400)、`IDEMPOTENCY_CONFLICT`(409)、`ACCOUNT_VERSION_CONFLICT`(409)、`PAPER_ORDER_FAILED`(503)、`BODY_TOO_LARGE`(413)、`INVALID_JSON`(400)、`CROSS_ORIGIN`(403)、401。

#### GET `/api/jev/paper/orders`（只读投影）

响应 200：`data = { orders: PaperOrder[], trades: Fill[], version, stateHash }`（自 `handlePaperAccount` 投影，无 `summary`/`marks`）。

#### GET `/api/jev/market/ticker`

- 参数：`symbols` = URL-encoded JSON 数组（默认 `["BTCUSDT","ETHUSDT","ORDIUSDT","1000SATSUSDT"]`）。
- 透传 `GET https://data-api.binance.vision/api/v3/ticker/24hr?symbols=[…]`。
- 响应：`data = Binance 24hr ticker 数组`；`meta.{source_host, endpoint, fetched_at_utc, latency_ms, bytes, sha256, http_status, channel:"REST_POLLING", label:"LIVE", data_class:"REAL_MARKET_DATA", no_synthetic_data:true}`。
- 失败：`{ok:false, code:"MARKET_UNAVAILABLE", label:"UNAVAILABLE"}` 502（不伪装 LIVE）。

#### GET `/api/jev/market/klines`

- 参数：`symbol`（默认 BTCUSDT）、`interval`（`/^[0-9]+[mhdw]$/`，默认 `1h`）、`limit`（10–1000，默认 200）。
- 响应：`data = Binance kline 数组 [[openTime,open,high,low,close,volume,…], …]`。

#### 4793 Autopilot 端点

| 方法/路径 | 响应 | 错误 |
|---|---|---|
| GET `/health` | `{ok:true, mode:"PAPER", channel:"PAPER", websocket:"BLOCKED", uptimeMs, strategyValidated, serviceVersion:"jev-autopilot/1.0.0", schemaVersion:3}` | — |
| GET `/metrics` | `{mode, heartbeat:{seq,lastBeatMs,lastTickMs,decisions,fills}, tickIntervalMs, riskWhitelist:["BTCUSDT","ETHUSDT"], strategyValidated, strategyValidationNote}` | — |
| POST `/tick` | 200 `{ok:true, ts, mode, decisions:[], fills:[], risk:[], errors:[]}` | 409 `{ok:false,error:"tick in flight"}` |

#### 4792 Event Bridge 端点

| 方法/路径 | 响应 |
|---|---|
| GET `/health` | `{schema:"jev.event-bridge/v1", ok:true, upstream:"http://127.0.0.1:4791", channel:"SSE", websocket:"BLOCKED", clients:N, event_latency_note:"…"}` |
| GET `/events` | `text/event-stream`（`retry:` + 事件流）；事件类型：`hello`、`snapshot`、`account`、`ticker`、`heartbeat`；每个 SSE 事件带 `id`（全局递增序号） |

### 2.4 错误码体系

| HTTP | code（外层或内层） | 含义 |
|---|---|---|
| 400 | `INVALID_JSON` / `BODY_TOO_LARGE`(413) / `INVALID_ORDER` / `INVALID_CANCEL` / `INVALID_RESET` / `INVALID_MARKET_TICK` / `INVALID_CURSOR` | 入参/格式非法 |
| 401 | （无 code，`error:"模拟账本会话无效…"`） | session 缺失/过期/撤销 |
| 403 | `CROSS_ORIGIN` | 跨站拒绝（引擎同源校验） |
| 404 | `UNKNOWN_ROUTE` / `NOT_FOUND` / `ORDER_NOT_FOUND` | 路由/资源不存在 |
| 409 | `IDEMPOTENCY_CONFLICT` / `ACCOUNT_VERSION_CONFLICT` /（拒单时外层 `ENGINE_HTTP_409`） | 幂等冲突 / 乐观锁冲突 / 订单被拒 |
| 413 | `BODY_TOO_LARGE` | 请求体超限（含 `max_bytes`） |
| 429 | `PAPER_LEDGER_QUOTA` | 事件配额耗尽 |
| 502 | `MARKET_UNAVAILABLE` | 上游行情不可用 |
| 503 | `PAPER_ACCOUNT_READ_FAILED` / `PAPER_ORDER_FAILED` / `PAPER_CANCEL_FAILED` / `PAPER_MARKET_TICK_FAILED` / `PAPER_EVENTS_READ_FAILED` / `PAPER_REPLAY_FAILED` / `PAPER_LEDGER_NOT_CONFIGURED` / `PAPER_LEDGER_SECRET_MISSING` | 后端依赖/配置故障 |
| 500 | `ADAPTER_EXCEPTION` / `FATAL` | 适配层未捕获异常 |

---

## 3. 鉴权与权限

### 3.1 Session Cookie（4791，浏览器/服务消费者共用）

- Cookie：`nr_paper_session`；`Path=/api/`、`HttpOnly`、`Secure`、`SameSite=Strict`、`Max-Age=604800`（7 天）。
- Token 结构：`base64url(JSON{v:1, sid, iat, exp})` + `.` + `base64url(HMAC-SHA256(payload, PAPER_LEDGER_SECRET))`。
- 校验：`readSession` → 验签 → 查 `paper_sessions`（存在、未 `revoked_at`、未过期）→ 通过返回 `session.sid`。
- 会话密钥：`server/runtime/.session_secret`（运行时生成，文件 0600，随机 32 字节 hex），是**运行参数**而非 Provider 凭据，绝不下发浏览器、不写日志。

### 3.2 同源校验（引擎内）

- `paper/session` 创建：`isSameOrigin`（无 `Origin` 或等于请求 URL origin）。
- 写操作（下单/撤单/重置/市场 tick）：`writeOriginOk`（`Origin === request.url.origin`）。
- 4791 自身不注入 CORS 头，依赖 Vite 同源代理（前端 4781 → `/api/jev` → 4791）。

### 3.3 service-auth（服务间可信写入，区别于 session）

- 文件：冻结 `functions/_lib/service-auth.mjs`。**两个信任锚**：
  1. HMAC-SHA256 over `v1.<timestamp>.<nonce>.<actor>.<sha256(rawBody)>`，密钥 `NR_SERVICE_SIGNING_SECRET`（≥32 字符，**独立于** `PAPER_LEDGER_SECRET` 与 `JCC_CONTROL_TOKEN`）；时间窗 ±300s，nonce 在 `verification_nonces` 表防重放。
  2. GitHub Actions OIDC ID token（RS256/JWKS，claim 钉死 repository/ref/commit/workflow/audience）。
- 全部 fail-closed：缺密钥/坏签名/过期/重放/kid 未知 → 拒绝，绝不降级匿名信任。
- 【待确认】当前 4792/4793 运行时**未使用** service-auth，而是通过 `ensureSession` 借 session cookie 访问 4791；service-auth 服务于研究/验证 runner 的可信写入。是否应将 autopilot 下单升级为 service-auth 可信写入，需产品侧定夺。

### 3.4 CORS 收紧

- 4792 `ALLOWED_ORIGINS` 仅放行 `http://127.0.0.1:4781`、`http://localhost:4781`（含尾斜杠变体）；有 `Origin` 且不在白名单 → 403 `ORIGIN_NOT_ALLOWED`；无 `Origin`（非浏览器/curl）放行（只读无副作用）。
- 4793 无 CORS 头（仅 localhost，非浏览器访问）。

### 3.5 越权防护与敏感数据

- **fail-closed 投影**：`/paper/audit` 未认证先 401，绝不落到跨 session 的全量投影（T02）。
- 所有 session 域数据按 `session_id` 过滤：`paperAudit`、`paper/equity`、`paper/orders`(GET)、`paper/events`、`paper_server_events`。
- 冻结引擎订单白名单字段（不允许客户端提交盘口/账户/成交数据），盘口/账户/成交只能由服务端读取。
- 敏感面：金额对外 Number 化但 DB 定点；`state_json`/`state_hash` 不对外暴露原始列（只给 `stateHash`）；Provider 密钥不入服务（`providers/status` 恒 BLOCKED）。

---

## 4. 幂等与异步

### 4.1 幂等键

| 场景 | 幂等键 | 冲突/重放行为 |
|---|---|---|
| 下单 | `clientOrderId`（8–100）+ `requestHash` = sha256(symbol,side,type,quantity定点,limitPrice) | 同 key+同参数 → `duplicate:true` 返还原单；同 key 不同参数 → `IDEMPOTENCY_CONFLICT` 409 |
| 撤单 | `clientActionId`（8–100） | `commandId="cancel:"+clientActionId`；重复幂等 |
| 重置 | `clientActionId` + `confirmationId` | 通过 `paper_server_events` event_id 查重，重复 → `duplicate:true` |
| 状态提交 | `version`（乐观锁）+ `last_command_id` | `commitState` 用 `WHERE version=?` 守卫，冲突 → `ACCOUNT_VERSION_CONFLICT` 409 |
| 事件落库 | `UNIQUE(session_id, event_id)` | `INSERT OR IGNORE` / `ON CONFLICT` 幂等 |

> 注意：`confirmationId` 是必填语义字段（存 `paper_orders.confirmation_id`），但**不参与 requestHash** —— 同一 `clientOrderId` + 相同下单参数、仅 `confirmationId` 不同，仍被判定为同一请求（重放）。这是当前冻结引擎行为，客户端依赖它做「确认」需理解此语义【待确认】。

### 4.2 异步边界

- 下单为**同步请求/响应**：市价单在请求内即时撮合（walk orderbook）；限价单挂单（`OPEN`/`PARTIALLY_FILLED`）并冻结资金/持仓（`reservedCash`/`reservedQty`）。
- 限价单撮合由 `POST /paper/market/tick`（`processLimitOrders`）驱动，需调用方周期性触发。autopilot 当前只发市价单（`limitPrice=null`），故不自驱限价撮合；前端 LIMIT 挂单的撮合触发方【待确认】。
- autopilot 内部 `runLoop`（每 `TICK_INTERVAL_MS`=60s）与 HTTP `/tick` 共用 `withTickLock` 单飞锁：锁占用 → HTTP 409 / 内部跳过本轮。

### 4.3 未确认订单的对账恢复

- 崩溃/网络超时后的恢复序列（客户端/autopilot 侧）：
  1. **先查单再重试**：`GET /paper/account`（或 `GET /paper/orders`），按 `clientOrderId` 找订单。
  2. 已存在 → 视为已提交（幂等），不重发；不存在 → 用**同一** `clientOrderId` 重试（幂等安全）。
  3. 重试前可运行只读对账 `reconciliation.mjs` 校验账本自洽。
- `reconciliation.mjs` 校验项（只读，不改账）：state_json 可解析、state_hash 重算一致、资金守恒（cash+reserved+cost = initialCash+realizedPnl）、每 fill 有 order、非取消订单有 fill 或仍 OPEN、幂等键完整（version 单调、last_command_id 非空）。
- 【待确认 / 缺口】autopilot 目前**未在重试前接入对账/查单**，`placePaperOrder` 直接 POST；「先对账再重试」为规划目标，需在 autopilot 侧补「查单确认 → 再下单」的恢复逻辑。

---

## 5. 限流与容错

| 依赖/路径 | 超时 | 重试 | 熔断/降级 | 心跳/兜底 |
|---|---|---|---|---|
| 4791 行情 `fetchVerified` | `AbortSignal.timeout(9000)` | 无自动重试（由调用方决定） | 失败 → `MARKET_UNAVAILABLE` 502，`label:UNAVAILABLE` | 每读写 provenance JSONL（sha256） |
| 4791 引擎 `fetchMarketContext` | 内部 `maxBookAgeMs=5000` | 无 | 盘口过期/交叉/为空 → 订单 REJECTED | — |
| 4793 `jevFetch` | `timeoutMs=10000` + AbortController | 无自动重试 | 返回 `{timedOut:true}`，上层记账 error | 心跳文件 5 分钟判定 |
| 4793 行情新鲜度 | `STALE_KLINES_MS=5min` | — | 旧 kline → 拒单 `STALE_KLINES_REJECTED` | — |
| 4792 轮询 | 无显式超时（fetch 失败返回 null） | 每 `POLL_MS`(1s) 重轮询 | 上游不可用 → account/ticker 为 null，前端降级 | SSE heartbeat 15s |
| service-manager watchdog | probe 3s | 每 10s 探测 | 失联/心跳失效 → 重启（`maxRestarts=5` 防抖；心跳失效用真正 kill+重启） | autopilot 心跳过期=不健康 |

**请求体上限（分层）**：facade `JCC_MAX_BODY_BYTES` 默认 64KB（字节级、流式、413 先 drain 后应答）→ 引擎订单 `CFG.maxBodyBytes=16000` → ledger 事件 180KB → service-auth 512KB。**有效订单上限为 16KB（引擎）**。

**业务风控熔断（引擎内，非 HTTP 层）**：单笔 ≤ 净值 10%、总敞口 ≤ 40%、单日亏损 3%（`dailyLossLocked`）、最大回撤 10%（`drawdownLocked`）、最低名义 $5、LOT_SIZE/tickSize 校验、可卖持仓限制（禁裸空）。

**心跳**：4793 原子写 `autopilot-heartbeat.json`（tmp+rename），含 `lastTickMs/seq/mode`；watchdog 读该文件判定。4791 靠 `/api/jev/health` HTTP 探测。

> 【待确认 / 缺口】三服务**无显式 HTTP 层限流器 / 请求级熔断器**（引擎只有业务风控）。若需防刷，应在 4791 facade 或 sidecar 网关层补令牌桶/IP 限流，不改冻结文件。

---

## 6. 接口演进（不破坏冻结文件）

冻结约束：`server/trading_api.mjs` 及其 import 的 `paper-server.mjs`/`paper-ledger.mjs` **不得修改**。扩展路径：

1. **新端点走独立 sidecar 服务**（沿用 4792/4793 模式）：新能力作为新进程注册进 `service-manager`，读 4791 或自持只读投影，不改 4791 router。
2. **网关/挂载层分流**：在 4791 前加一层轻量反向代理（或复用 Vite 代理）维护「路径→服务」路由表，`/api/jev/*` 已知路径仍回 4791，新前缀（如 `/api/jev/v2/*`、`/api/jev/ext/*`）转发到新 sidecar，冻结文件继续服务 v1。
3. **版本化契约**：信封已含 `schema:"…/v1"`；新契约用显式版本路径（`/v2`），老路径行为冻结；字段**只增不改**、错误码**只增不改语义**、`meta.label` 枚举只增不改。
4. **只读 status 端点的扩展**：`systemStatus/providersStatus/...` 读 `evidence()` 新 JSON 文件即可，不新增路由函数签名；新增状态类型建议新开独立 sidecar，避免触碰冻结 router。
5. **DB 演进**：`D1Adapter.applyMigrations` 当前只加载 0001–0003（`EXPECTED_SCHEMA_VERSION=3`）；0004/0005 未加载。新增表可在**非冻结的 adapter** 中追加迁移或由 sidecar 自持 DB，但**绝不改 paper-server.mjs**；改 adapter 时须同步 `schema-version.mjs` 期望版本（fail-closed）。
6. **可观测扩展**：结构化日志字段（见下）只增不改；新指标走 sidecar `/metrics`，不动 4793 既有 `/metrics` 字段。

---

## 7. 可观测性（约定）

- **日志规范**：JSON 行，公共字段 `{ts, level, msg, service, trace_id?}`。autopilot 已输出结构化 `console.log(JSON.stringify(...))`。
- **链路追踪点**：4791 每请求 → `meta.generated_utc` + `meta.http_status` + `meta.source`；行情读 → `meta.fetched_at_utc/latency_ms/sha256`；下单 → `data.order.id/status` + `commandId`（`order:<clientOrderId>`）；autopilot → `tick ts/decisions/fills/risk/errors`。
- **核心指标**：健康探测（service-manager）、autopilot `heartbeat.lastTickMs/seq`、SSE `clients`、行情 provenance 字节/延迟、DB 计数（`paperAudit.counts`）。
- **告警阈值**：watchdog 探测失败即告警、autopilot 心跳 >5min 告警、`maxRestarts=5` 达上限 → 人工介入；对账 `ok=false` → 告警。

---

## 8. 风险与待确认

1. **`paper/account` / `paper/market/tick` 方法标注出入**：冻结引擎分别仅 GET / 仅 POST，与 `API_MAPPING.md` 矛盾，需统一文档。
2. **限价单撮合触发方**：前端 LIMIT 挂单后无独立撮合循环，需明确由谁周期性调 `paper/market/tick`（autopilot 只发市价单）。
3. **confirmationId 不参与幂等**：需确认是否应在 requestHash 纳入 confirmationId（涉及冻结引擎，改则破坏冻结）。
4. **service-auth 未接入运行时下单**：autopilot 用 session cookie（浏览器级信任）下单，是否升级为 HMAC service-auth 需决策。
5. **无 HTTP 层限流/熔断器**：需在 sidecar 层补，防刷与防雪崩。
6. **autopilot 未接入对账后再重试**：`reconciliation.mjs` 已就绪但未接线到 retry 路径。
7. **Secure cookie over http**：`nr_paper_session` 带 `Secure`，经 http://127.0.0.1:4781 代理时浏览器是否正常接收/回传需实测确认（localhost 通常豁免，但需验证）。
8. **金额 Number 化**：依赖 `<2^53` 无损，超大账户需防溢出（引擎已有 `D1_FIXED_POINT_OUT_OF_SAFE_RANGE` 保护）。
