# JEV QuantProof — 销售介绍 / Sales Pitch

> 用途：主理人用于客户开发。所有表述基于真实能力，禁止夸大、禁止收益承诺。

## 一句话价值 / One-liner

**中文**：我们用 SHA 锁定的确定性回测引擎，独立验证你的量化策略是否真的稳健——OOS、成本压力、回撤、过拟合，一份可复现的 PDF 报告。我们卖验证，不卖收益承诺。

**EN**: We independently verify whether your quant strategy is genuinely robust — OOS, cost stress, drawdown, overfitting — with a SHA-locked deterministic engine and a reproducible PDF. We sell verification, not return promises.

## 痛点 / Pain points

1. 自己回测漂亮，上实盘就亏——多半是过拟合或未算成本。
2. 没有独立的 OOS 切分与滑点压力测试。
3. 指标口径不透明，团队/投资人无法复核。
4. 缺少可复现的第三方审计报告。

## 我们的差异化 / Differentiation

| 能力 | 实现 | 证据 |
|---|---|---|
| 冻结引擎 | SHA256 `0a7288ec…` 锁定，篡改即拒跑 | engine_health 实测 OK |
| 确定性 | 同输入双跑指纹一致 | `30bda571…` 双次一致 |
| OOS | 72/28 切分，样本外独立统计 | 内置演示 IS n=18 / OOS n=18 |
| 成本 | 单边 0.15% + 额外 0/5/10/20/50 bps 压力 | slippage_sensitivity 实测 |
| 回撤 | MDD + Monte Carlo bootstrap | 演示 MC 亏损概率 81.1% |
| 可复现 | 引擎与结果双 SHA 写入报告 | 报告溯源段 |

## 报价 / Pricing

- Starter（AI 策略体检）**$99** 一次性
- Professional（深度验证）**$299** 一次性
- Monitoring（自动监控）**$99/月**

试运营报价，依据客户反馈调整。

## 诚实边界（必须如实告知客户）

- 报告是历史数据验证，**不构成投资建议，未来收益 UNKNOWN**。
- 演示报告显示的是**负收益策略**（净 -9.28%），我们如实呈现，不包装成盈利产品。
- 不接真实交易、不接触客户资金、不索取交易账户权限。
- 当前支付入口为准备态，实际收款待主理人授权绑定。

## 合规客户开发 / Compliant outreach

- 仅通过合法、个性化渠道（行业论坛、专业社群、直邮个性化邮件）。
- **禁止群发垃圾信息**、禁止虚构客户/评价/成交记录。
- 潜在客户名单见 `LEAD_LIST_TEMPLATE.csv`，需主理人用授权渠道补充真实联系方式。
