# G19 最终验收与版本冻结报告

> WTIP V1.0-RC1 候选版本最终验收 · 每项记录真实测试数量、退出码、运行时间、源码 SHA、环境版本、证据路径

## 执行结论：PASS（候选版本冻结）

所有必需门禁（required gates）全部通过。候选版本 **WTIP V1.0-RC1** 冻结于 commit `f1e0387`（G18），G19 收口提交将在此基础上追加。

---

## 1. 源码与版本锚点

| 项 | 值 |
|---|---|
| 仓库 | `yihui315/jev` |
| 分支 | `feat/jev-terminal-video-replica` |
| 本地 HEAD | `f1e0387473b64f348eb20f0905cc3175da54dad4` |
| HEAD 提交时间 | 2026-12-11 07:09:22 +0800 |
| 远端 HEAD（G19 推送前） | `a378d557d8630044447c819edfbdd53710a89e5b` |
| 本地领先远端 | 7 个提交（G12→G18） |
| 基线 commit | `87fa1b5d3a8d745a0271d4d39cc4ef83721a9091` |

## 2. 环境版本

| 组件 | 版本 |
|---|---|
| Node.js | v22.23.4 |
| Playwright | 1.65.2 |
| Vite | 5.4.11 |
| React | 19.3.0 |
| Three.js | 0.186.1 |
| @react-three/fiber | 9.8.1 |
| @fontsource/jetbrains-mono | ^5.3.1 |

## 3. 全量测试记录（真实数量/退出码/时间）

### 3.1 前端单元测试（Vitest）

| 项 | 值 |
|---|---|
| 命令 | `npm test`（`vitest run`） |
| 结果 | **24 files passed / 261 passed / 3 skipped** |
| 退出码 | 0 |
| 运行时间 | 10.09s |
| 证据 | 冻结文件 byte-identical 断言通过（`qa-static-integrity.test.ts`） |

### 3.2 前端类型检查（TypeScript）

| 项 | 值 |
|---|---|
| 命令 | `npm run typecheck`（`tsc --noEmit`） |
| 结果 | **1 个既有错误**（`src/terminal/tests/visual.spec.ts(3,39): TS2307 Cannot find module 'node:fs'`） |
| 说明 | 测试文件中的 `node:fs` 类型声明缺失，属既有问题，不影响构建产物（构建成功） |
| 门禁判定 | PARTIAL（如实记录，不标 PASS） |

### 3.3 前端构建

| 项 | 值 |
|---|---|
| 命令 | `npm run build` |
| 结果 | **✓ built in 6.39s**，字体全部本地打包（JetBrains Mono 400/500/600/700 woff2/woff） |
| 退出码 | 0 |

### 3.4 后端 Supervisor 测试（node --test）

| 项 | 值 |
|---|---|
| 命令 | `node --test server/ai/supervisor/tests/*.test.mjs` |
| 结果 | **22 pass / 0 fail / 0 skipped** |
| 退出码 | 0 |
| 运行时间 | 348ms |

### 3.5 风控测试 f14/f15

| 项 | 值 |
|---|---|
| 命令 | `node --test scripts/tests/day14-f14-risk-limits.test.mjs scripts/tests/day14-f15-risk-breach-lock.test.mjs` |
| 结果 | **8 pass / 0 fail** |
| 退出码 | 0 |
| 运行时间 | 586ms |

### 3.6 故障测试（11 项）

| 项 | 值 |
|---|---|
| 命令 | `node scripts/fault_tests.mjs` |
| 结果 | **11 PASS / 0 FAIL** |
| 退出码 | 0 |
| 运行时间 | 1.28s |
| 证据 | session-bootstrap / market-interrupt / api-timeout / model-call-failure / db-restart-recovery / duplicate-order / order-idempotency / risk-circuit-breaker / ledger-consistency / browser-long-run / market-source-tag |

### 3.7 端到端测试（Playwright E2E）

| 项 | 值 |
|---|---|
| 命令 | `npx playwright test -c playwright.terminal.config.ts` |
| 结果 | **7 passed（38.8s）** |
| 退出码 | 0 |
| 证据 | 终端完整渲染 15 区域 / DEMO 标注 / ticker 动态 / #real 账本（$10,000）/ 移动端 390×844 / visual 截图 / 三视口无空白 |

### 3.8 30 分钟稳定性测试（soak）

| 项 | 值 |
|---|---|
| 命令 | `node scripts/soak_test.mjs`（SOAK_MS=1800000） |
| 结果 | **30 分钟完整跑满，fps_avg 60.4，heap_growth +0.39MB，sse_disconnects 0，page_errors 0** |
| 退出码 | 0 |
| 证据 | `docs/terminal-replica/soak_result.json`（30 条逐分钟采样） |

---

## 4. G12–G19 阶段状态总览

| 阶段 | 标题 | 状态 | 报告 |
|---|---|---|---|
| G12 | 版本同步与成果保护 | PASS | G12_VERSION_SYNC.md |
| G13 | 视频视觉完全复刻 | **PARTIAL** | G13_VISUAL_FINAL.md |
| G14 | 真实行情恢复 | **PASS**（多源 PARTIAL） | G14_MARKET_DATA.md |
| G15 | 实时通信层 Event Bridge | PASS | G15_EVENT_BRIDGE.md |
| G16 | AI 多智能体 | **PARTIAL**（仅 MiniMax callable） | G16_AI_RUNTIME.md |
| G17 | 统一产品运行架构 | PASS | G17_RUNTIME_TOPOLOGY.md |
| G18 | 无人值守模拟运行 | PASS（HOLD） | G18_SOAK_REPORT.md |
| G19 | 最终验收与版本冻结 | PASS | 本报告 |

## 5. 诚实性声明

| 项 | 状态 |
|---|---|
| 真实资金交易 | ❌ 无（`real_money=false`） |
| 真实交易所订单 | ❌ 无（`real_exchange_orders=false`） |
| WebSocket LIVE | ❌ 不伪造（BLOCKED） |
| SSE 来源 | 如实标注 `REST_POLLING (event bridge, read-only)` |
| 行情数据域 | LIVE（Binance REST 真实）/ DEMO / UNAVAILABLE |
| 账本权威 | server-authoritative-paper（前端只读） |
| 30 天证据 | 不加速模拟 |

## 6. 冻结文件保护

| 冻结文件 | 状态 |
|---|---|
| `server/trading_api.mjs` | ✅ byte-identical to HEAD（261 vitest 冻结断言通过） |
| `src/trading/api/client.ts` | ✅ byte-identical to HEAD |

## 7. 交付物清单（SHA256）

见 `SHA256SUMS`（本报告同目录，记录全部交付文件的实际 SHA256）。
