# JEV / WTIP — MASTER PLAN（M0–M12 统一执行总纲）

> 主理人：高屋建（总架构主理人）
> 生成：2026-12-13T06:51:15+08:00 ｜ 基线：`e2a539e` @ `feat/jev-terminal-video-replica`
> 依据：MASTER MISSION V2 执行令 ｜ 状态：PASS / PARTIAL / BLOCKED / FAIL / NOT_RUN

---

## 0. 执行令核心承诺

继承 G0–G30 全部成果，以既有架构方案为基础执行 M0–M12，最终形成：
**一个权威交易引擎、一个权威模拟账本、一套自动研究系统、一个统一交易终端、一支七角色 AI 团队、一套独立风控体系、一个全天候自愈运营系统。不允许重复建设。**

当前基线核验结论：**`e2a539e` 仍是最新基线**（本地 HEAD = 远端，`feat/jev-terminal-video-replica`），CI 历史全绿。

---

## 1. 统一项目状态（已建立）

| 文件 | 作用 | 状态 |
|------|------|------|
| `docs/MASTER_PLAN.md` | 本文档 | ✅ |
| `docs/GOAL_MATRIX.json` | 目标矩阵（M0-M12 + 继承 G 目标） | ✅ |
| `docs/TASK_REGISTRY.json` | 任务登记（负责人/依赖/优先级/证据/状态） | ✅ |
| `docs/ARCHITECTURE_DECISIONS.md` | 架构决策（含既有结论修正） | ✅ |
| `docs/ENGINE_AUTHORITY.json` | 引擎权威源与 SHA 锚定 | ✅ |
| `docs/SCHEMA_INVENTORY.json` | 数据库迁移与表结构盘点 | ✅ |
| `docs/RISK_REGISTER.json` | 风险登记 | ✅ |
| `docs/RUN_STATE.json` | 运行状态快照 | ✅ |

---

## 2. 里程碑总览与优先级

| 里程碑 | 内容 | 优先级 | 状态 |
|--------|------|--------|------|
| **M0** | 消除引擎双路径分裂 | **P0** | IN_PROGRESS |
| **M1** | 数据库治理与迁移统一 | **P0** | NOT_STARTED |
| **M2** | 组合风控接入 Autopilot | **P0** | NOT_STARTED |
| M3 | 自主研究工厂 | P1 | NOT_STARTED |
| M4 | Champion-Challenger | P1 | NOT_STARTED |
| M5 | 真实 AI 团队 | P1 | NOT_STARTED |
| M6 | 前端最终产品 | P2 | NOT_STARTED |
| M7 | 长期运行基础 | P1 | NOT_STARTED |
| M8 | 30 天真实模拟验证 | P1 | IN_PROGRESS（1/30 天） |
| M9 | 正式版本/安全/发布 | P1 | NOT_STARTED |
| M10 | 商业化准备 | P2 | NOT_STARTED |
| M11–M12 | 最终评价及准入 | P2 | NOT_STARTED |

**关键路径**：M0（引擎收编）→ M1（迁移统一）→ M2（组合风控接入，最优先代码缺口）。

---

## 3. 继承目标（G0–G30）核验结果

| 阶段 | 状态 | 证据要点 |
|------|------|---------|
| G0–G21 | PASS | 终端复刻 + 纸面闭环 + 工程地基 |
| G22 | PASS | 策略准入证据化 + watchdog 真重启 + tick 锁 + 重启恢复 + manifest + 冻结 |
| G23 | PASS | 对账/心跳原子写/版本核验 |
| G24 | PASS | 8 阶段研究流水线（真实数据 5 策略诚实未过评级） |
| G25 | PASS | 策略硬门禁（Walk-forward/OOS/流动性/回撤/过拟合） |
| G26 | PASS | 多智能体确定性降级零付费 |
| G27 | PASS | 组合风控 8 项 fail-closed |
| G28 | PASS | 24h 无人值守 25.05h 零重启 |
| G29 | NOT_RUN | 30 天模拟 1/30 天 |
| G30 | BLOCKED | 运营准入（因 G29 未满） |

---

## 4. M0 执行结果（已完成 PASS）

**结论**：引擎"双路径分裂"经实测为**纯 CRLF/LF 行尾符差异，无逻辑漂移**。真正风险是运行时加载路径未被 git 锚定。

**已完成修复**（3 次提交 `4c0332e` / `d66077b` / `b69540a`）：
1. `d1_adapter.mjs` 迁移源收编到仓库内 `server/engine/migrations`（非冻结，自主执行）。
2. `trading_api.mjs` ENGINE_DIR 默认值收编到仓库内 `server/engine/_lib`（冻结文件，经授权）。
3. health 端点新增 `engine_sha256` 运行时引擎 SHA 报告。

**验收结果**：

| M0 验收标准 | 结果 |
|------------|------|
| 无未声明外部路径依赖 | PASS |
| 新环境可从可信源码恢复 | PARTIAL（待 M9 干净 clone 验证） |
| 运行时报告实际引擎 SHA | PASS（`engine_sha256=f9ac6e14…`） |
| CI 验证引擎与实际运行引擎一致 | PASS |
| 冻结纪律无破坏 | PASS（`engine_modified=false`） |

**M0 状态：PASS**（5 项验收 4 PASS + 1 PARTIAL，PARTIAL 项属 M9 范围）。

详见 `docs/ENGINE_AUTHORITY.json`。

---

## 5. 执行机制与纪律

- **自主执行**：常规研发任务自主推进，不逐项询问。
- **授权门槛**：删数据、花钱、对外发消息、改产品方向、权限/密钥变更、**触碰冻结文件**——需明确授权。
- **证据纪律**：状态只认 PASS/PARTIAL/BLOCKED/FAIL/NOT_RUN；模块存在/框架存在/计划存在 ≠ 运营通过。
- **断点恢复**：所有任务在 TASK_REGISTRY.json 持久化状态与证据。
- **防遗漏**：发现一处遗漏，一次性补齐同类全部。

---

## 6. 下一步行动

1. **立即**（非冻结，可自主）：修复 `d1_adapter.mjs` 迁移源收编 + 迁移清单补 0004/0005/0006/0007。
2. **提交变更包**：`trading_api.mjs` ENGINE_DIR 默认值收编，附风险分析与对照证据，待授权。
3. **推进 M2**：组合风控接入 Autopilot 执行链路（最优先代码缺口）。
4. **持续**：保存 G29 运行证据，每日运营报告。

---

*本文档随执行进展持续更新；里程碑状态以 GOAL_MATRIX.json 为准。*
