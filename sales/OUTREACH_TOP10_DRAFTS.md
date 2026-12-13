# Top 10 个性化触达准备（草稿 / DRAFTS — 未发送）

- 生成：2026-12-03
- 状态：**全部 NOT_SENT**。本文件是准备好了的 1:1 个性化消息草案,供主理人用授权渠道发送。
- 合规:每条引用该项目**公开可见的事实**(来自 `LEADS_50.json` 的 source),不虚构联系人、不群发、不承诺收益。
- 发送前必做:① 用授权渠道找到真实联系人;② 核对引用事实仍成立;③ 按渠道规则调整语气。

---

## L031 — Tim Izmailov (Quant Data Scientist)
- 公开事实:GitHub 个人页公开宣称 RL agent EV>0.72、BTC 趋势预测 68% 准确率、500+ PineScript 策略,并明确"Hire me on Upwork / sponsors get models"。
- 触达渠道:GitHub profile 公布的 Upwork / X（需主理人授权账号）。
- 个性化角度:他的指标是**自称的回测结果**,正好是 QuantProof 独立验证的对象——先验证再卖给基金更有说服力。
- 草稿(EN):
  > Hi Tim — I saw your public profile claims (EV >0.72 RL agent, 68% trend predictor, 500+ PineScript strategies). We built JEV QuantProof: a SHA-locked deterministic verifier that independently re-runs backtests with out-of-sample split, CSCV-PBO overfit score and cost/slippage stress, then issues a reproducible PDF. If you're pitching these to quant funds, an independent verification report could strengthen your case. Happy to run a free sample on one strategy — no funds, no API keys needed. Would that be useful?

## L032 — yongkangc (btc-trading-strategy-analysis)
- 公开事实:README 明确写 "No modeling of slippage, liquidity constraints, or market impact"、手续费固定 0.1%。
- 触达渠道:GitHub repo Issues / profile。
- 个性化角度:直接补上其自述局限。
- 草稿(EN):
  > Your BTC strategy repo explicitly notes slippage and liquidity are not modeled and fees are fixed at 0.1%. We built a verifier that adds exactly that: 0/5/10/20/50 bps per-side slippage stress and Monte Carlo drawdown, with a SHA-locked engine. Would you like a free verification sample on one of your 15 strategies? We publish only honest numbers — including negative ones.

## L033 — Evintkoo (crypto-cointegration-research)
- 公开事实:诚实记录 Sharpe 0.191、最大回撤 -181%、OOS/IS 0.875、682 tests;强调 "Honest Assessment / Reproducible Research"。
- 触达渠道:GitHub repo。
- 个性化角度:其研究文化与我们的诚实验证高度一致。
- 草稿(EN):
  > I read your cointegration project — unusually honest (documenting -110% return vs benchmarks, Sharpe 0.191, OOS/IS 0.875). We built QuantProof for exactly this culture: independent CSCV-PBO + Deflated Sharpe verification with a SHA-locked engine, output as a reproducible PDF. Would a free independent verification of your OOS/IS methodology be valuable for the project credibility?

## L035 — nof1.ai (adamglin0)
- 公开事实:公开文档记录波段策略胜率 11.76%、净亏 -22.96 USDT,并做了止损止盈参数复盘。
- 触达渠道:GitHub repo Issues。
- 个性化角度:帮其把人工复盘升级为系统化验证。
- 草稿(ZH):
  > 看到你公开的策略复盘(胜率 11.76%、净亏 -22.96 USDT、止损/止盈参数调整)。我们用 SHA 锁定的确定性引擎做独立验证:样本外切分、过拟合评分(CSCV-PBO)、滑点压力、Monte Carlo 回撤,输出可复现 PDF。可以免费为你的波段策略跑一份验证样例,帮你客观定位问题——不涉及真实交易、不需要 API 权限。有兴趣吗?

## L024 — QuantDinger (OpenByteInc)
- 公开事实:自托管 AI 交易 OS,含服务端回测、稳健性分析、策略库、多供应商 AI。
- 触达渠道:官方社区 / GitHub Issues(需授权账号)。
- 个性化角度:为其策略生态提供第三方验证层。
- 草稿(EN):
  > QuantDinger already includes robustness analysis and a strategy API. We built a complementary independent verifier (SHA-locked engine, CSCV-PBO/DSR, cost stress) that produces reproducible PDF reports. Could be a value-add for your self-hosted strategy community — e.g. verified strategy badges. Open to a free sample integration discussion?

## L020 — TradingAgents-CN (EricNi2333)
- 公开事实:中文多智能体交易框架,支持 A股/港股,专业报告导出,活跃迭代(cn-0.1.15)。
- 触达渠道:GitHub Issues(需授权)。
- 个性化角度:为其"专业报告导出"增加独立验证维度。
- 草稿(ZH):
  > 你的 TradingAgents-CN 支持 A股/港股与专业报告导出。我们做了独立的策略验证服务:冻结引擎 + 样本外 + 过拟合评分(CSCV-PBO)+ 滑点压力,输出带双 SHA 的可复现 PDF。可为框架用户增加"第三方验证报告"能力。愿意免费跑一份中文样例看看效果吗?

## L021 — ContestTrade (FinStep-AI)
- 公开事实:多智能体事件驱动选股,双阶段内部竞赛机制。
- 触达渠道:GitHub Issues(需授权)。
- 个性化角度:验证"内部竞赛"选出的策略是否真的稳健。
- 草稿(ZH):
  > ContestTrade 用双阶段内部竞赛机制选股。我们做的独立验证可以做一件事:对竞赛选出的组合做样本外与过拟合量化(CSCV-PBO / Deflated Sharpe),看它在数据外是否依然成立。免费样例一份,纯历史数据验证,不接交易。有兴趣吗?

## L001 — Freqtrade
- 公开事实:2025.3 加入 SQN 回测指标、逐年分解、回测保留策略与配置副本;社区庞大。
- 触达渠道:GitHub Issues / sponsor links(需授权)。
- 个性化角度:为社区策略提供独立"体检报告"。
- 草稿(EN):
  > Freqtrade 2025.3 added SQN and strategy/config snapshots in backtest output — great for reproducibility. We built a complementary independent verifier that re-runs community strategies in a SHA-locked engine with CSCV-PBO overfit scoring and cost stress, producing a PDF. Could be useful as a "verified strategy" layer for the Freqtrade community. Open to a free sample?

## L003 — NautilusTrader
- 公开事实:Rust 事件引擎,确定性回测+实盘,L2/L3 orderbook,LGPL-3.0。
- 触达渠道:GitHub Discussions / 官网(需授权)。
- 个性化角度:确定性理念一致,互补验证层。
- 草稿(EN):
  > NautilusTrader's deterministic backtest-to-live design aligns with our verification approach. We built a SHA-locked independent verifier (CSCV-PBO/DSR, cost stress) that emits reproducible PDF reports — think of it as an audit layer on top of strategies run on Nautilus. Would a free sample on a demo strategy be worth exploring?

## L036 — Papers With Backtest
- 公开事实:复现 4,843 篇论文,中位 Sharpe 0.37、48% 过 t 检验,使命即验证。
- 触达渠道:GitHub Issues / 官网(需授权)。
- 个性化角度:验证即其核心使命,B2B 合作可能。
- 草稿(EN):
  > Your replication record (4,843 papers, median Sharpe 0.37, 48% clearing t=1.96) is exactly the kind of honesty our verifier is built around. We provide SHA-locked CSCV-PBO/DSR verification as a reproducible PDF. Could there be a fit — e.g. a verification tier for your catalog or a co-marketing trial? Happy to run a free sample.

---

## 发送纪律（必须遵守）
1. 只在主理人授权的渠道、用授权账号发送;无授权则不发送。
2. 1:1 个性化,不群发、不抄送、不发到公开版块做广告。
3. 引用事实发送前复核;对方拒绝即停止,不再跟进。
4. 不承诺收益、不索取交易所 API 提现权限、不索取资金。
5. 每次发送/回复真实记入 `LEADS_50.json` 的 progress 字段,不伪造。
