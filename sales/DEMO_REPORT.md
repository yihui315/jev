# JEV QuantProof 真实演示报告样例

- 生成日期：2026-12-03
- PDF 实体：`quantproof/reports_out/DEMO_SAMPLE_TrendFollow.pdf`（172KB，真实 Chrome headless 生成）
- 数据：内置 BTCUSDT 4h 真实历史副本，2400 根 K 线（非合成）
- 引擎：SHA256 `0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b`

## 本次演示的真实结果（TrendFollow 策略）

| 指标 | 值 |
|---|---|
| 总交易数 | 36 |
| 全样本净收益 | **-9.28%** |
| 最大回撤 | 16.51% |
| 样本内（IS） | 18 笔，净 -4.65% |
| 样本外（OOS） | 18 笔，净 -4.85% |
| Monte Carlo 终值 P50 | -9.85% |
| Monte Carlo 亏损概率 | **81.1%** |
| 滑点压力档 | +0/5/10/20/50 bps |
| 结果指纹 | `30bda5710ba7f64786d1…` |

## 为什么用负收益策略做演示

这是**刻意的诚实选择**：JEV QuantProof 卖的是"验证能力"而非"盈利策略"。展示一个被正确识别为负期望的策略，恰恰证明系统能如实揭示风险——这正是客户愿意付费购买的独立审计价值。若展示虚假盈利，将违反执行令"不允许将未经验证的交易策略包装成盈利产品"。

## 客户能拿到的交付

1. 可下载 PDF 报告（含全部指标与 SHA 溯源）。
2. 数据完整性检查结果（异常拒绝出结论）。
3. 引擎与结果双 SHA256，第三方可复现。
4. 缺失指标标 UNKNOWN，绝不填 0。

## 复现命令

```bash
POST /api/order   {"email":"you@example.com","plan":"starter"}
POST /api/report  {"order_id":"QP-...","strategy":"TrendFollow","lang":"zh","source":"demo"}
GET  /api/report/{report_id}/pdf
```
