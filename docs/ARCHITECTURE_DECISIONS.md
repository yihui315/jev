# JEV / WTIP — 架构决策记录（ARCHITECTURE_DECISIONS）

> 主理人：高屋建（总架构主理人）
> 生成：2026-12-13T06:51:15+08:00 ｜ 基线：`e2a539e` @ `feat/jev-terminal-video-replica`
> 本文档是 `docs/JEV_WTIP_ARCHITECTURE_PLAN.md` §11 的**延续与修正**，记录 MASTER MISSION V2 执行时核实后的显式裁决。

---

## AD-1 引擎双路径分裂的真相（修正既有结论）

**既有结论（架构方案 §11.1）**：外部 worktree 是运行时权威，本地副本已漂移（`paper-server` `01267efd` vs `f9ac6e14`）。

**本次实测修正**：

| 维度 | 结论 |
|------|------|
| 代码内容 | 本地 `server/engine/_lib` 与外部 worktree `functions/_lib` 共 10 个文件，**去 CRLF 归一化后 SHA256 全部一致** |
| 差异本质 | 纯行尾符：本地 LF（符合 `.gitattributes eol=lf`），外部 CRLF |
| 业务/风控/定点/幂等/账本/鉴权 | **无任何实质差异** |
| 唯一实质缺口 | 外部 worktree **缺 `schema-version.mjs`**（G23 新增，本地独有） |

**裁决**：不存在"逻辑漂移"，存在的是**"运行时加载路径未被 git 锚定"的治理风险**。真正的修复不是"合并两套代码"，而是**把默认加载路径收编到仓库内**（`server/engine/_lib` 与 `server/engine/migrations` + `server/ai/migrations`），使运行时引擎与 CI 验证引擎、git 版本控制三者一致。

**权威源唯一化**：`apps/command_center_3d/server/engine/_lib/`（git 跟踪，LF）为 canonical engine。

---

## AD-2 EXPECTED_SCHEMA_VERSION 语义（维持 =3，修正注释）

- `EXPECTED_SCHEMA_VERSION = 3` **数值正确**：实际库 `schema_migrations` 3 行（0001/0002/0003）。
- **注释误导**："与 migrations/ 下迁移文件数一致"——目录实际有 5 个文件。
- **裁决**：语义应改为"与**已应用的迁移数**一致"。0004–0007 尚未应用；一旦应用，必须同步提升此值，否则 `verifySchemaVersion` fail-closed。

---

## AD-3 0003 丢失 CHECK 约束（历史结论纠正）

- data-engineer 历史记录"F4 0003 丢 CHECK 约束"。
- **本次实测**：`paper_orders` 表建表 SQL 中 `CHECK(side IN ('BUY','SELL'))` 与 `CHECK(order_type IN ('MARKET','LIMIT'))` **均完整存在**。
- **裁决**：该风险项标记为 **RESOLVED_AS_FALSE_POSITIVE**，不做无谓的前向迁移补约束。

---

## AD-4 迁移源分裂（修复方向确定）

**根因**：`d1_adapter.mjs:19-26` 的 `MIGRATIONS` 数组硬编码外部 worktree 路径，且**只列 0001-0003**（漏 0004/0005）；`server/ai/migrations` 的 0006/0007 完全未接入。

**裁决**：
1. 迁移 runner 改为**依序应用**：`server/engine/migrations`（0001-0005）→ `server/ai/migrations`（0006-0007），全部 resolve 到仓库内。
2. 保留 `JCC_NR_TRUSTED` / `JCC_ENGINE_DIR` 环境变量作为显式覆盖点（不删除，向后兼容）。
3. 应用 0004-0007 前：一致性备份 → 副本验证 → 迁移演练 → 数据对账 → 重放验证 → 发布候选，**不在 30 天运行账本上直接试验**。
4. research 数据独立到单独 research 数据库，不与交易账本混用。

---

## AD-5 冻结边界与授权门槛

- 冻结文件：`trading_api.mjs`、`src/trading/api/client.ts`、`server/engine/_lib/*`、`server/engine/migrations/*`。
- **改默认路径会触碰 `trading_api.mjs` 与 `d1_adapter.mjs`**——`d1_adapter.mjs` 不在冻结清单内（可直接改），但 `trading_api.mjs` **在冻结清单内**。
- **裁决**：M0 切换方案分两步：
  1. **先改 `d1_adapter.mjs`**（非冻结）迁移源收编到仓库内，风险低、可立即做。
  2. **`trading_api.mjs` 的 ENGINE_DIR 默认值改动**属于冻结文件变更，需先提交完整变更包 + 风险分析 + 对照证据，**等待授权**后方可改。授权前用 `JCC_ENGINE_DIR` 环境变量在启动时显式指向仓库内路径作为过渡。

---

## AD-6 组合风控接入（最优先代码缺口，确认）

- G27 `portfolio-risk.mjs` 是纯函数（20 PASS），**未接入 autopilot 执行链路**。
- **裁决**：M2 是"代码可做、不依赖真实时间"的最大集成缺口，优先级最高。接入后必须**真实测试每种风险拒绝阻止订单进入撮合**，不得仅凭纯函数单测宣称整条交易路径通过。

---

## AD-7 证据与哈希的语义边界（防自证绿）

- 文件 SHA256 正确 ≠ 文件内结论真实有效。验证清单必须校验：证据内容、签发权限、代码哈希、数据版本、指标、有效期。
- AI 研究角色**不得自行签发准入结论**；risk-gate / strategy-gate / 冻结引擎是确定性硬门禁。

---

## 决策索引

| 编号 | 主题 | 结论 |
|------|------|------|
| AD-1 | 引擎双路径 | 无逻辑漂移，收编默认路径到仓库内 |
| AD-2 | SCHEMA_VERSION | =3 正确，改注释语义 |
| AD-3 | 0003 CHECK 约束 | 误报，约束完整存在 |
| AD-4 | 迁移源 | 收编到仓库内，research 独立库 |
| AD-5 | 冻结边界 | d1_adapter 可改，trading_api 需授权 |
| AD-6 | 组合风控 | M2 最优先，需真实链路测试 |
| AD-7 | 证据语义 | SHA 正确≠结论真实，硬门禁裁决 |
