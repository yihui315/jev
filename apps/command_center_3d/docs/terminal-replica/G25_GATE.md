# G25 — 策略验证硬门禁

> 生成时间：2026-12-12（GMT+8）
> 基线：5faffe1（G24 PASS）
> 硬约束：无合格策略时自动 HOLD，继续研究，不降低门槛

G25 建立策略准入的最终权威判定，整合 Walk-forward 多折 + OOS + 费用/滑点/流动性/最大回撤验证。只有【全部通过】才产出策略验证清单（供 G22-1 strategy-gate 消费），否则一律 HOLD。

---

## 一、硬门禁校验项

`server/research/gate.mjs`：

| 校验项 | 阈值 | 说明 |
|---|---|---|
| 数据质检 | MIN_BARS=100 等 | 不达标拒绝（fail-closed） |
| 流动性过滤 | volume > 1 | 剔除成交量不足的 bar |
| Walk-forward | REQUIRED_FOLDS=3 | 锚定扩展窗口，严格 trainEnd < testStart |
| OOS 净收益 | > 0 | 样本外必须正收益 |
| OOS Sharpe | > 0 | 样本外必须正 Sharpe |
| 最大回撤 | < 30% | OOS 回撤超限拒绝 |
| 交易次数 | ≥ 5 | 避免样本不足 |
| 过拟合 | 不触发 | OOS 收益不足训练段一半 → 拒绝 |
| 费用 + 滑点 | 显式 | 无成本模型 → 拒绝 |

---

## 二、杜绝的验证陷阱

| 陷阱 | 防护 |
|---|---|
| 未来数据泄漏 | Walk-forward 严格 trainEnd < testStart（bar 索引） |
| 过度拟合 | OOS 收益不足训练段一半判定过拟合 |
| 幸存者偏差 | 单标的、不剔除历史数据、不事后选优 |
| 重复利用测试集 | OOS 段只验证一次，参数扫描仅在训练段内 |

---

## 三、验收（真实退出码）

| 测试 | 结果 | 退出码 |
|---|---|---|
| g25_gate_tests | 5 PASS / 0 FAIL | 0 |

覆盖：Walk-forward 无泄漏、流动性过滤、过拟合检测、无合格策略 HOLD、数据不足拒绝。

---

## 四、与 G22-1 的闭环

G22-1 的 strategy-gate 读 `server/runtime/strategy-validation.json`（证据清单）。G25 硬门禁通过后，`runGate()` 返回的 `manifest` 即该清单的骨架——只有 Walk-forward + OOS + 回撤 + 流动性全部通过，才写入清单，strategy-gate 才会放行。当前无任何策略通过 G25 硬门禁，故 `STRATEGY_VALIDATED` 保持 false，系统持续 HOLD。

---

## 状态分类

| 项 | 状态 |
|---|---|
| Walk-forward 多折 | **PASS** |
| OOS 验证 | **PASS** |
| 费用/滑点/流动性/回撤 | **PASS** |
| 杜绝未来泄漏/过拟合/幸存者偏差/重复用测试集 | **PASS** |
| 无合格策略自动 HOLD | **PASS** |
| **G25 整体** | **PASS** |
