# PREREGISTRATION_V4 — 订单流不平衡（Order-Flow Imbalance）假设类别

> 在任何 V4 OOS 结果产生前编写并冻结。SHA 由 `PREREGISTRATION_V4.freeze.json` 外部锚定。
> 纪律：不 cherry-pick、不降门槛、不看 OOS 改参数、不针对资产调参。

## 0. 为什么这是一个真正不同的假设类别（不是换参数）

前三轮 V1/V2/V3 全部基于**价格技术指标**（EMA / RSI / FNG 情绪），连续 NO_SURVIVOR（0/8、0/6、0/16）。
V3 已排除"只是两个币同向熊市"的解释。根因收敛为：**这类时序价格信号本身无可验证边际**。

V4 换的是**信号来源类别**，不是参数：
- 使用 K 线中前 3 轮完全未用的字段：`taker_buy_base_volume`（主动买入量）、`v`（总量）、
  `quote_asset_volume` / `n_trades`（成交额 / 成交笔数）。
- 构造**订单流不平衡（OFI）** = 主动买入量占总成交量的比例，以及**平均单笔规模**的变化。
- 金融先验：订单流不平衡反映买方/卖方主动性，对短期价格方向有预测力（微观结构文献的成熟假设），
  与 EMA/RSI/FNG 的信息来源正交。这是**先验假设**，不是看本数据结果后挑出来的。

**信息边界声明**：撰写本设计前只做了字段完整性与分布校验（4 资产各 2400 根、字段非空、
OFI 均值≈0.49、标准差≈0.05、范围 0.21–0.77），**未计算任何 OFI 策略在 train/OOS 的门结果**。
未用收益表现选择参数或资产。

## 1. 数据与技术锚点

- 4 资产 BTCUSDT/ETHUSDT/BNBUSDT/SOLUSDT，各 2400 根 4h，时间轴逐根对齐。
- `ctx.bars[i]` 可直接访问完整 K 线字段（冻结引擎 `vendor/backtest_engine.py:212` `self.bars = bars_4h`），
  **无需修改冻结引擎**（SHA `0a7288ec…` 保持不变）。策略仅从 `ctx.bars[i]` 读订单流字段。
- 冻结引擎 Context 指标（ema50/200/rsi14/atr14/fng_at/regime_at）仍可用，但 V4 核心信号是订单流。

## 2. 冻结输入

| 文件 | SHA256 |
|---|---|
| vendor/backtest_engine.py | `0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b` |
| gates/pipeline.py | `41c6005ac84b3629962489429c86dbac64a0f4e769458ec1f68de70d003c1183` |
| 4 资产 K 线 + fng_daily | 见 `PREREGISTRATION_V3.freeze.json` 的 immutable_inputs（同一批文件，未改） |
| git HEAD（预注册时） | `d7cbd438cf343aa3e3525c05c32890a702ebb8fa` |

新策略写入新文件 `strategies/registered_v4.py`，不改 registered.py / registered_v2.py。

## 3. 策略定义（精确，参数网格固定）

记 `ofi(i) = taker_buy_base_volume[i] / v[i]`（主动买入占比，0–1）；
`ofi_ma(i, w) = ofi` 近 w 根均值；`trades(i)=n_trades[i]`；`avg_sz(i)=v[i]/n_trades[i]`。
所有策略 in-sample/OOS 均只用 `<= i` 的数据（无前视）。本轮 allow_short=True（预先声明）。

### S4: OfiReversal（订单流极端反转，双向）
```
ofi_high = ofi_ma(i,w) + k*ofi_sd ; ofi_low = ofi_ma(i,w) - k*ofi_sd   # 近 w 根滚动
if ofi(i) <= ofi_low:  return LONG   # 主动卖压极端 -> 反转做多
if ofi(i) >= ofi_high: return SHORT  # 主动买压极端 -> 反转做空
return FLAT
```
- 网格：`w ∈ [20, 60]` × `k ∈ [1.5, 2.5]` = **4 组合**（stop_pct 固定 0.05）

### S5: OfiMomentum（订单流顺势，双向）
```
if ofi(i) > 0.5 + t and ofi(i-1) <= 0.5 + t: return LONG  # 主动买盘转强
if ofi(i) < 0.5 - t and ofi(i-1) >= 0.5 - t: return SHORT # 主动卖盘转强
return FLAT
```
- 网格：`t ∈ [0.03, 0.06, 0.10]` = **3 组合**（stop_pct 固定 0.05）

### S6: TradeSizeDivergence（单笔规模背离，双向）
```
avg_sz(i) 近 w 根均值 m, 标准差 sd
if c(i) < c(i-w) and avg_sz(i) > m + k*sd: return LONG  # 价跌但大单进场 -> 吸筹
if c(i) > c(i-w) and avg_sz(i) > m + k*sd: return SHORT # 价涨但大单进场 -> 派发
return FLAT
```
- 网格：`w ∈ [20, 60]` × `k ∈ [1.5, 2.5]` = **4 组合**（stop_pct 固定 0.05）

**总组合 = 4+3+4 = 11**，4 资产 = 44 条实验（runner 按 策略×资产 记 12 条，网格在门内展开）。

## 4. 门槛（完全复用，不改）

G1(plateau≥0.5, train_net>0, 非少数交易) / G2(perm p<0.05) / G3(walk-forward 全正且≥2折) /
G4(对称 perm p<0.05) / PBO(CSCV≤PBO_MAX) / DSR(≥0.95)。`pipeline.py` 不改。

## 5. OOS 协议（冻结）

- 4 资产，72/28 切分，1000 permutation，walk-forward 3 折，种子沿用。
- 参数严格训练段最优，OOS 只验证；任一门失败即淘汰，不重试。
- **禁止**看结果后挑资产/策略/参数/网格/门槛。NO_SURVIVOR 如实记录。

## 6. 排除项

- 改冻结引擎/成本/门槛 → 排除。
- 用未来数据（i 之后的 bar）→ 排除，且 `verify_gate_fixes.py` 的前视检测会拒绝。
- 其他周期/资产 → 排除（无数据）。

## 7. 成功/作废

- 成功：≥1 条过全部六门，独立 verifier 确认 SHA 未变、门槛未降、无 cherry-pick。
- 作废：任何 OOS 结果后修改本文档/网格/门槛/数据；verifier 判定漂移。

## FROZEN_SHA256

由 `PREREGISTRATION_V4.freeze.json` 外部锚定（避免自指）。冻结后一字不改；
如需变更，新建 PREREGISTRATION_V5.md 重新冻结。
