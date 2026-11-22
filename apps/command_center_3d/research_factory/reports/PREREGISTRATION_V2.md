# PREREGISTRATION_V2 — 新研究设计预注册（双向趋势 + 空仓择时）

> 本文档在任何新 OOS 结果产生之前编写并冻结。冻结 SHA 见文末 `FROZEN_SHA256`，由外部脚本计算后回填并复核。
> 纪律：不 cherry-pick、不降门槛、不看 OOS 改参数。任何违反均使本次实验作废。

## 0. 为什么需要新设计（假设来源，仅用 in-sample 信息）

- 诊断事实（来自 `reports/no_survivor_diagnosis.json`，均为**训练段/in-sample**）：
  - BTCUSDT 训练段 −44.79%、ETHUSDT 训练段 −54.84%；OOS 段 BTC +1.67%、ETH −5.04%。
  - 8/8 实验在 G1 全淘汰，**无任何策略进入 OOS**；净收益为正的仅 M3_REGIME_RSI 训练净（+1.58%/+2.74%），因高原 0.167<0.5 + 少数交易被 G1 拒绝。
  - 结论：4 个预注册策略全 long-only，在单边长跌训练段结构性不利。
- 经济假设（先验，非数据窥探）：
  - H1（双向趋势延续）：4h 尺度上，下跌 regime 中价格趋势可能延续；long-only 无法捕获下行段，双向策略在熊市训练段可能有正净。
  - H2（空仓择时）：在趋势不明（EMA 缠绕 / 横盘 regime）时空仓，可减少无效交易与成本损耗，改善高原比例。
- **信息边界声明**：本设计仅使用上述 in-sample 训练段信息形成假设。OOS 段的具体路径/结果在本次预注册时**未被用于任何参数或策略选择**（诊断确认无策略进入 OOS）。任何后续 OOS 结果不得反推修改本设计。

## 1. 冻结输入（哈希锁定，运行前记录）

| 文件 | SHA256 |
|---|---|
| vendor/backtest_engine.py（冻结引擎） | `0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b` |
| engine/engine.py | `47831feef14fdf75b60ea7960847c5d23ddf19cf004be5466d93a3562330ab4a` |
| gates/pipeline.py | `41c6005ac84b3629962489429c86dbac64a0f4e769458ec1f68de70d003c1183` |
| strategies/registered.py（原预注册池，本轮不改） | `a09a833c71727a5be38b94a02e76bcdf675bc13c16f07e4be064dc74c8fa91ea` |
| data/BTCUSDT_4h.json | `b03466fc12ffd50f38a595ea554dc764b9de550674a82c718d41261fdc8e15c2` |
| data/ETHUSDT_4h.json | `b93b0979f782dbfd778150ba61ccf66c081628e6cc3a5ec1e92b3c328d38c583` |
| data/fng_daily.json | `ed1321e10a3f44f0d75c6327327581ee509364fe688f3b53fefc60e680c29b50` |
| git HEAD | `03a88176d289518ab391670c569dc8d8597584af` |

新策略实现于**新文件** `strategies/registered_v2.py`，不修改 `registered.py`（保持其 SHA 不变）。

## 2. 可用指标（仅限冻结引擎 Context 已提供，不引入新指标）

Context 提供：`closes / highs / lows`、`ema50`、`ema200`、`rsi14`、`atr14`、`fng_at(i)`、`regime_at(i, lookback=120)`。
`regime_at`：120 根涨幅 > +10% = 上涨，< −10% = 下跌，否则横盘。
成本：单边 0.15%（手续费 0.1% + 滑点 0.05%），每次平仓扣双边。执行：次 bar 开盘 + intrabar OHLC 止损。
**不修改冻结引擎、不改成本模型、不改指标算法。**

## 3. 新策略定义（精确伪代码，参数网格固定）

三个策略均返回 `LONG / SHORT / FLAT / HOLD`，本轮以 `allow_short=True` 运行（双向研究；实盘开关仍关闭）。

### S1: EmaCrossBi（双向 EMA 交叉 + 空仓带）
```
ratio = ema50[i] / ema200[i] - 1
if ratio > band:  return LONG
if ratio < -band: return SHORT
else:             return FLAT       # 空仓带内不持仓
```
- 参数网格：`band ∈ [0.0, 0.005, 0.01]` × `stop_pct ∈ [0.03, 0.06]` = **6 组合**

### S2: RsiRegimeBi（双向 regime + RSI 极值）
```
r = regime_at(i)
if r == "上涨" and rsi14[i] <= rsi_buy:  return LONG
if r == "下跌" and rsi14[i] >= rsi_sell: return SHORT
return FLAT
```
- 参数网格：`rsi_buy ∈ [30, 35]` × `rsi_sell ∈ [65, 70]` = **4 组合**（stop_pct 固定 0.05）

### S3: FngContrarianBi（恐贪极值 + 趋势过滤，双向）
```
ratio = ema50[i] / ema200[i] - 1
f = fng_at(i)
if f <= fng_low  and ratio > 0:  return LONG   # 恐慌中且趋势未破
if f >= fng_high and ratio < 0:  return SHORT  # 贪婪中且趋势已破
return FLAT
```
- 参数网格：`fng_low ∈ [20, 25]` × `fng_high ∈ [75, 80]` = **4 组合**（stop_pct 固定 0.05）

**总组合数 = 6 + 4 + 4 = 14**，覆盖 2 个 symbol = 28 条实验。

## 4. 门槛（完全复用现有，不改任何阈值）

| 门 | 判定 | 阈值来源 |
|---|---|---|
| G1 In-Sample | train_net>0 且 plateau_ratio≥0.5 且非 few_trades_high_net | `pipeline.py:77-78`（`PLATEAU_MIN_RATIO=0.5`） |
| G2 Permutation | block bootstrap 完整重优化，p=(ge+1)/(n+1)<0.05 | `pipeline.py:126-128` |
| G3 Walk-Forward | 全折为正且≥2 折 VALIDATED | `pipeline.py:154-156` |
| G4 Forward Permutation | 对称比较，p<0.05（≥730 天用 0.01） | `pipeline.py:233-236` |
| PBO | 正式 CSCV，`pbo≤PBO_MAX` | `run_pilot.py:123` |
| DSR | `dsr≥0.95`，喂实际矩 | `pipeline.py:369` |

- `GATE_RULES` 的 `mutable_at_runtime: False` 保持。**不修改 pipeline.py 任何阈值行。**
- `MIN_SAMPLE_COUNT=100 / MIN_OOS_TRADES=30 / MAX_DRAWDOWN=0.20` 维持现状（当前仅记录未强制，本轮**不改**——改则视为降/升门槛，需新预注册）。

## 5. OOS 协议（冻结）

- 数据：BTCUSDT / ETHUSDT 4h，2400 根；切分 72/28（训练 1728 / OOS 672）。
- 允许做空：`allow_short=True`（与上一轮 False 不同，这是**设计层面的预先声明**，非看结果后调整）。
- 每策略每参数组合走完整 G1→G2→G3→G4→PBO→DSR；任一门失败即淘汰，不重试、不换参数。
- 参数选择严格训练段最优（`_grid_best`），OOS 只做验证，不参与选择。
- 随机种子沿用现有种子，不调种子碰运气。
- 结果判定：若无策略存活，如实写 `NO_SURVIVOR`，**不降门槛、不扩大网格、不换数据**。

## 6. 本轮排除项（数据不支持，明确记录，不伪造）

| 方向 | 状态 | 原因 |
|---|---|---|
| 其他资产（BNB/SOL） | 排除 | manifest 声明但 JSON 未落盘，无真实 bars |
| 不同周期（1h/1d） | 排除 | 全库仅 4h，Context 写死 4h；重采样非原始数据，不引入 |
| 改冻结引擎/指标 | 排除 | SHA 锁定，改动即破坏 R1 冻结前提 |

## 7. 成功标准与作废条件

- **成功**：至少 1 个策略通过全部六门，且经独立 verifier 确认预注册 SHA 未变、门槛未降、无 cherry-pick。
- **作废**：任何 OOS 结果产生后修改本文档、网格、门槛、数据或策略定义；独立 verifier 判定预注册哈希漂移。

## FROZEN_SHA256

本文档的 SHA256 由独立文件 `PREREGISTRATION_V2.freeze.json` 外部锚定（避免自指）。
冻结后本文档一字不改；如需变更，必须新建 PREREGISTRATION_V3.md 并重新冻结。
冻结时间、文档 SHA、git HEAD 见该 freeze 文件。
