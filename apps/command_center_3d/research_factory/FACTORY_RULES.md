# JEV Research Factory · 预注册规则（冻结）

> 本文件是 research_factory 的治理契约。门禁常量在 `gates/pipeline.py` 顶部冻结，
> 运行期不可改；AI/研究员无权修改阈值、无权改判门结果、无权宣布自己通过。

## 职责分离（硬边界）
- **AI 研究员**：提出假设、解释机制、规划实验。**当前未激活**：MiniMax M3 凭据已存在于主树 DPAPI store（last4=PZow，已验证可解密），适配层 `ai_researcher.py` 已接线就绪；但因无新的成本授权，真实付费调用保持关闭（`ai_real_calls=0`、`enable_real_call=False`、BudgetGuard max_calls=0）。接线就绪 ≠ 运行实证。
- **Python 引擎**：唯一计算者。相同 bars+参数+种子 => 字节级一致（`determinism_sha256`）。冻结引擎 SHA256 `0a7288ec…` 每次导入校验，不符拒绝运行。
- **独立 QA**：重跑确定性校验 + 复算；不由出题者自证。
- **Supervisor**：SQLite 持久化状态机、checkpoint、幂等、预算熔断；只调度，不改数字。
- **交易引擎**：本子系统**不引用任何交易 API / 密钥 / 下单端点**。研究 Agent 无实盘权限。

## 预注册门禁（冻结，不可运行期修改）
| 门 | 规则 | 阈值 |
|---|---|---|
| G1 In-Sample | 训练净>0 且 参数高原(邻近盈利占比)≥阈值 且 无"少数交易高收益"异常 | plateau≥0.50 |
| G2 Permutation | Block bootstrap 置换，每条假序列重跑完整参数优化，经验 p | p<0.05 |
| G3 Walk-Forward | 滚动前推，训练段严格截断在验证窗口前，≥2折 VALIDATED 且全正 | — |
| G4 Forward Permutation | 对 OOS 块置换重跑全流程；1年OOS p<5%、2年+ p<1% | p<0.05/0.01 |
| PBO | 选择过程过拟合概率 | ≤0.50 |
| 样本量 | 全样本≥100 / OOS≥30 / 最大回撤≤20% | 100/30/0.20 |

## 数据真实性
- 只接受带 `source_url` + `fetched_at_utc` + raw sha256 的真实数据；manifest SHA 不符即拒。
- 现货默认 `allow_short=false`（SHORT 信号约束为 HOLD）；期货需单独建模，本 R1/R2 未启用。
- 成本逐笔计入（单边 0.15%）；缺成本/行情/规则时拒绝输出"可盈利"结论。
- 永续资金费率接口不可达 -> 标 UNKNOWN，绝不虚构。

## 无伪造承诺
- 允许全部淘汰：`NO_SURVIVOR` 是一次成功研究运行的合法结果，不得降门槛凑存活。
- 合成/自检输入（如 `selftest_gates.py`）必须标 `SYNTHETIC`，绝不并入真实研究结论。
- 研究通过 ≠ 盈利；Paper Trading 与真实资金由现有独立安全门（`strategy-registry.mjs`）控制，永不自动晋级。

## 当前状态（如实）
- R1：PASS（确定性引擎 + 真实数据 + 4 策略可运行，自检见 `reports/r1_selfcheck.json`）。
- R2：四道门 + Supervisor 代码就绪；门链路自检 PASS（`reports/gate_selftest.json`）；pilot 8 实验全 G1 淘汰，`NO_SURVIVOR`。
- R3：单次 Pilot + 自动日报跑通；**跨会话整晚无人值守未交付**——需授权注册 Windows Task Scheduler 独立持久任务（WorkBuddy 会话会终止后台进程）。
- AI 研究员：接线就绪但未实证（BLOCKED_AWAITING_COST_AUTH）；DPAPI 凭据存在且可解密，适配层零调用/预算双闸门已验证，真实调用需显式授权。`ai_real_calls=0`、`ai_cost=$0`。
- P0-1 统计门禁独立验收：五样本方向全对 + 核心算法审计 PASS + 独立 known-answer 数学验证 11/11 通过（`gates/verify_cscv_dsr_math.py`）。
- 三处历史缺陷已修复（保留修复前证据 `reports/pre_fix_evidence/`，SHA 见 P0_FINAL_DELIVERY）：
  - G4 真假不对称 → `gate4_forward_permutation` 真实/置换同走 `_train_select_oos_net`，结果带 `selection_symmetry=FIXED`；
  - PBO 单一 split 简化 → `pbo()` 默认 `use_cscv=True` 接入正式 CSCV（可用 `use_cscv=False` 回退对照，旧算法 PBO=0.0 严重低估过拟合）；
  - DSR 声明未实现 → 新增 `finalize_metrics()` 正式计算，阈值 `DSR_MIN=0.95`（新增约束，不放宽既有门槛）。
- 验收 verdict 由 `PASS_WITH_RECORDED_DEFECTS` 升级为 `PASS_ALL_DEFECTS_FIXED`。证据 `reports/gate_acceptance.json`。修复前报告 SHA `eee9c5ce…`。
