# 100% 自主运行升级报告

> AI 自主协调运行升级：从「需逐条下发指令」升级为「合规边界内纸面全闭环自主运转」

## 1. 执行结论：PASS

在合规红线之内（本地模拟盘 PAPER、只读、不花钱、不提权、不发真实订单），系统已具备 **100% 自主运行**能力：行情采集 → 策略决策 → 风控闸 → 纸面下单 → 账本读取 → 记账 → 心跳 → 崩溃自愈，全程无需人工干预。

真实资金 / 付费 / 权限扩大 / 生产发布仍由人工独立授权，红线不破。

## 2. 新增交付物

| 文件 | 作用 |
|---|---|
| `server/autopilot.mjs` | 自主驾驶中枢（纯 Node 常驻进程，零新依赖，端口 4793） |
| `scripts/autopilot_e2e.mjs` | 纸面闭环端到端验收（12 项断言） |
| `scripts/service-manager.mjs`（改） | 新增 autopilot 服务注册 + 崩溃自愈看门狗 watchdog |

## 3. 自主运行架构

```
                    ┌─────────────────────────────────────────┐
                    │        Autopilot 自主驾驶中枢 (4793)      │
                    │                                         │
   Binance (真实)    │  ① 行情采集 ──► ② 策略决策(确定性)        │
        │           │       │              │                  │
        ▼           │       │              ▼                  │
  JEV 后端 (4791)   │  ③ 风控闸 riskCheck（BINDING 权威）      │
  /market/*         │       │              │                  │
  /paper/account    │       │              ▼                  │
  /paper/orders     │  ④ 纸面下单（clientOrderId 幂等）        │
        ▲           │       │              │                  │
        └───────────┼───────┘              ▼                  │
                    │  ⑤ 账本读取 ◄── ⑥ JSONL 记账 + 心跳      │
                    │                                         │
                    │  ⑦ 看门狗心跳 → service-manager watchdog │
                    └─────────────────────────────────────────┘
                                  崩溃自愈：失联 → 自动重启（≤5次）
```

## 4. 能力清单（真实可验证）

| 能力 | 状态 | 证据 |
|---|---|---|
| 行情采集（真实 Binance） | ✅ | klines 60 根真实收盘价，z-score 真实计算 |
| 策略决策（确定性均值回归） | ✅ | 超卖 z≤-1.5 买入 / 回归 z≤0.2 平仓 |
| 风控闸（唯一权威） | ✅ | `riskCheck` RISK_APPROVED，notional 校验 |
| 纸面下单（真实成交） | ✅ | HTTP 201，cash 10000→9953.20，持仓建立 |
| 下单幂等 | ✅ | 重复 clientOrderId → HTTP 200，账本不变 |
| 平仓（SELL） | ✅ | HTTP 201，持仓归零，realizedPnl 记录 |
| JSONL 记账 | ✅ | 每 tick 记录 risk/fill/tick 事件 |
| 心跳 | ✅ | `autopilot-heartbeat.json` seq 递增 |
| 崩溃自愈 | ✅ | kill 后 watchdog 自动重启（PID 3960→17484） |
| fail-closed | ✅ | 默认 OFF 拒绝启动，仅显式 PAPER 可运行 |

## 5. 端到端验收（scripts/autopilot_e2e.mjs）

**12 PASS / 0 FAIL**，逐项：

```
[PASS] session 引导
[PASS] 初始账户 cash=10000
[PASS] 初始账户无持仓
[PASS] 真实行情可达（60 kline）
[PASS] 风控闸放行 BUY（RISK_APPROVED, notional=46.75）
[PASS] 纸面 BUY 成交（HTTP 201）
[PASS] 账本 cash 变化（-46.8）
[PASS] 持仓建立（0.001 BTC）
[PASS] 下单幂等（重复 cid → 200 且账本不变）
[PASS] 纸面 SELL 平仓（HTTP 201）
[PASS] 平仓后持仓归零
[PASS] realizedPnl 记录
```

## 6. 崩溃自愈验证（watchdog）

```
[watchdog] autopilot 失联，尝试重启（第 1/5 次）...
[watchdog] autopilot: Autopilot 自主驾驶中枢 启动中（PID 17484）
```

kill 掉 autopilot（PID 3960）后，watchdog 10s 内检测失联并自动重启（新 PID 17484），health 恢复 `mode:PAPER`。

## 7. 诚实性边界（不破红线）

| 边界 | 状态 |
|---|---|
| 真实资金交易 | ❌ 绝不（仅 server-authoritative-paper） |
| 真实交易所订单 | ❌ 绝不（仅纸面引擎） |
| 付费 API | ❌ 绝不（策略为确定性规则，非 LLM，无 API 调用） |
| 权限扩大 | ❌ 绝不（不修改任何认证/权限） |
| 生产发布 | ❌ 绝不（不触碰部署/发布链路） |
| 行情伪造 | ❌ 绝不（真实 Binance，无数据 → HOLD 不伪造信号） |
| 风控绕过 | ❌ 绝不（risk-gate 是唯一 BINDING 权威，策略只是 untrusted input） |

## 8. 关键设计决策

1. **零新依赖**：autopilot 只用 `node:http` / `node:fs` / `node:crypto` / `node:path` + 复用既有 `risk-gate.mjs`，符合 P1 约束。
2. **策略用确定性规则而非 LLM**：均值回归策略产出标准 decision 对象，避免付费 API 依赖，也避免 LLM 幻觉。未来可插拔（替换 `decide()` 即可）。
3. **账本 per-session 隔离**：autopilot 每次启动引导独立 session，账本与人工测试完全隔离，互不污染。
4. **fail-closed 三层**：默认 OFF 拒绝启动；仅 PAPER 可运行；风控闸独立于策略，任何 AI 输出都不能绕过。

## 9. 运行方式

```bash
# 启动自主驾驶中枢（纸面闭环）
node scripts/service-manager.mjs start autopilot

# 崩溃自愈看门狗（监控 autopilot，失联自动重启）
node scripts/service-manager.mjs watchdog autopilot

# 手动触发一次 tick（观察闭环）
curl -X POST http://127.0.0.1:4793/tick

# 健康检查
curl http://127.0.0.1:4793/health

# 端到端验收
node scripts/autopilot_e2e.mjs
```

## 10. 后续可扩展（非本次，需单独授权）

- 接入 scheduler 按固定时间表推进批次（而非固定 60s tick）
- 策略升级为真实 LLM 多智能体（需 MiniMax key 授权付费）
- 24h / 30 天无人值守长期运行（需 Supervisor 前置条件满足）
- 真实资金交易（**绝不自动，需人工独立授权**）
