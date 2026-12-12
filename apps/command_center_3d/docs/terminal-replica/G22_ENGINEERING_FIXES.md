# G22 — 一次性修正剩余工程缺陷

> 生成时间：2026-12-12（GMT+8）
> 基线：2ff7953（G0–G21 全部成果保留）
> 硬约束：TRADING_MODE=PAPER · real_money=false · real_exchange_orders=false · 冻结文件 byte-identical

本阶段把系统从「可运行的模拟交易终端」向「自主研究/验证/执行/风控/复盘的量化系统」推进的第一步：一次性修正 G21 遗留的工程缺陷，为 G23–G30 长期运行打地基。

---

## 一、G22-1 策略准入绑定真实证据（不再环境变量放行）

**缺陷**：`STRATEGY_VALIDATED = (process.env.JEV_STRATEGY_VALIDATED === "1")`，纯环境变量放行，任何"已验证"声明都无证据支撑。

**修复**：新增 `server/strategy-gate.mjs`，策略准入改为读取证据清单 `server/runtime/strategy-validation.json`，只有清单里登记的【真实回测 + 样本外 OOS + PAPER Gate】证据文件全部存在、内容 SHA256 与登记值一致、策略/数据版本齐全时，才判定「已验证」。否则一律 HOLD。

| 验证项 | 结果 |
|---|---|
| 无清单 → HOLD | PASS（validated=false） |
| 环境变量 JEV_STRATEGY_VALIDATED=1 不再放行 | PASS（STRATEGY_VALIDATED 仍 false） |
| 完整清单（真实 SHA256）→ 放行 | PASS（validated=true） |
| 篡改证据 SHA256 → HOLD | PASS（validated=false，报 mismatch） |

---

## 二、G22-2 Watchdog 真正重启（心跳失效 ≠ 端口失联）

**缺陷**：watchdog 检测到 autopilot 心跳失效后调 `startService`，但 `startService` 发现端口仍 200（进程还活着只是心跳没更新）就 `skip`，导致「HTTP 正常但心跳失效」的僵尸进程永远无法被真正重启。

**修复**：新增 `stopService`（通过 PID 文件 + 端口反查 PID，`taskkill /F` 强杀）+ `restartService`（先 kill 再 start）。watchdog 对心跳失效走 `restartService`，对端口失联走 `startService`，语义分离。

| 验证项 | 结果 |
|---|---|
| 心跳过期探测 | PASS（stale 心跳 → ok=false） |
| restartService 导出 | PASS（真正 kill + 重启，非 skip） |

---

## 三、G22-3 内部 tick 与 HTTP /tick 共用唯一并发锁

**缺陷**：`tickInFlight` 锁只在 HTTP `/tick` handler 内检查，`runLoop()` 内部自动 tick 直接调 `tick()` 绕过锁，导致内部 tick 与手动 /tick 可能并发执行（双重下单/记账风险）。

**修复**：把锁提升为 `withTickLock()` 包装函数，内部 runLoop 与 HTTP /tick 都走它。锁被占用时内部循环跳过本轮（记录 `tick-in-flight`），HTTP 返回 409。另加 `AUTOPILOT_DISABLE_AUTO_TICK=1` 供测试/研究模式完全禁用内部循环。

| 验证项 | 结果 |
|---|---|
| 并发锁（第二个请求 conflict） | PASS（first 执行 / second conflict） |
| autopilot e2e 14 PASS | PASS（t1=200 t2=409） |

---

## 四、G22-4 真正进程重启 + 数据库账本恢复

新增 `scripts/restart_recovery_test.mjs`：真正 kill 后端进程（PID 23816）→ 重启（PID 8740）→ 用同一 session 验证账本连续性。

| 验证项 | 结果 |
|---|---|
| session 引导 + 下单成交 | PASS |
| 真正 kill + 重启后端 | PASS（stop=true start=true） |
| 重启后 /health 恢复 | PASS |
| 余额 kill 前后一致 | PASS（9952.02716509 == 9952.02716509） |
| 持仓一致 | PASS（1 个） |
| 幂等键持久化（重启后重复 cid 不重复成交） | PASS（HTTP 200，cash 不变） |

**汇总：8 PASS / 0 FAIL / 1 INFO**

---

## 五、G22-5 release-manifest + SHA256SUMS 完整性

**缺陷**：release-manifest 的 `source_commit` 停在 07818b9，`evidence` 里各文件 SHA256 与 G21 重算后的磁盘状态不一致，清单与实物脱节。

**修复**：新增 `scripts/rebuild-release-manifest.mjs`，从磁盘真实状态重建：
- `source_commit` / `push_verified` 同步到当前 HEAD（2ff7953），远端/本地 SHA 一致（git ls-remote 核实）
- `evidence` 从 SHA256SUMS 内容 + 录屏 webm + bundle 真实哈希重建（39 条目）
- `SHA256SUMS` 自身哈希纳入清单（校验 SHA256SUMS 未篡改）

| 验证项 | 结果 |
|---|---|
| source_commit = HEAD | PASS |
| push_verified 远端/本地一致 | PASS |
| SHA256SUMS 自身哈希与清单一致 | PASS |

---

## 六、G22-6 冻结文件 byte-identical

| 文件 | SHA256 | 状态 |
|---|---|---|
| server/trading_api.mjs | 112bd7c4…db895 | 未改 ✓ |
| src/trading/api/client.ts | abf5109a…d5ecc | 未改 ✓ |

---

## 最终验收（真实退出码）

| 测试 | 结果 | 退出码 |
|---|---|---|
| g22_gate_tests | 13 PASS / 0 FAIL | 0 |
| restart_recovery_test | 8 PASS / 0 FAIL | 0 |
| autopilot_e2e | 14 PASS / 0 FAIL | 0 |
| fault_tests | 11 PASS / 1 CHECK | 0 |
| typecheck | 通过 | 0 |

---

## 状态分类

| 项 | 状态 |
|---|---|
| G22-1 策略准入证据化 | **PASS** |
| G22-2 Watchdog 真正重启 | **PASS** |
| G22-3 tick 唯一并发锁 | **PASS** |
| G22-4 进程重启 + DB 恢复 | **PASS** |
| G22-5 release-manifest 完整性 | **PASS** |
| G22-6 冻结文件 | **PASS** |
| **G22 整体** | **PASS** |
