# 独立验收记录（fresh eyes，非 team-lead 自证）

> 目的：JCC 契约要求 Phase GO 必须有独立验收，team-lead 不得自证绿。
> 本文件按各 verifier 的 JCC 7 段 handoff 原文归档，保留 owner 与 DECISION，
> 不做"平均化"，不删 blocker，不把 UNVERIFIED 改写成 VERIFIED。
> 重建版本：`0f84508`（P0-4 修复）→ `96a4373`（两处 MEDIUM 闭环）。

---

## 一、第一轮独立验收（对象 commit `0f84508`）

### 1.1 统计验收员 `stat-verifier-fresh`（general-purpose，fresh eyes）

| 项 | 判定 |
|---|---|
| G4 真假对称性 | VERIFIED — 对照冻结副本逐行确认真假走同一 `_train_select_oos_net()` |
| PBO 正式 CSCV | VERIFIED — C(8,4)=70 划分，`use_cscv=False` 仅 legacy 对照 |
| DSR 实现 + verdict 接入 | VERIFIED — `run_pilot.py:116-124` 进入最终裁决 |
| 门槛零放宽 | VERIFIED — 8 个既有常量与冻结副本逐行一致，仅新增更严 `DSR_MIN=0.95` |
| 独立数学复核 | VERIFIED — 自写参考实现（不复用仓库公式）数值 <1e-9 一致、方向全对 |

- **DECISION：GO**
- 三脚本实跑 exit 0：`verify_cscv_dsr_math.py` 11/11、`gate_acceptance.py` = `PASS_ALL_DEFECTS_FIXED`、`verify_gate_fixes.py` 全 PASS。
- 附 MEDIUM（非 blocker）：生产 DSR 未喂实际矩 → 对厚尾策略偏松。owner: team-lead / metric2。
- 附 LOW：CSCV 逐 bar 收益为交易级分摊近似；五样本为 SYNTHETIC。

### 1.2 安全审计员 `sec-verifier-fresh`（general-purpose，fresh eyes）

| 项 | 判定 |
|---|---|
| 无明文密钥 | VERIFIED — 46 文本文件全扫，174 长 token 命中逐条审阅无密钥；last4=PZow 为脱敏输出 |
| 零实盘路径 | VERIFIED — `real_money/place_order/ccxt/...` 全局无匹配；终态 `PAPER_CANDIDATE` |
| 无系统任务自动注册 | VERIFIED — AST 枚举 120 calls / 0 forbidden；7 处注册词均在 docstring/断言常量，非调用实参 |
| AI 边界 | VERIFIED — 无自造 HTTP 客户端；`jcc_core` 逐字节一致 `b15eaa9b4258aa6a…`；冻结引擎 `0a7288ec…` 匹配 |
| 证据文件 SHA | VERIFIED — 6 文件全部与文档声明一致 |

- **DECISION：GO WITH CONDITIONS**
- 附 MEDIUM（非 blocker）：max_tokens 调用方可控但费用固定 $0.01 记账 → 预算闸门可被超大预算绕过。
- 附 LOW：ZIP 打包清单须含 vendor/data，否则开箱无法运行。

---

## 二、MEDIUM 闭环（commit `96a4373`）

两名 verifier 各自提出一个 MEDIUM，工程师 `gate-hardening-eng` 按 team-lead 精确 spec 修复，
均为"只收紧不放宽"，再由**原提出者**闭环复核（带问题精确定义的上下文，非 fresh 重审）。

### 2.1 统计侧闭环 — `stat-verifier-fresh`

- **DECISION：GO**
- 矩定义与 Lo(2002)/Bailey 公式严格一致：自写参考实现对照，`_return_moments` 26 组 err=0、DSR 36 组 err=0。
- 生产路径实测注入：monkey-patch 捕获 `deflated_sharpe_ratio` 恰好调用 1 次，传入 `skew=-10.196860 / kurt=175.090504`（非默认 0/3），审计字段与实传值逐位一致。
- 是否构成"放宽"的裁决：**NOT 放宽，是恢复 DSR 正确定义**。默认正态矩本身就是错误近似；`DSR_MIN=0.95`、DSR 函数本体、den2 公式、8 个既有门槛常量全部未改。当前真实最优策略极端负偏厚尾，den2 从正态基准 1.22 放大到 13.15（10.8×），DSR 被强烈压低 → 当前数据方向更严。
- 4 脚本实跑 exit 0：`verify_gate_fixes.py`、`gate_acceptance.py`、`verify_cscv_dsr_math.py`、`run_pilot.py --perm 1000 --wf-folds 3`（`NO_SURVIVOR`）。
- 残留 LOW（非阻塞）：最优策略逐 bar 矩极极端（skew≈-10、kurt≈175），源于分摊近似，方向过度惩罚（更严）；当前 8/8 全在 G1 淘汰，DSR 路径在真实 pilot 中未被触发，仅由直接调 `finalize_metrics` 验证。

### 2.2 安全侧闭环 — `sec-verifier-fresh`

- **DECISION：GO WITH CONDITIONS**（两项条件均非阻塞）
- 只读 stub 验证 7/7：`max_tokens=999999` → 实传 4096、`clamped=True`、est=0.08；512/2048/4096 → est 0.01/0.04/0.08 严格递增；默认零调用、`BLOCKED_*`、FROZEN_TOUCHLIST、解析助手全未改。
- 回归无破坏：`jcc_core` 整树 `git diff` 空、sha `b15eaa9b…`；daemon AST 120 calls / 0 forbidden。
- team-lead 提出的疑点裁决：`allow` 用缩放 est（0.08）、`consume` 仍记 0.01 的不一致 → **LOW 非阻塞**，不构成新安全/审计缺陷。理由：原 MEDIUM 核心（超大预算绕过闸门）已由 clamp + est 缩放 + allow 用 est 三重收紧封死；allow 比 consume 严，方向保守，不存在新超支路径。属可观测性瑕疵（下游按 `ai_real_cost_usd` 聚合会低估成本），列为后续 polish。
- 条件①：记账不一致登记为后续 polish（不阻塞 ZIP）。
- 条件②：team-lead 重跑 `verify_ai_researcher_offline.py` 确认 11/11 —— **已满足**（team-lead 独立重跑 exit 0 / 11/11，证据 SHA `620400f4…` 稳定）。

---

## 三、team-lead 独立复核（不替代 verifier，仅交叉验证）

- 我独立重跑全部 8 项，exit 全 0：`verify_ai_researcher_offline.py` 11/11、`verify_ai_zero_call.py` 零花费、`verify_gate_fixes.py` 全 PASS、`verify_cscv_dsr_math.py` 11/11、`gate_acceptance.py` `PASS_ALL_DEFECTS_FIXED`、`run_r1_selfcheck.py` PASS、`daemon.py --selfcheck` PASS、`run_pilot.py --perm 1000 --wf-folds 3` `NO_SURVIVOR`。
- 我核对 `96a4373` 的完整 git diff：仅 `ai_researcher.py` + `gates/pipeline.py` 两个文件，49 insertions / 4 deletions，无断言/门槛/冻结引擎删除。

---

## 四、状态边界（禁止误解）

- 两份 DECISION（GO / GO WITH CONDITIONS）**仅限代码与门禁层面**。它们不覆盖 P0-3 无人值守、不覆盖 P0-4 线上假设产出。
- `NO_SURVIVOR` 与矩修复无关（8 实验均止步 G1），也未降门槛凑存活。
- "离线 11/11 PASS" ≠ 线上假设已产出；`ai_hypothesis_e2e.json` 的 `text_len=0 / E2E_AI_HYPOTHESIS_FAIL` 是真实失败记录。
- Phase GO 综合裁决见 `P0_FINAL_DELIVERY.md`；本文件只归档各 role 的结论与出处。
