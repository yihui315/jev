# JEV Research Factory · P0 最终交付报告（修复后版本）

> 更新日期：2026-11-18
> 分支：`feature/jev-research-factory`（本地提交，未 push / 未 merge / 未 deploy）
> 一句话结论：**三处统计门禁遗留缺陷已全部修复并通过独立验证；P0-1 验收 verdict 从 `PASS_WITH_RECORDED_DEFECTS` 升级为 `PASS_ALL_DEFECTS_FIXED`；AI 真实调用与系统任务注册仍因无授权保持 BLOCKED。没有找到盈利模型。**

---

## 一、P0 状态总账（修复后）

| 项 | 状态 | 硬证据 |
|---|---|---|
| P0-1 统计门禁验收 | **PASS_ALL_DEFECTS_FIXED** | 五样本全对 + 核心审计全过 + 独立数学验证 11/11 + 三缺陷修复验证 |
| 三处历史缺陷 | **全部 FIXED** | G4 对称 / PBO 正式 CSCV / DSR 实现，修复前证据已备份 |
| P0-2 真实 Provider | **PARTIAL（接线就绪/未实证）** | 凭据存在可解密；双闸门 PASS；真实 live_call 未授权 |
| P0-3 Windows 24h 守护 | **BLOCKED_AWAITING_AUTH（代码就绪）** | daemon.py 自检 PASS、AST 确认无注册调用；未注册系统任务 |
| P0-4 端到端（AI=0版） | **PARTIAL** | 修复后仍 NO_SURVIVOR 8/8；AI 假设环节未接真实推理 |
| P0-5 最终交付 | 本文件 + 全套回归 | 6 项测试 exit=0；本地提交 |

---

## 二、三处统计缺陷修复（核心工作）

### 2.1 修复前证据已固化（`reports/pre_fix_evidence/`）
- `research_report_BEFORE_gate_fixes.json` SHA `eee9c5ce…`
- `gate_acceptance_BEFORE_gate_fixes.json` SHA `60818fbe…`
- `pipeline_BEFORE_gate_fixes.py` SHA `554732a1…`

### 2.2 逐项修复（不改冻结引擎、不降门槛）

**① G4 真假比较不对称 → FIXED**
- 原缺陷：真实取"训练最优参数的 OOS 净"，假数据取"网格 OOS 最大值"，抬高假基准 → p 偏大 → 假阴性。
- 修复：抽取共享原语 `_train_select_oos_net()`，真实与每条置换假数据都走同一"训练选参→OOS 评估"流程；结果带 `selection_symmetry=FIXED` 与 `fake_oos_net_mean`。
- 门槛 `GATE4_P_MAX_1Y/2Y` 未变。

**② PBO 单一 split 简化 → FIXED**
- 原缺陷：`pipeline.pbo()` 用单一 72/28 切分。对照验证：旧算法在参数敏感样本上给出 PBO=0.0，**严重低估过拟合**；正式 CSCV 给 PBO=0.93。
- 修复：`pbo()` 默认 `use_cscv=True`，调用 `cscv_dsr.pbo_cscv`（C(8,4)=70 划分，IS 选 top-K 看 OOS 排名）。保留 `use_cscv=False` 回退旧算法供对照。
- 门槛 `PBO_MAX=0.50` 未变。

**③ DSR 声明未实现 → FIXED**
- 原缺陷：`pipeline.py` 顶部注释声明 DSR，但无实现。
- 修复：新增 `finalize_metrics()` 正式计算 Deflated Sharpe Ratio（观测最大 Sharpe 减去多重试验预期最大 SR0，含偏度/峰度修正），并在 `run_pilot` 最终判定中接入。
- 新增约束 `DSR_MIN=0.95`（收紧，不放宽任何既有门槛）。

### 2.3 独立验证（不用项目自检自证）
- `gates/verify_cscv_dsr_math.py`：11 项 known-answer 测试全 PASS——正态分位数、Sharpe 手算、CSCV 强优势 PBO→0 / 无选择效应→0.44 / splits=70、DSR 方向性。
- 修复验证脚本：所有既有阈值未变、G4 对称字段、PBO=CSCV、DSR 接入均 PASS。
- 方法学纠错（如实）：初次用 `top_k_fraction=0.5` + 周期函数测 PBO 得到反直觉值，经对照手写参考实现确认**是测试设计错误非实现 bug**——K 必须取 1/N、identical 必须用真随机。已固化到验证脚本注释。

---

## 三、全套回归（修复后，全部 exit=0）

| 测试 | 命令 | 结果 |
|---|---|---|
| R1 干净重建自检 | `run_r1_selfcheck.py` | exit=0, R1_PASS |
| 五样本验收 | `gates/gate_acceptance.py` | exit=0, PASS_ALL_DEFECTS_FIXED |
| CSCV/DSR 数学验证 | `gates/verify_cscv_dsr_math.py` | exit=0, 11/11 |
| 守护静态自检 | `supervisor/daemon.py --selfcheck` | exit=0, PASS |
| 门禁修复验证 | 修复验证脚本 | exit=0, 全部 PASS |
| Provider 零成本验证 | 适配层双闸门脚本 | exit=0, 零调用 |
| 完整 Pilot | `run_pilot.py --perm 1000 --wf-folds 3` | NO_SURVIVOR, 8/8, AI=0 |

---

## 四、P0-2 Provider（未变，保持 BLOCKED）

- DPAPI store `D:\jev\runtime\jcc-v1.3\providers` 中 minimax `configured=true, last4=PZow`，可解密；未输出明文、未重新索取、未复制入库。
- `ai_researcher.py` 经统一 ProviderRegistry，AI 只输出结构化假设（禁代码/下单/改门槛），真实调用双闸门（默认关 + BudgetGuard）。
- health 探测 `DISCOVERY_UNSUPPORTED`（无模型列表接口）——能否真实生成必须靠 live_call 实证。**无新成本授权，不发起付费请求。**

---

## 五、P0-3 持久化守护（代码就绪，未注册）

- `supervisor/daemon.py`：单实例锁去重、Kill Switch、checkpoint 恢复、有限重试熔断、北京时间 08:00 日报、append-only 日志；自检 PASS；AST 静态确认无系统任务注册调用。
- `supervisor/TASK_SCHEDULER_SETUP.md`：配置草案 + 命令模板（**仅供审阅，授权前禁止执行**）。
- 五项无人值守验证（关 WorkBuddy / 重启恢复 / 网络恢复 / 去重 / 08:00 日报）当前全部 **BLOCKED / 无证据**，不得用代码就绪替代。

---

## 六、证据锚点（SHA256 前24位）

| 文件 | SHA256(前24) |
|---|---|
| reports/gate_acceptance.json（修复后） | 1cbf315b9db38b81ac696745 |
| reports/research_report.json（修复后） | 6ff971d9b9fbc120a08e27f2 |
| reports/pre_fix_evidence/gate_acceptance_BEFORE.json | 60818fbe7bd2842537025cf8 |
| reports/pre_fix_evidence/research_report_BEFORE.json | eee9c5cea965e5ddc646bfb6 |
| reports/pre_fix_evidence/pipeline_BEFORE.py | 554732a1c98514f84a48 |

---

## 七、安全与合规声明
- 真实资金开关未触碰；本子系统零实盘引用；研究 Agent 无实盘权限。
- 冻结引擎 SHA `0a7288ec…` 每次导入强制校验，未改动。
- 密钥未明文输出/未复制入库/未重新索取。
- Git 纪律：仅本地提交；**未 push / 未 merge / 未 deploy**。
- `NO_SURVIVOR` 是合法研究结果；未降门槛凑存活。

## 八、剩余授权事项（未授权一律不做）
1. 真实 MiniMax live_call（P0-2 实证）——需明确成本授权。
2. Windows Task Scheduler 注册（P0-3 五项无人值守验证）——需明确系统任务授权。
