# HYPOTHESIS_REGISTRY_V5 — DATA EDGE 假设预注册（H1 / H3 / H4）

> 在任何 H1/H3/H4 的 OOS 门结果产生前编写并冻结。
> SHA 由 `HYPOTHESIS_REGISTRY_V5.freeze.json` 外部锚定，Git commit 提供时间证据。
> 纪律：不 cherry-pick、不降门槛、不看 OOS 改参数、不针对资产调参、不复活已淘汰假设。

---

## 0. 为什么这是新一轮而不是 V1–V4 的延续

V1（价格趋势 long-only）→ V2（双向趋势+空仓）→ V3（跨资产 identical migration）→ V4（K 线内订单流派生字段）
累计 42 条实验，**0 存活**。V4 已经用 `taker_buy_base_volume / v` 测过 K 线级 OFI。

本轮换的是**信号的信息来源类别**，不是参数：

| 假设 | 新信息维度 | 与 V1–V4 的本质差异 |
|---|---|---|
| H1 | 永续合约 **8h 资金费率**（真实付费流） | V1–V4 无任何合约 / 持仓成本信息 |
| H3 | **逐笔原始成交**（aggTrades，含 `is_buyer_maker` 与单笔规模） | V4 用的是 K 线内**已聚合**字段，无法区分大单/小单；H3 可从原始逐笔重建分层主动失衡 |
| H4 | **mark / index / spot 三价基差** | V1–V4 完全无期现结构信息 |

**信息边界声明（写入时点）**：撰写本设计前仅完成数据审计、字段完整性校验、时间戳归一验证与
**基差样例的数值可行性演示**（`AUDIT_MARK_ORDERBOOK.md` A7 的 2026-11-20 单根 bar）。
**未计算任何 H1/H3/H4 策略在 train/OOS 的门禁结果**，未用收益表现选择参数、窗口或资产。

---

## 1. 冻结输入（任何一项变化即视为预注册漂移，必须中止）

| 文件 | SHA256 |
|---|---|
| `vendor/backtest_engine.py` | `0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b` |
| `gates/pipeline.py` | `41c6005ac84b3629962489429c86dbac64a0f4e769458ec1f68de70d003c1183` |
| `raw/funding_um/MANIFEST.json` | `79bcf5d4de918879f76434ba3bd8702125c8eacdf572084dfd9560b1af396742` |
| `raw/basis/MANIFEST.json` | `205a34a1480abce0ed1e1e17717a0cedbdf02cf050c88e6d5ae56b249696cc31` |
| `raw/spot_aggtrades/MANIFEST.json` | 采集完成后写入 freeze.json 补充锚点；在补齐前 **H3 不得运行** |

冻结成本：`SIDE_COST = 0.0015`（单边 0.15%，手续费 0.1% + 滑点 0.05%），来自冻结引擎，**不改**。
冻结门槛：G1 plateau≥0.5 / G2 perm p<0.05 / G3 walk-forward 全正且≥2 折 / G4 对称 perm p<0.05 /
PBO(CSCV)≤0.50 / DSR≥0.95。**全部不改。**

---

## 2. H3 — 逐笔主动成交失衡（第一优先级）

### 2.1 数据

- 源：`data.binance.vision/data/spot/daily/aggTrades/`，SPOT，BTCUSDT + ETHUSDT。
- 窗口（用户显式指定，未改）：`2024-01-01~2024-03-31`（91 天）、`2025-09-01~2025-11-30`（91 天），共 364 日 zip。
- 字段：`aggTradeId, price, quantity, first_trade_id, last_trade_id, timestamp, is_buyer_maker, is_best_match`。
- 时间戳：13 位 ms / 16 位 µs 混用，统一 `µs // 1000 → ms`。
- **`is_buyer_maker=True` 表示买方是挂单方 → 主动方为卖方**；主动买入必须取反：`aggressive_buy = not is_buyer_maker`。

### 2.2 逐笔 → 4h bar 的确定性聚合（runner 负责，不改冻结引擎）

每根 4h bar 由 `[t, t+4h)` 内的逐笔记录聚合：

```
o = 第一笔 price ; h = max(price) ; l = min(price) ; c = 最后一笔 price
v = sum(quantity)
n_trades = 记录数
taker_buy_base_volume = sum(quantity where not is_buyer_maker)
large_buy_base_volume = sum(quantity where not is_buyer_maker and quantity >= q_threshold)
large_base_volume     = sum(quantity where quantity >= q_threshold)
```

`q_threshold` = **该日全部逐笔 quantity 的 `q` 分位数**（`q` 为策略参数）。
日分位数只使用该日数据，且信号在 bar 收盘时才形成 → 无前视。
聚合结果写入 `ctx.bars[i]` 附加字段；`Context` 仍由冻结引擎构造。

### 2.3 策略（双向，allow_short=True）

记：
- `ofi(i) = taker_buy_base_volume[i] / v[i]`
- `lbi(i) = large_buy_base_volume[i] / max(large_base_volume[i], eps)` — 大单主动买入占比（**V4 无法计算**）
- `z_lbi(i,w) = (lbi(i) - mean(lbi[i-w+1..i])) / sd(lbi[i-w+1..i])`

**S7 — LargeTradeImbalanceReversal（大单主动失衡反转）**
```
if z_lbi(i,w) <= -k: return LONG   # 大单主动卖压极端 -> 反转做多
if z_lbi(i,w) >= +k: return SHORT  # 大单主动买压极端 -> 反转做空
return FLAT
```
- 网格：`q ∈ [0.90, 0.95]` × `w ∈ [30, 90]` × `k ∈ [1.5, 2.0]` = **8 组合**，stop_pct 固定 0.05。

**S8 — AggressionPersistence（主动失衡持续性，顺势）**
```
if ofi(i) > 0.5+t and ofi(i-1) > 0.5+t and ... 连续 n 根: return LONG
if ofi(i) < 0.5-t and ofi(i-1) < 0.5-t and ... 连续 n 根: return SHORT
return FLAT
```
- 网格：`n ∈ [3, 6]` × `t ∈ [0.03, 0.06]` = **4 组合**，stop_pct 固定 0.05。

合计 **12 组合 × 2 资产 = 24 条实验**（runner 按 策略×资产 记账，网格在门内展开）。

### 2.4 经济逻辑与失效环境

- 逻辑：大单的主动方向反映知情交易者意图；极端一致时流动性耗尽，价格反转。
- 失效环境：单边趋势市中大单持续同向，反转信号会被连续打止损；低波动横盘中分位数阈值不稳定。
- 对照基准：同 bar 买入持有收益（`buy_and_hold_return`），不做 cherry-pick。
- 淘汰条件：任一门失败即淘汰，不重试、不换参数。

---

## 3. H1 — 资金费率极端回归（第二优先级）

### 3.1 数据

- 源：Vision 月度 `fundingRate` 归档，USD-M PERP，BTCUSDT + ETHUSDT。
- 真实跨度：`2020-01-01 00:00:00 UTC` → `2026-11-30 16:00:00 UTC`，83 月，15156 行，8h 粒度，无缺口。
- 字段仅 `calc_time / funding_interval_hours / last_funding_rate`。**不含 markPrice 与 rateType**。
- 禁止依赖 Special 分红费率；禁止从现货推断填补。

### 3.2 时间对齐与执行价格（必须显式声明）

- funding 8h 戳，向前填充到 4h bar `i`：取 `calc_time <= bar.t` 的最近一次 rate。**无前视**。
- 交易价格用 **markPriceKlines 的 4h OHLC** 作为USD-M 永续合约价格代理。
- **诚实声明**：mark price 是理论标记价，非真实可成交价；真实成交存在基差与冲击。本轮不改成本模型，
  成本压力测试（-10/-20/-50 bps）必须单独报告，若结论依赖 mark 完美成交则判定为不可信。

### 3.3 策略（双向，allow_short=True）

**S10 — FundingExtremeReversion**
```
z = (funding(i) - mean(funding[i-w+1..i])) / sd(funding[i-w+1..i])
if z >= +k: return SHORT   # 多头过度拥挤、付费极高 -> 做空
if z <= -k: return LONG    # 空头过度拥挤、付费为负 -> 做多
return FLAT
```
- 网格：`w ∈ [21, 63]`（4h bar，≈3.5/10.5 天，对应 7/21 次 funding）× `k ∈ [1.5, 2.5]` = **4 组合**，stop_pct 固定 0.05。
- **4 组合 × 2 资产 = 8 条实验**。

### 3.4 经济逻辑与失效环境

- 逻辑：永续资金费率是持仓供需价格；极端正费率意味着多头拥挤、后续价格均值回归且空头收取费用。
- 失效环境：强趋势市中费率可长期维持高位，反转策略被持续止损。
- 淘汰条件：任一门失败即淘汰。若成本压力测试下边缘消失，即使原门通过也不得进入观察名单。

---

## 4. H4 — 期现基差偏离与回归（第三优先级）

### 4.1 数据

- 源：`raw/basis`，1092 个 4h 归档（um_markPriceKlines / um_indexPriceKlines / spot_klines 各 364）。
- BTCUSDT 共同起点约 2020-01-01；ETHUSDT 受 index 起点限制，建议自 2021-01-01 起算。
- 现货时间戳 µs→ms 归一后与 mark/index 的 `open_time` **100% 对齐**（1092/1092 校验通过）。

### 4.2 策略定义与交易载体（关键诚实边界）

记 `basis(i) = (mark_close(i) - index_close(i)) / index_close(i)`。

**S11 — BasisReversion**
```
z = (basis(i) - mean(basis[i-w+1..i])) / sd(basis[i-w+1..i])
if z >= +k: return SHORT   # 合约相对指数溢价 -> 做空合约
if z <= -k: return LONG    # 合约相对指数折价 -> 做多合约
return FLAT
```
- 网格：`w ∈ [42, 126]`（7/21 天）× `k ∈ [1.5, 2.5]` = **4 组合**，stop_pct 固定 0.05。
- 执行价格用 mark 4h OHLC；**4 组合 × 2 资产 = 8 条实验**。

**边界声明**：冻结引擎只支持单腿 long/short/flat，**不能做真正的基差套利（多现货空合约）**。
S11 是"用基差作为择时信号、单腿交易合约"的**简化代理**，不是无风险套利。
若有人据此宣称"期现套利正收益"，属于误述，必须纠正。

### 4.3 经济逻辑与失效环境

- 逻辑：基差偏离反映合约市场情绪与资金压力，均值回归是经典先验。
- 失效环境：牛熊转换期基差可持续单边偏移；现货 µs/ms 交界（2025-01-01）若归一错误会产生伪信号。
- 淘汰条件：任一门失败即淘汰。归一错误导致的信号必须视为数据缺陷，不得当作策略失败或成功。

---

## 5. 全局验证协议（冻结）

- 切分 72/28；permutation 1000；walk-forward 3 折；PBO CSCV S=8；种子沿用既有值。
- 所有策略只用 `<= i` 的数据；`gates/verify_gate_fixes.py` 的前视检测必须通过。
- **信号构造所需的滚动均值/方差只含当前及历史 bar**，不含未来。
- 不修改冻结引擎 SHA、不改 `SIDE_COST`、不改 `GATE_RULES`。
- 实验优先级：H3 最高（用户指定）；H1/H4 数据已就绪，可在 H3 采集期间并行完成代码与离线自检。
  **执行顺序不构成预注册漂移**：任何假设的 OOS 结果都不得反推其他假设的参数、窗口、资产或门槛。
- 结果汇总为 `EXPERIMENT_RESULTS`，由 fresh verifier 独立复核后生成 `FINAL_GO_NO_GO`。

## 6. 明确排除项

- H2 / OI 类假设：永久淘汰，见 `DATA_AVAILABILITY_MATRIX.md`。
- 逐档 L2 类假设：数据不可得，淘汰。
- 把当前订单簿快照当历史：禁止。
- 在 OOS 结果后调整任何网格、窗口、资产、门槛：禁止。
- 使用付费 AI、注册系统任务、触碰真实交易 API、push/merge/deploy：全部禁止。
