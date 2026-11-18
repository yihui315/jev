# JEV Research Factory · P0 最终交付报告（独立验收闭环版）

> 更新日期：2026-11-19 · HEAD `96a4373`
> 分支：`feature/jev-research-factory`（本地提交，未 push / 未 merge / 未 deploy）
> 一句话结论：**三处统计缺陷 + 两处 MEDIUM（DSR 实际矩、max_tokens 费用脱钩）全部闭环，均由原提出 verifier 独立复核通过（统计 GO / 安全 GO WITH CONDITIONS）；P0-1 = `PASS_ALL_DEFECTS_FIXED`；P0-2 真实调用 PASS；P0-4 离线 11/11 PASS、线上未复验；P0-3 系统任务注册被环境安全阻断，五项无人值守仍 BLOCKED。没有找到盈利模型。**
> 证据出处与 owner 保留在 `reports/INDEPENDENT_VERIFICATION.md`（team-lead 不自证绿）。

---

## 一、P0 状态总账（修复后）

| 项 | 状态 | 硬证据 |
|---|---|---|
| P0-1 统计门禁验收 | **PASS_ALL_DEFECTS_FIXED** | 五样本全对 + 核心审计全过 + 独立数学验证 11/11 + 三缺陷修复验证；独立复核 DECISION=GO |
| 三处历史缺陷 | **全部 FIXED** | G4 对称 / PBO 正式 CSCV / DSR 实现，修复前证据已备份 |
| 两处 MEDIUM 闭环 | **全部 FIXED（独立复核）** | DSR 喂实际矩（统计复核 GO）、max_tokens 费用脱钩（安全复核 GO WITH CONDITIONS 且两项条件非阻塞），见 `INDEPENDENT_VERIFICATION.md` |
| 独立验收 | **统计 GO / 安全 GO WITH CONDITIONS** | 两名 fresh-eyes verifier 各自 7 段 handoff，owner 与 blocker 保留，未平均化 |
| daemon 机制级实测 | **9/9 PASS（机制级）** | 单实例去重 / Kill Switch 优雅退出 / 重试熔断 / checkpoint 幂等 / 日报触发逻辑；非系统级，三项仍 BLOCKED |
| 记账一致性 LOW polish | **FIXED** | `consume` 记缩放 est 与 `allow` 同口径，`cost_basis=ESTIMATED_NOT_METERED` |
| NO_SURVIVOR 成因诊断 | **完成（只读分析）** | `gates/diagnose_no_survivor.py`：8/8 全 G1；6 训练净≤0、8 高原不足、2 少数交易异常；训练段两币熊市 |
| P0-2 真实 Provider | **PASS** | 1 次真实 MiniMax M3 调用：`model_returned=MiniMax-M3`、`text_len=14`、探针标记命中、228 tokens；`reports/provider_real_call.json` |
| P0-3 Windows 24h 守护 | **BLOCKED_BY_ENV_SECURITY（代码就绪）** | daemon 自检 PASS、前台单轮 exit=0；注册被 Medium integrity + `schtasks.exe` 黑名单阻断，`TASK_NOT_REGISTERED` |
| P0-4 端到端 | **PARTIAL（AI 假设线上未复验）** | AI=0 版仍 `NO_SURVIVOR` 8/8；P0-2 真实调用 PASS；假设正文空根因已修复且离线 11/11 PASS，但按"不再扩大付费调用"未做线上复验 |
| P0-5 最终交付 | 本文件 + 全套回归 | 8 项测试 exit=0，全部脚本已入库可从 ZIP 复现；本地提交；未 push / 未 merge / 未 deploy |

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

### 2.4 独立验收发现的两处 MEDIUM → 已闭环（HEAD `96a4373`）
| 缺陷 | 提出者 | 修复 | 闭环复核 |
|---|---|---|---|
| 生产 DSR 未喂实际矩（厚尾策略偏松） | 统计验证员 | `pipeline.py` 新增 `_return_moments()`，用最优策略逐 bar 收益估 skew/kurt 传入 DSR；新增审计字段 | **stat-verifier GO**：矩定义与 Lo-2002 一致、生产实传 skew=-10.20/kurt=175.09 非默认、未放宽门槛、当前方向更严 |
| max_tokens 费用记账脱钩（超大预算绕过闸门） | 安全验证员 | `ai_researcher.py` 设 `MAX_TOKENS_HARD_CAP=4096`、est_cost 随预算线性缩放、记录 clamp | **sec-verifier GO WITH CONDITIONS**：stub 实证 999999→4096/est=0.08、单调性成立、零调用未破；两项条件均非阻塞 |

- **只收紧不放宽**：`DSR_MIN`、8 个既有门槛、`deflated_sharpe_ratio` 函数本体、FROZEN_TOUCHLIST、冻结引擎 SHA 全部未改；无断言删除。
- 完整 handoff 与 owner 出处见 `reports/INDEPENDENT_VERIFICATION.md`。

---

## 三、全套回归（修复后，全部 exit=0）

| 测试 | 命令 | 结果 |
|---|---|---|
| R1 干净重建自检 | `run_r1_selfcheck.py` | exit=0, R1_PASS |
| 五样本验收 | `gates/gate_acceptance.py` | exit=0, PASS_ALL_DEFECTS_FIXED |
| CSCV/DSR 数学验证 | `gates/verify_cscv_dsr_math.py` | exit=0, 11/11 |
| 守护静态自检 | `supervisor/daemon.py --selfcheck` | exit=0, PASS |
| 门禁修复验证 | `gates/verify_gate_fixes.py` | exit=0, 全部 PASS |
| Provider 零调用闸门 | `gates/verify_ai_zero_call.py` | exit=0, 零调用零花费 |
| AI 修复离线验证 | `gates/verify_ai_researcher_offline.py` | exit=0, 11/11 PASS, 零付费调用 |
| daemon 机制实测 | `gates/verify_daemon_mechanisms.py` | exit=0, 9/9 PASS, 隔离临时目录/零付费/零系统任务 |
| 完整 Pilot | `run_pilot.py --perm 1000 --wf-folds 3` | NO_SURVIVOR, 8/8, AI=0 |

---

## 四、P0-2 Provider（真实调用 PASS）

- DPAPI store `D:\jev\runtime\jcc-v1.3\providers` 中 minimax `configured=true, last4=PZow`，可解密；未输出明文、未重新索取、未复制入库。
- 用户授权"全部授权"后发起 **1 次**真实调用：`model_returned=MiniMax-M3`（非 MOCK）、探针标记准确返回、`text_len=14`、input 207/output 21、latency 1616ms。证据 `reports/provider_real_call.json`。
- `ai_researcher.py` 经统一 ProviderRegistry，AI 只输出结构化假设（禁代码/下单/改门槛），真实调用双闸门（默认关 + BudgetGuard）。
- P0-4 曾出现"调用成功但正文为空"——根因是 `hypothesize()` 收了 `max_tokens` 却未透传，叠加 reasoning 模型把 512 token 全耗在 `<think>`。已在不改 `jcc_core` 的前提下修复（透传 2048、剥 `<think>`、空正文 fail closed），离线 11/11 PASS；**因不再扩大付费调用，线上未复验，P0-4 维持 PARTIAL**。详见 `P0_2_4_REAL_AI_FINDINGS.md`。

---

## 五、P0-3 持久化守护（代码就绪，注册被环境阻断）

- `supervisor/daemon.py`：单实例锁去重、Kill Switch、checkpoint 恢复、有限重试熔断、北京时间 08:00 日报、append-only 日志；自检 PASS；AST 静态确认无系统任务注册调用。
- 前台单轮试运行 exit=0：`LOCK_ACQUIRED → CYCLE_START → PILOT_DONE(NO_SURVIVOR) → REPORT_SHA → LOCK_RELEASED`，`daemon_status.json` status=HEALTHY。
- **机制级实测 9/9 PASS**（`gates/verify_daemon_mechanisms.py`，隔离到 tempfile、mock 掉 pilot、零付费/零系统任务）：单实例锁并发去重、释放后可重入、Kill Switch 优雅退出且 checkpoint 不丢（cycle=1）、连续失败 4 次熔断、checkpoint 幂等（同 sha）、同日不重复日报、未到 08:00 保守返回 False。证据 `reports/daemon_mechanism_verification.json`。
- 实测中发现并记录一个 Python 陷阱：`kill_requested(path=KILL)` 的默认参数在 import 时绑定真实路径，运行期重定向 `D.KILL` 不会改变其默认检查路径（首版测试因此 10 轮未退出，已改用原函数+显式传隔离路径修正）。生产环境因路径固定不受影响，属 informational。
- 用户已授权注册，但两条路径均被环境安全边界阻断：PowerShell `Register-ScheduledTask` 返回 `HRESULT 0x80070005`（进程为 Medium integrity，`IsInAdminRole=False`）；`schtasks.exe` 在 Program Blacklist，且明确"不可从当前命令批准或绕过"。**未绕过，任务未注册**（`TASK_NOT_REGISTERED`）。详见 `TASK_SCHEDULER_REGISTRATION_ATTEMPT.md`。
- 五项无人值守验证（关 WorkBuddy / 重启恢复 / 网络恢复 / 去重 / 08:00 日报）当前全部 **BLOCKED / 无系统级证据**；去重仅由单实例锁静态保证，不得用代码就绪替代实测。

---

## 六、证据锚点（SHA256 前24位）

| 文件 | SHA256(前24) |
|---|---|
| reports/gate_acceptance.json（修复后） | 1cbf315b9db38b81ac696745 |
| reports/research_report.json | **不设锚点**（每次 pilot 重写，见下） |
| reports/provider_real_call.json | 61d1b3d2fa5ab52e6d556ab73 |
| reports/ai_hypothesis_e2e.json | d732f9323e02a6989c4c2856c |
| reports/ai_fix_offline_verification.json | 620400f468b68c2928b810463（可由入库脚本重建） |
| reports/pre_fix_evidence/gate_acceptance_BEFORE.json | 60818fbe7bd2842537025cf8 |
| reports/pre_fix_evidence/research_report_BEFORE.json | eee9c5cea965e5ddc646bfb6 |
| reports/pre_fix_evidence/pipeline_BEFORE.py | 554732a1c98514f84a48 |

**证据漂移如实记录**：`research_report.json` 的锚点原为 `6ff971d9…`；daemon 前台单轮
试运行把它重写为 `03db306d…`；本次最终 pilot 又重写为 `cbde5e1c…`（三次判定均为
`NO_SURVIVOR`）。它是**可变运行产物**，不能充当不可变证据锚点，因此不再给它固定 SHA。
真正不可变的是已入库的 `pre_fix_evidence/` 与两次付费调用的原始 JSON——后者也已入库，
因为无法在不再次花钱的前提下重建。

---

## 七、安全与合规声明
- 真实资金开关未触碰；本子系统零实盘引用；研究 Agent 无实盘权限。
- 冻结引擎 SHA `0a7288ec…` 每次导入强制校验，未改动。
- 密钥未明文输出/未复制入库/未重新索取。
- Git 纪律：仅本地提交；**未 push / 未 merge / 未 deploy**。
- `NO_SURVIVOR` 是合法研究结果；未降门槛凑存活。

## 八、剩余事项（已授权但被阻断，或有意不做）
1. ~~真实 MiniMax live_call（P0-2 实证）~~ —— **已完成**，1 次真实调用，PASS。
2. Windows Task Scheduler 注册 —— 用户已授权，但被 Medium integrity 与 `schtasks.exe`
   黑名单双重阻断。需用户操作：在 Security Center → Command Security → Program Blacklist
   移除 `schtasks.exe`，**或**用 High integrity（"以管理员身份运行"）PowerShell 执行
   `TASK_SCHEDULER_SETUP.md` 中的注册命令。之后才能实测五项无人值守并落证据。
3. P0-4 线上复验 —— **有意不做**：按"不再扩大付费调用"边界，仅完成离线 11/11 PASS。
   若要求线上复验，需新的明确付费授权。
4. push / merge / deploy —— 始终禁止，本轮未执行。
5. ~~LOW polish：`allow` 用缩放 est、`consume` 记固定 $0.01 的记账不一致~~ —— **已修复**：
   `consume(real_cost_usd=est)` 与 `allow` 同口径（实测 allow=consume=0.04），
   新增 `cost_basis=ESTIMATED_NOT_METERED` 标注（WU-0003 纪律：成本是估算非计量）。
   `ai_real_cost_usd` 字段名保留兼容，值改为缩放 est。安全验证员原判定此为非阻塞可观测性瑕疵，
   本次按最小侵入修复，未动 clamp/est 缩放等已签字逻辑。

---

## 八点五、NO_SURVIVOR 成因诊断（为什么没找到模型）

`gates/diagnose_no_survivor.py`（只读，不改门槛/不塞策略/不并入日报），证据
`reports/no_survivor_diagnosis.json`：

| 事实 | 数据 |
|---|---|
| 淘汰分布 | 8/8 全部 G1 In-Sample；无任何策略进入 G2-G4 / PBO / DSR |
| G1 淘汰归因 | 训练净≤0：**6/8**；参数高原<0.5：**8/8**；少数交易高收益异常：**2/8** |
| 训练段市场（buy&hold） | BTC **−44.79%**、ETH **−54.84%**（单边熊市） |
| OOS 段市场 | BTC **+1.67%**、ETH **−5.04%**（近乎横盘） |
| 数据来源 | `data-api.binance.vision`，raw sha 已核，0 gaps |

**诚实结论**：本预注册池 4 个策略全是 long-only 现货；训练段恰是单边大跌，"做多策略
在熊市里亏钱"是结构性结果，不是门槛假阴性（独立验收已在合成样本证明门能识别真优势：
S2 `stable_edge` = DETECTED）。唯一训练净为正的 M3_REGIME_RSI（+1.6%/+2.7%）因参数
高原仅 0.167 且触发少数交易异常被 G1 正确拒绝——这是防 cherry-pick 的设计生效。

**因此本轮不追加策略、不降门槛、不重跑碰运气**。要改善须是下一轮**先预注册**的新研究
设计（空仓择时 / 做空 / 其他资产 / 不同周期），冻结新假设与参数网格后再测，且不得回看
OOS 修改。本诊断只是解释现状，不构成任何盈利或不盈利的结论。

---

## 九、Phase GO 裁决（按 JCC release gate 逐项）

| gate 条件 | 状态 |
|---|---|
| Architecture contract satisfied | ✅ 四层分离、Jev 只评分、P0-P2 无自动 actuation |
| Automated tests PASS | ✅ 8 项 exit 0，verifier 独立复跑一致 |
| Security blockers = 0 | ✅ 无 blocker/high；2 LOW 非阻塞已登记 |
| Rollback verified | ✅ pre_fix_evidence + worktree 分支可回滚 |
| Logs contain no secrets | ✅ 独立扫描无明文密钥 |
| Session isolation verified | ❌ **系统级未验证**（单实例去重/锁隔离已机制级实测 9/9，但脱离 WorkBuddy 未实测） |
| Windows restart recovery verified | ❌ **BLOCKED**（Task Scheduler 未注册，机制代码就绪） |
| Acceptance report generated | ✅ 本报告 + INDEPENDENT_VERIFICATION.md |

**裁决：代码/统计/安全层面 = GO（可交付源码用于审计与二次开发）；24h 自主运行 = NO-GO。**
原因：release gate 的「会话隔离」与「Windows 重启恢复」两项无法在无系统任务的前提下取证。
这不是代码缺陷，是环境授权边界。补齐条件见第八节第 2 项。
