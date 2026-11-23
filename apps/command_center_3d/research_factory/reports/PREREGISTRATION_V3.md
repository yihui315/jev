# PREREGISTRATION_V3 — 跨资产扩展实验（假设 identical 迁移，不调参）

> 本文档在任何 V3 OOS 结果产生之前编写并冻结。SHA 由 `PREREGISTRATION_V3.freeze.json` 外部锚定。
> 纪律：不 cherry-pick、不降门槛、不看 OOS 改参数、不针对新资产调参。

## 0. 前提与信息边界

- V1（long-only, BTC/ETH）：0/8 存活。V2（双向, BTC/ETH）：0/6 存活（4×G1, 2×G2）。
- 根因诊断：训练段 BTC −44.79% / ETH −54.84%，双资产同向熊市，样本多样性不足。
- 本轮数据补齐：`BNBUSDT_4h.json` / `SOLUSDT_4h.json` 各 2400 根，与 BTC/ETH 完全同时间轴
  （first_t=1760371200000, last_t=1794916800000）；源自 manifest 声明的白名单 URL，
  前两页字节 SHA 逐字节吻合 manifest，第三页因尾部窗口滑动改用「声明窗口截断 + 末 bar 时间 + bar 数=2400」校验；
  详见 `data/fetch_recovery_report.json`。commit `4580f3f`。
- **信息边界声明**：本设计未使用 BNB/SOL 的任何收益表现/门结果。撰写前只做了数据完整性校验
  （loader 加载成功、bar 数、时间对齐、first/last close 的存在性确认），未计算任何策略在该数据上的门结果。
  新资产的收益特征在本次预注册时未知。

## 1. 研究假设（先验，identical 迁移）

- H1（假设可迁移性）：V2 设计的 3 个双向策略（S1 EMA 交叉+空仓带 / S2 RSI+regime / S3 FNG 逆向）
  在 BTC/ETH 上未存活；在**不同资产**上是否同样无优势？这是对"策略假设普适性"的检验，不是找参数。
- H2（样本多样性）：4 资产同窗可区分"策略本身无效"与"两个币同向熊市导致的组合性失败"。
- **明确不做**：不针对 BNB/SOL 调参、不改网格、不改策略逻辑、不加新指标、不引入跨资产 Context
  （冻结引擎 Context 仅单 symbol，真横截面轮动需改引擎，本轮排除）。

## 2. 冻结输入（哈希锁定）

| 文件 | SHA256 |
|---|---|
| vendor/backtest_engine.py | `0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b` |
| gates/pipeline.py | `41c6005ac84b3629962489429c86dbac64a0f4e769458ec1f68de70d003c1183` |
| strategies/registered_v2.py | 与本轮一致，不修改（V2 冻结文件） |
| strategies/registered.py | `a09a833c71727a5be38b94a02e76bcdf675bc13c16f07e4be064dc74c8fa91ea` |
| BTCUSDT_4h.json | `b03466fc12ffd50f38a595ea554dc764b9de550674a82c718d41261fdc8e15c2` |
| ETHUSDT_4h.json | `b93b0979f782dbfd778150ba61ccf66c081628e6cc3a5ec1e92b3c328d38c583` |
| BNBUSDT_4h.json | 见 `data/fetch_recovery_report.json`（新落盘，数据完整性已验证） |
| SOLUSDT_4h.json | 同上 |
| fng_daily.json | `ed1321e10a3f44f0d75c6327327581ee509364fe688f3b53fefc60e680c29b50` |
| git HEAD（预注册时） | `4580f3f43c69d48b78208b0112acfbbc0118d494` |

## 3. 实验矩阵（固定，identical 迁移）

- 资产：BTCUSDT / ETHUSDT / BNBUSDT / SOLUSDT（4 个）。
- 策略：V2 的 S1/S2/S3，**参数网格逐字不变**（registered_v2.PREREGISTERED_V2）：
  - S1: band∈[0,0.005,0.01] × stop∈[0.03,0.06]
  - S2: rsi_buy∈[30,35] × rsi_sell∈[65,70]
  - S3: fng_low∈[20,25] × fng_high∈[75,80]
- 本轮新增：M4 时序动量（registered.py 已有，grid: window∈[48,72,120] × threshold∈[0,0.02]），
  作为"先验的长-only 基准在新资产上是否成立"的对照。这是已有策略，非新设计。
- 总实验：4 资产 × 4 策略 = 16 条（runner 按 策略×资产 记 1 条，网格在门内展开）。
- allow_short：S1/S2/S3 用 True（与 V2 一致）；M4 长-only（信号本身无 SHORT）。
  **Runner 统一 allow_short=True**；M4 无 SHORT 信号故不受影响。

## 4. 门槛（完全复用，不改）

与 V2 完全相同：G1(plateau≥0.5, train_net>0, 非少数交易) / G2(perm p<0.05) /
G3(walk-forward 全正且≥2折 VALIDATED) / G4(对称 perm p<0.05) / PBO(CSCV≤PBO_MAX) /
DSR(≥0.95, 实际矩)。`pipeline.py` 在 V2 冻结 commit 后 git diff 为空，本轮不改。

## 5. OOS 协议（冻结）

- 每资产 72/28 切分；1000 permutation（smoke 100）；walk-forward 3 折。
- 参数严格训练段最优，OOS 只验证。
- 任何门失败即淘汰，不重试、不换参。NO_SURVIVOR 就如实写。
- **禁止**：看结果后挑资产/挑策略/调网格/换数据/降门槛。违反即实验作废。

## 6. 排除项（数据/引擎不支持）

- 真横截面轮动：Context 单 symbol，需改冻结引擎 → 排除。
- 其他周期（1h/1d）：无原始数据 → 排除。
- 改冻结引擎/成本模型/门槛 → 排除。

## 7. 成功/作废标准

- 成功：≥1 条通过全部六门，且独立 verifier 确认预注册 SHA 未变、门槛未降、identical 迁移（参数未调）。
- 作废：任何 OOS 结果后修改本文档/网格/门槛/数据；独立 verifier 判定漂移；针对新资产调参。

## FROZEN_SHA256

由 `PREREGISTRATION_V3.freeze.json` 外部锚定（避免自指）。冻结后本文档一字不改；
如需变更，新建 PREREGISTRATION_V4.md 并重新冻结。
