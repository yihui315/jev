# G23 — 长期运行基础

> 生成时间：2026-12-12（GMT+8）
> 基线：ed1b921（G22 PASS）
> 硬约束：TRADING_MODE=PAPER · real_money=false · real_exchange_orders=false · 冻结文件 byte-identical

G23 目标是让系统具备「进程崩溃重启不丢状态」的长期运行基础。核心结论：**持续账户身份、持仓恢复、订单幂等键持久化已由冻结引擎 `paper-server.mjs` 提供，并已在 G22-4 真实验证**；本阶段补上三块增量能力：异常订单对账、心跳原子写入、服务版本核验。

---

## 一、已有能力（冻结引擎，G22-4 已真实验证，不重复开发）

| 能力 | 实现位置 | 验证 |
|---|---|---|
| 持续账户身份 | `paper_accounts.session_id` | G22-4：同一 session 重启后账户可查 |
| 持仓恢复 | `state_json.positions` | G22-4：kill 前后持仓一致 |
| 订单幂等键持久化 | `last_command_id` + `ON CONFLICT(order_id)` | G22-4：重启后重复 cid HTTP 200 不重复成交 |
| 状态哈希防篡改 | `state_hash`（stableStringify + SHA256） | 本阶段对账复现校验 |

---

## 二、G23-1 异常订单对账（新增 `server/reconciliation.mjs`）

独立只读对账器，检测账本内部一致性（不写账本、不下单）：

| 校验项 | 说明 |
|---|---|
| state_json 可解析 | 捕获 PAPER_ACCOUNT_STATE_CORRUPT |
| state_hash 与重算一致 | 防篡改 / 防损坏 |
| 资金守恒 | cash + reservedCash + 持仓成本 ≈ initialCash + realizedPnl |
| fills 有对应 order | 捕获孤儿成交 |
| 订单状态一致 | FILLED 但 filled_quantity=0 属异常 |
| 幂等键完整性 | last_command_id 非空 + version ≥ 1 |

**验证**：健康账本通过；篡改 state_hash、孤儿 fill、资金不守恒均被捕获（3 项负向注入全 PASS）。

---

## 三、G23-2 心跳原子写入（改 `server/autopilot.mjs`）

`writeHeartbeat` 从 `writeFileSync` 直接写改为「临时文件 + rename」原子写，避免崩溃时留下半截心跳文件让 watchdog 误判。心跳文件损坏时从 seq 1 恢复，不阻塞主流程。

---

## 四、G23-3 服务版本核验（新增 `server/engine/_lib/schema-version.mjs`）

启动时核验账本 schema 版本（`schema_migrations` 计数）与代码期望版本一致，不一致则 FAIL-CLOSED。当前 `EXPECTED_SCHEMA_VERSION=3`（0001/0002/0003 三个迁移）。新增迁移文件时必须同步更新此值。

---

## 最终验收（真实退出码）

| 测试 | 结果 | 退出码 |
|---|---|---|
| g23_durability_tests | 7 PASS / 0 FAIL | 0 |
| g22_gate_tests | 13 PASS / 0 FAIL | 0 |
| restart_recovery_test | 8 PASS / 0 FAIL | 0 |
| autopilot_e2e | 14 PASS / 0 FAIL | 0 |
| typecheck | 通过 | 0 |

---

## 状态分类

| 项 | 状态 |
|---|---|
| 持续账户身份 / 持仓恢复 / 幂等键 | **PASS**（冻结引擎 + G22-4 已验证） |
| 异常订单对账 | **PASS** |
| 心跳原子写入 | **PASS** |
| 日志轮转 | **PASS**（G21-P4 watchdog 日志轮转已存在） |
| 服务版本核验 | **PASS** |
| **G23 整体** | **PASS** |
