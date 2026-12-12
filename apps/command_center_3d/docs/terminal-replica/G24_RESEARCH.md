# G24 — 自主策略研究中心

> 生成时间：2026-12-12（GMT+8）
> 基线：5713ac7（G23 PASS）
> 硬约束：TRADING_MODE=PAPER · real_money=false · 不强制任何策略通过

G24 建立自动研究流水线，复用 day14-research 的成熟组件（真实 Sharpe 指标、Walk-forward 语义、成本双口径），接入**真实 Binance 行情**（非 SYNTHETIC_FIXTURE），不重复开发已有能力。

---

## 一、研究流水线（8 阶段）

`server/research/pipeline.mjs` 编排：

```
行情采集 → 数据质检 → 市场状态识别 → 策略生成 → 回测 → 参数稳定性 → 样本外验证 → 策略评级
```

| 阶段 | 模块 | 说明 |
|---|---|---|
| 行情采集 | data-collector.mjs | 从 JEV 后端拉真实 klines，标注 isReal:true + timeline_sha256 |
| 数据质检 | data-quality.mjs | 样本量/NaN/高低价自洽/时间缺口/异常跳变，不达标跳过（fail-closed） |
| 市场状态 | market-regime.mjs | 趋势/震荡/波动率分类（只依赖之前数据，无未来泄漏） |
| 策略生成 | strategies/index.mjs | 5 类确定性策略信号 |
| 回测 | backtest.mjs | 费用 0.1% + 滑点 15bps 显式建模 |
| 参数稳定性 | validation.mjs | 训练段内扫参（绝不碰测试段） |
| 样本外验证 | validation.mjs | 严格 trainEnd < testStart，OOS 只验证一次 |
| 策略评级 | rating.mjs | OOS 一致性/收益/风险/稳定性 4 维评分 |

---

## 二、首批 5 类策略

| 策略 | 方法 | 状态 |
|---|---|---|
| 趋势跟踪 | SMA 金叉/死叉 | 研究候选 |
| 均值回归 | z-score 反向 | 研究候选 |
| 波动率突破 | Donchian 通道 | 研究候选 |
| 跨资产相对强弱 | 双标的动量差 | 研究候选 |
| 市场状态切换 | 趋势+震荡混合 | 研究候选 |

---

## 三、真实数据首跑结果（BTCUSDT 1h × 500 根）

**数据质检：通过**（500 bars，无缺口，无异常跳变）

**市场状态分布**：RANGING 55.9% / TRENDING_DOWN 29.5% / TRENDING_UP 14.6%

**策略评级结果（诚实）**：

| 策略 | OOS 净收益 | OOS Sharpe | 评级 | score |
|---|---|---|---|---|
| trend-sma | 0 | null | NOT_PASSED | 0.25 |
| mean-reversion | 0 | null | NOT_PASSED | 0.25 |
| volatility-breakout | +7.58% | 0.064 | NOT_PASSED | 0.50 |
| relative-strength | 0 | null | NOT_PASSED | 0.25 |
| regime-switch | 0 | null | NOT_PASSED | 0.25 |

**关键结论**：`volatility-breakout` 虽 OOS 正收益（+7.58%），但综合评级 score 0.50 < 0.6 阈值，**NOT_PASSED**。**当前真实数据下无任何策略通过研究评级**，系统保持 HOLD，继续研究，不降低门槛。这正是 G24「不强制任何策略通过」的落地。

---

## 四、验收（真实退出码）

| 测试 | 结果 | 退出码 |
|---|---|---|
| g24_research_tests | 8 PASS / 0 FAIL | 0 |
| pipeline 真实数据跑通 | COMPLETE（5 策略全 NOT_PASSED） | 0 |

---

## 状态分类

| 项 | 状态 |
|---|---|
| 自动研究流水线（8 阶段） | **PASS** |
| 真实数据采集 + 质检 | **PASS** |
| 市场状态识别 | **PASS** |
| 5 类策略实现 | **PASS** |
| 回测（费用+滑点） | **PASS** |
| 参数稳定性 + OOS | **PASS** |
| 策略评级（诚实，不强制通过） | **PASS** |
| **G24 整体** | **PASS** |
