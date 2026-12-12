# JEV / WTIP 量化系统 — 技术架构交付方案

> 主理人：高屋建（首席交付架构师）｜ 团队：梁承宇（系统架构）、储海量（数据建模）、安智体（智能体编排）、程不宕（接口契约）
> 对象：既有系统 `apps/command_center_3d/` 的架构梳理与规划，非从零设计。
> 基线：Git `e2a539e` @ `feat/jev-terminal-video-replica`，远端 `yihui315/jev`，CI 全绿。

---

## 0. 一句话定义与成功标准

**定义**：一套本地自洽的「自主研究 → 严格验证 → 自动模拟交易 → 组合风控 → 自愈运行 → 商业化评价」量化交易系统，以 JEV 为唯一权威模拟账本，WTIP 为研究工厂，AI 只做建议、确定性门禁做裁决。

**成功标准（可度量）**：
- 全链路 FAIL-CLOSED：无合格策略时系统持续 HOLD，绝不无效下单。
- 账本单一权威、可对账、可重放；崩溃重启不丢余额/仓位/幂等键。
- 24h 真实无人值守（已达成 PASS，实测 25.05h 零重启）；30 天长期模拟（进行中，1/30 天）。
- 每个「已验证策略」都有 backtest + OOS + 模拟 Gate + SHA256 证据链，缺一不可放行。

---

## 1. 需求范围（MVP / 后续迭代）

**MVP（已交付 G0–G30）**：权威模拟交易后端 + 三入口前端 + 自主驾驶中枢 + 8 阶段研究流水线 + 策略验证硬门禁 + 七角色智能体 + 组合/单笔双层风控 + 无人值守自愈。

**后续迭代（本方案规划，非当前必需）**：
- 研究工厂落库（research_pipeline_runs 等 4 张新表）
- Champion–Challenger 策略竞争机制
- Provider Center 真实分支打通（当前 mock-only）
- 组合风控接入 Autopilot 执行链路（当前 portfolio-risk 为纯函数未接入）

---

## 2. 系统架构总览

### 2.1 分层架构图

```mermaid
flowchart TB
  subgraph Client["① 前端 · 127.0.0.1:4781（Vite 多入口）"]
    CE["Command Center（React19+Three/R3F）"]
    TD["Trading Desk（lightweight-charts）"]
    TM["Terminal Replica（视频复刻）"]
    CL["src/trading/api/client.ts【冻结】唯一 /api/jev/* 客户端"]
  end
  subgraph Svc["② 本地多进程（各绑 127.0.0.1）"]
    TA["trading_api.mjs【冻结·4791】唯一权威模拟交易后端"]
    EB["event-bridge.mjs（4792）只读 SSE 事件桥"]
    AP["autopilot.mjs（4793）自主运行中枢+看门狗"]
  end
  subgraph Engine["③ 冻结权威引擎域 server/engine/_lib/"]
    PS["paper-server.mjs 撮合/记账/会话"]
    PL["paper-ledger.mjs 账本/事件链"]
    DC["decimal.mjs 定点 BigInt 1e8"]
    SR["strategy-registry / equity-snapshot / service-auth / verification"]
  end
  subgraph Research["④ 研究工厂域 server/research/"]
    RP["pipeline.mjs 8 阶段编排"]
    R1["collector→quality→regime→strategies→backtest→validation→gate→rating"]
    PR["portfolio-risk.mjs 组合风控"]
  end
  subgraph AI["⑤ AI 协作域 server/ai/"]
    PG["provider-gateway（mock-only）"]
    RG["risk-gate.mjs【唯一 BINDING 风控权威】"]
    MA["multi-agent-runner / agent-roles / decision-store"]
  end
  subgraph Cross["⑥ 横切门禁"]
    SG["strategy-gate.mjs 策略准入证据门禁"]
    RC["reconciliation.mjs 账本对账"]
  end
  subgraph Data["⑦ 数据层"]
    SQL[("trading_desk.sqlite（node:sqlite，定点 1e8）")]
    RT["runtime/（心跳/会话密钥/溯源日志/证据）"]
    MK["data-api.binance.vision（公开 REST 行情）"]
  end
  CL --> TA; CE --> CL; TD --> CL; TM --> CL
  TA --> PS; TA --> PL; TA --> SQL; TA --> MK
  EB -->|只读轮询| TA; EB -->|SSE| CL
  AP -->|tick→决策→纸面下单| TA; AP --> RG; AP --> SG; AP --> SQL
  RP --> MK; SG --> RP; RC --> SQL; MA --> PG; MA --> RG; RG --> TA
```

### 2.2 端口拓扑（已核验）

| 端口 | 服务 | 文件 | 角色 |
|------|------|------|------|
| 4781 | 前端 | src/（Vite 多入口） | 产品入口 |
| 4791 | JEV 权威后端 | trading_api.mjs | 唯一读写权威 |
| 4792 | Event Bridge | event-bridge.mjs | 只读 SSE 桥 |
| 4793 | Autopilot | autopilot.mjs | 自主驾驶中枢 |
| 8000 | WTIP 研究工厂 | research_factory/（Python） | 可选，默认 DOWN |

---

## 3. 技术选型（含被否决方案）

| 领域 | 主选 | 被否决备选 | 否决理由 |
|------|------|-----------|---------|
| 后端运行时 | Node 22 原生 ESM，零三方依赖 | Python/FastAPI | 双语言引入第二套账本与分裂信任模型；8000 明令不接交易账本 |
| 数据访问 | node:sqlite + 自研 D1Adapter | Prisma/TypeORM | 需直接控制定点 INTEGER 与 raw SQL；迁移需 sha256 锚定可审计；ORM 违反零依赖 |
| 数值精度 | 定点 BigInt scale=1e8 | IEEE-754 float | 货币累加误差；state_hash 需确定性 |
| 行情通道 | REST 轮询（fetchVerified） | WebSocket | WS 本系统 BLOCKED，不可伪装 LIVE；公开 REST 可溯源 |
| 事件推送 | SSE（event-bridge） | 原生 WS/长轮询 | 冻结引擎不提供推送，不能改冻结文件 |
| 前端框架 | React19+TS5.6+Vite5.4 | Vue3/Svelte | 既有组件（Radix）已成型；React.lazy 支撑 three 懒加载 |
| 3D | Three.js+R3F（懒加载） | Babylon.js/全量入口 | 全量入口静态 import three +250kB；Babylon 生态不匹配 |
| 金融图表 | lightweight-charts 4.2 | TradingView/ECharts | TradingView 闭源需授权；ECharts K 线定制成本高 |
| 测试 | vitest + playwright | Jest + Cypress | vitest 与 Vite 同构；playwright 已覆盖 e2e/视觉回归 |

---

## 4. 数据库建模摘要

### 4.1 现状（实地核验，非文件推断）

**已落库表**（迁移 0001–0003 已应用，`schema_migrations` 3 行）：`paper_sessions`(124)、`paper_accounts`(87)、`paper_orders`(45)、`paper_fills`(45)、`paper_server_events`(222，权威重放链)、`paper_events`(0，遗留冻结)。

**已定义未落库**（0004–0007 迁移文件存在但未应用）：策略域（strategy_versions/research_runs/backtest_results/oos_results/risk_rejections/daily_performance）、权益验证域（paper_equity_snapshots/strategy_events/verification_nonces/verification_receipts）、AI 域（ai_market_contexts/ai_decisions/decision_order_links）、Phase-B 授权域（grant_consumption/grant_revocation/audit_anchor）。

### 4.2 核心设计

- **权威账户**：`paper_accounts` 行级信封 + `state_json` 文档，`state_hash = sha256(stableStringify(state))` 防篡改；金额为定点 1e8 十进制字符串。
- **定点约定**：金额字段 INTEGER=实际值×1e8；`book_sequence` 是**裸整数非 1e8**（异类刻度，已文档化）。
- **重放链**：`paper_server_events`（seq 全局单调，payload_json 含 previousStateHash→stateHash 链）是权威账本重放依据。
- **不改冻结表扩展**：AI 决策归因走 side-car 表 `decision_order_links`，不碰 `paper_orders`。

### 4.3 建议新增表（0008+，供评审）

`research_pipeline_runs`、`research_strategy_results`、`portfolio_risk_checks`、`daily_ops_metrics`（G28/G29 每日 11 项指标从 JSONL 提升为 SQL 可查）。

---

## 5. 前后端与智能体实现要点

### 5.1 前端
- 三入口：Command Center（3D）、Trading Desk（专业 K 线）、Terminal Replica（视频复刻）。
- `client.ts`【冻结】是唯一 `/api/jev/*` 客户端，统一 provenance 溯源标注（LIVE/BACKFILL/BLOCKED/NO_DATA/UNAVAILABLE）。
- three.js 经 React.lazy 拆异步 chunk，主入口不静态 import three。

### 5.2 后端
- `trading_api.mjs`【冻结·4791】只 import 冻结引擎 + 路由，不重写撮合/记账/会话。
- `event-bridge` 只读、`reconciliation` 只读——保证「一个账本、一个撮合引擎、一个可信来源」。
- `autopilot` FAIL-CLOSED：每 tick 确定性策略产 decision → risk-gate（唯一 BINDING，不读 confidence）→ strategy-gate（证据清单校验）→ 纸面下单。

### 5.3 智能体编排
- **七类角色**：coordinator / market_analyst / strategy_researcher / portfolio_analyst / risk_reviewer / execution_monitor / post_trade_analyst，均为「可编排的 LLM 分析角色」。
- **三模式**：REAL（真实推理）/ MOCK（网关演示）/ DETERMINISTIC（确定性降级）。当前**全部走 DETERMINISTIC**（无 callable provider，egress 禁用，0 API key）。
- **权限边界（铁律）**：AI 只产建议不产可执行意图；risk-gate / decision-schema / human-publish-gate / 冻结引擎是确定性硬门禁，AI 不可绕过、不可改账本、不可扩权、不可发布准入证据。
- **流水线**：coordinator → market_analyst → strategy_researcher → 策略 Gate → portfolio_analyst → risk_reviewer（交叉审核）→ risk-gate（BINDING）→ HOLD 或 execution_monitor → post_trade_analyst → 证据归档。

---

## 6. 接口契约要点

- **统一信封**：`{schema, ok, data?, error?, code?, meta:{generated_utc, source, channel, label, http_status}}`，label ∈ LIVE/BACKFILL/BLOCKED/NO_DATA/UNAVAILABLE/VERIFIED。
- **关键语义**：下单被拒外层 `ok:false` + HTTP 409，但 `data` 仍承载完整内层（`data.accepted=false`、`data.rejection.code`）。客户端须以 `data.accepted`/`rejection` 区分「风控拒单」与其他 409。
- **幂等**：下单 `clientOrderId` + `requestHash`；同 key 同参→`duplicate:true`，同 key 异参→`IDEMPOTENCY_CONFLICT`。
- **鉴权**：session cookie（HttpOnly+Secure+SameSite）+ service-auth（HMAC 时间戳 nonce + GitHub OIDC 双信任锚）。
- **错误码体系**：400 字段校验 / 401 未认证 / 403 CROSS_ORIGIN / 409 幂等冲突 / 502 MARKET_UNAVAILABLE / 503 引擎失败。

---

## 7. 里程碑与排期

> 人力假设：1 名主理人 + 8 名 AI 角色（PM/架构/前后端/数据/DevOps/QA），工程开发由 AI 角色端到端执行。以下为「已完成」+「后续」两段。

### 已交付（G0–G30，Git e2a539e 之前）

| 里程碑 | 内容 | 状态 |
|--------|------|------|
| G0–G21 | 终端复刻 + 纸面闭环 + 工程修正地基 | PASS |
| G22–G23 | 策略准入证据化 + 长期运行基础（对账/心跳原子写/版本核验） | PASS |
| G24–G25 | 8 阶段研究流水线 + 策略验证硬门禁 | PASS |
| G26 | 真实 AI 多智能体（确定性降级零付费） | PASS |
| G27 | 组合与风险管理（8 项 fail-closed） | PASS |
| G28 | 24h 无人值守（真实 25.05h 零重启） | PASS |
| G29 | 30 天长期模拟 | NOT_RUN（1/30 天） |
| G30 | 运营准入 | BLOCKED（因 G29 未满） |

### 后续（本方案规划的演进，依赖真实时间）

| 里程碑 | 依赖 | 关键路径 |
|--------|------|---------|
| M1 研究工厂落库（0008 迁移） | data-engineer 方案定稿 | 纯新增表，DROP 可回滚 |
| M2 组合风控接入 Autopilot | M1 + G29 | 策略建议→准入→组合审查→单笔风控→撮合 |
| M3 Champion–Challenger | M1 | 独立 generation 工作区 |
| M4 Provider 真实分支 | 授权预算 | mock→real，风控闸不变 |
| M5 30 天验证完成 | 真实时间 | G29 PASS → G30 准入 |

**关键路径**：M2（组合风控接入）是当前最优先的「代码可做、不依赖真实时间」的集成缺口。

---

## 8. 部署上线方案

- **本地单机**：`scripts/service-manager.mjs` 统一启停 4791/4792/4793，watchdog 心跳自愈（maxRestarts=5，心跳失效真 kill+重启）。
- **不依赖 WorkBuddy 对话窗口**：autopilot 是独立 node 进程，靠心跳文件 + service-manager 维持。
- **云部署**：前端静态托管 + 后端 SQLite 切 Cloudflare D1（D1Adapter 已预留形态）。**需独立人工授权**，不在本次范围。

---

## 9. 测试与验收清单

| 验收项 | 验证方式 | 当前 |
|--------|---------|------|
| 策略准入证据化 | g22_gate_tests 13 PASS | ✅ |
| 崩溃恢复（余额/仓位/幂等键一致） | restart_recovery_test 8 PASS | ✅ |
| 账本对账（篡改/孤儿 fill/资金不守恒） | g23_durability_tests 7 PASS | ✅ |
| 研究流水线真实数据 | g24_research_tests 8 PASS | ✅ |
| 策略硬门禁（Walk-forward/OOS/回撤） | g25_gate_tests 5 PASS | ✅ |
| 多智能体降级零付费 | g26_multi_agent_tests 13 PASS | ✅ |
| 组合风控 8 项 | g27_portfolio_risk_tests 20 PASS | ✅ |
| 24h 无人值守判定 | g28_unattended_tests 18 PASS | ✅ |
| 30 天验证判定 | g29_daily_report_tests 12 PASS | ✅ |
| 运营准入判定 | g30_admission_tests 10 PASS | ✅ |
| GitHub CI | Typecheck·Build·Unit tests | ✅ success |

---

## 10. 风险清单与应对

| 风险 | 概率 | 影响 | 应对 |
|------|------|------|------|
| **引擎双路径 split-brain**（外部 worktree vs 本地副本哈希不一致） | 已发生 | 高 | 统一引擎权威源，明确冻结锚定语义（见 §11 裁决） |
| **迁移源 split-brain**（d1_adapter 指向外部 worktree） | 已发生 | 高 | 迁移 runner 改为依序应用本地 engine/ai/migrations，不再指外部 |
| 0003 重建丢失 side/order_type CHECK 约束 | 已发生 | 中 | 新增前向迁移补回约束（建新表→拷贝→换名，完整重述约束） |
| 30 天验证未满导致运营准入 BLOCKED | 确定 | 中 | 真实时间等待；不伪造天数 |
| 无策略通过硬门禁，系统持续 HOLD | 确定 | 中 | 符合预期的安全态；诚实标注「自主交易未激活」 |
| 市场数据单源（binance.vision） | 中 | 中 | 评估备用公开源【待确认】 |
| 无 HTTP 层限流/熔断 | 中 | 低 | sidecar 层补令牌桶，不改冻结文件 |

---

## 11. 决策与权衡说明（主理人裁决）

以下是我亲自核实后做出的显式裁决，解决成员标注的【待确认】硬事实：

1. **引擎双路径（裁决：现状为"外部 worktree 是运行时权威，本地 server/engine/_lib 是快照副本，二者已漂移"）**。已核实：`trading_api.mjs:33` 的 `ENGINE_DIR` 默认 `D:/数据分析/.workbuddy/v43-worktrees/nr-trusted/functions/_lib`，与本地副本哈希全不一致（paper-server `01267efd` vs `f9ac6e14` 等）。**必须明确：运行时权威 = 外部 worktree；本地副本仅作文档/快照，不可被误当作运行时引擎。** 后续需统一二者或明确废弃其一，避免"改本地不影响线上"的漂移。

2. **EXPECTED_SCHEMA_VERSION=3（裁决：数值正确，注释误导）**。已核实 `schema-version.mjs` 的 `EXPECTED_SCHEMA_VERSION=3` 与实际库状态一致（`schema_migrations` 3 行），但注释"与 migrations/ 下迁移文件数一致"是错的——目录有 5 个文件。**应改为"与已应用的迁移数一致"，且真实迁移源是外部 worktree 的 3 个迁移，不是本地 server/engine/migrations/ 的 5 个。**

3. **0004–0007 是否落库（裁决：暂不落库，列为 M1 里程碑）**。它们"已定义未应用"，与当前 EXPECTED=3 一致。立即应用会改变 schema_migrations 计数导致版本核验失败。**留待 M1 时统一规划迁移 runner + 版本对齐。**

4. **迁移源 split-brain（裁决：修复优先级最高）**。`d1_adapter.mjs` 硬编码外部 worktree 路径是技术债，与引擎双路径同源。**M1 里程碑必须统一迁移源。**

5. **confirmationId 不参与 requestHash（裁决：保持现状）**。backend-engineer 标注【待确认】。当前同 clientOrderId+同参数仅改 confirmationId 判重放，涉及冻结引擎，**不改**，仅文档化。

6. **组合风控接入 Autopilot（裁决：最优先代码缺口）**。G27 的 portfolio-risk.mjs 目前是纯函数未接入执行链路。这是"代码可做、不依赖真实时间"的最大集成缺口，**列为 M2 里程碑，优先级最高**。

---

## 12. 成员方案落盘位置

| 成员 | 方案 | 落盘 |
|------|------|------|
| 梁承宇 | 总体架构 + 选型 + 目录 | 本报告 §2/§3 + 团队回传 |
| 储海量 | 数据库建模 | 团队回传（含 F1–F7 核验发现） |
| 安智体 | 智能体编排 | `docs/ai_agent_orchestration_plan.md` |
| 程不宕 | 接口契约 | `docs/API_CONTRACT.md` |
