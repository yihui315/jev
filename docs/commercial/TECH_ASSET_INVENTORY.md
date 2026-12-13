# JEV 技术资产盘点（只读实测）

- 生成时间：2026-12-03 11:0x CST
- 性质：**只读核查**，未修改任何产品代码、冻结锚点、GREEN 4758、发布分支
- 用途：商业化可行性判定，回答"现有能力哪些能直接收费交付"

## 1. 分支与工作树身份（禁止混用）

| 身份 | HEAD | 角色 | 是否商业化落点 |
|---|---|---|---|
| `feat/jev-trading-workbench`（主 worktree `D:/jev`） | `e5e34ff` | V4.1 交易工作台；**无真实回测引擎**，交易页 mock 驱动 | 否 |
| `feature/jev-research-factory`（worktree `D:/jev_worktrees/research_factory`） | `87fa1b5` | **全部可运行量化能力所在** | **是（新商业分支从此处切出）** |
| `release/jcc-v1.3-final` 远端 | `b8b2e60` | JCC v1.3 发布（Merge PR#4 cloudflare-staging） | 否，仅发布参考 |
| `release/jcc-v1.3-final` 本地 | `cb35fba` | 比远端落后 28 提交 | 否，注意分叉 |
| `feature/jev-v2-ops-integration`（`v2ops`） | `6d2e139` | V2 ops 独立线 | 否 |
| **新建 `feat/quantproof-mvp`** | `87fa1b5` | JEV QuantProof 商业交付分支 | **是** |

冻结锚（`BASELINE_IDENTITY_MATRIX.json` 详载）：`401a3f0`=scripts freeze、`4925bb4`=v1.1 GO 重签、`9bfcc8d`=v1.3 product freeze、`3a382de`=v1.3.5 relocation。**全部未改动**。

## 2. 真实可运行的量化能力（实测）

所有路径根：`D:/数据分析/jev_quantproof/apps/command_center_3d/research_factory/`（商业分支内副本）。

| 能力 | 文件 | 状态 | 商业化用途 |
|---|---|---|---|
| 确定性回测引擎（SHA 锁定 `0a7288ec…`） | `engine/engine.py`、`vendor/backtest_engine.py` | **实测 PASS** | 深度验证核心；`simulate()` 事件驱动、次根开盘成交、单边成本 0.15% |
| OOS / walk-forward | `vendor/backtest_engine.py::walk_forward_oos` | 历史通过 | OOS 分析交付 |
| 性能指标（win_rate/PF/Sharpe/Sortino/MDD/Wilson CI） | 同上 `_summarize()` | **实测 PASS** | 报告核心指标 |
| 手续费滑点压力测试 | 同上 `_slippage_sensitivity(extra_bps=(0,5,10,20,50))` | 历史通过 | 压力测试交付 |
| Monte Carlo 回撤 | 同上 `_monte_carlo()` | 历史通过 | 风险暴露交付 |
| CSCV-PBO + DSR | `gates/cscv_dsr.py`（11/11 数学实测 PASS） | **实测 PASS** | 过拟合量化，差异化卖点 |
| 四道统计门禁 | `gates/pipeline.py`（G1–G4 + PBO + DSR） | 历史通过 | 体检判定框架 |
| 数据加载/溯源校验 | `data/loader.py` | **实测 PASS** | 数据完整性检查 |
| 策略库（5 代） | `strategies/registered*.py` | 实测可导入 | 演示报告 |

**本次实测证据**：`TrendFollow` / BTCUSDT 4h / 2400 bars，`deterministic_selfcheck` PASS，双次 SHA=`30bda571…`；产出 `n_trades=36, max_drawdown=0.1651, net=-0.0928`。这证明引擎**真能跑**，但结果是负收益——符合"不包装成盈利产品"的合规要求。

## 3. 能力缺口（必须新建，非继承）

| 缺口 | 现状 | 处置 |
|---|---|---|
| PDF 报告生成 | 全库无 reportlab/fpdf/weasyprint/jspdf | 新建：HTML 模板 + Chrome headless `--print-to-pdf`（Chrome 已实测存在，零新依赖）|
| 产品页（中英） | 交易页为 mock TSX | 新建独立静态双语页 |
| 订单/报告管理 | 仅 paper ledger HMAC，无客户订单 | 新建 SQLite 订单表 |
| 支付入口 | 全库无 Stripe/Alipay/WeChat Pay 计费 | **仅准备支付链接方案，不绑定收款账户**（授权边界）|
| 客户上传入口 | 仅内部 JSON/CSV 加载器 | 新建上传 API + 完整性校验封装 |
| 使用说明/隐私/条款 | 无 | 新建 |

## 4. 测试证据分级（执行令第 4 点）

- **本次实测**：引擎 selfcheck、CSCV/DSR 数学 11/11、模块可导入、Chrome 存在、远端/本地分支 SHA。
- **历史通过**（不继承为当前 HEAD 通过，仅作能力存在证据）：四门 acceptance、walk-forward、压力测试、采集器测试。
- **未验证**：commercial verdict stub、trading_api.mjs worker、v45 collector。
- **环境阻断**：daemon 注册（schtasks.exe 被安全策略拦截）。
- 原则：**不把任何历史/其他 HEAD 的测试通过记录当作当前商业分支的通过证据**。MVP 的每个功能都要在新分支上重新真实测试。

## 5. 结论

技术资产足以支撑"策略体检 + 深度验证"两类付费产品的 MVP。商业化落点在 `feat/quantproof-mvp` 分支，核心引擎复用冻结版本（不修改），缺口以零新依赖方式补齐。首笔收入的实现不以"找到盈利策略"为前提——卖的是**验证与审计能力**，而非策略收益承诺。
