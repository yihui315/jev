# R1 干净 worktree 重建验证（P0-5 证据）

> 结论：PASS（在显式执行 bootstrap 环境引导之后）。
> 诚实边界：干净 worktree 不能"开箱即跑"——`vendor/` 与 `data/*.json` 按设计不入库，
> 必须先跑 `bootstrap.py` 恢复。这不是缺陷，但必须作为重建前置步骤如实记录。

## 验证环境
- 干净 worktree：`D:/jev_worktrees/r1_clean_verify`（`git worktree add --detach d7d0369669d2e5da950c41bc2976b9e592c7e7b1`）
- 基线：`d7d0369`（feature/jev-research-factory 首次提交，未含本轮 P0 修改）
- Python：`/d/jev/.venv/Scripts/python.exe`（yaml 6.0.3 / pydantic 2.13.5）
- 日期：2026-11-18

## 重建步骤与结果

### 1. 初次尝试（未 bootstrap）—— 暴露前置条件
- `bootstrap.py` 当时版本只 vendor 引擎，不恢复数据/目录。
- 直接跑 `run_r1_selfcheck.py`：`FileNotFoundError: DATA_MISSING: BTCUSDT_4h.json`。
- 结论：干净 worktree 缺少被 gitignore 的 `data/*.json` 与 `reports/` 目录。

### 2. 修复根因（bootstrap 增强，仅环境准备逻辑，不碰冻结引擎/门禁）
- `bootstrap.py` 新增：
  1. `--data-source` 参数，从已验证源二进制复制 4 个数据文件并逐文件 SHA256 校验；
  2. 创建运行时目录 `reports/`、`ledger/`（空目录不入库）。
- 引擎 vendor 逻辑与 SHA 常量完全不变：
  - `backtest_engine.py` SHA=`0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b`
  - `strategies.py` SHA=`1cb505bc3007780698b6625c2fb7b31bcef7b2405cc7e79f7cdfaf058d0d86e0`

### 3. 完整重建（增强 bootstrap 后）
```
$ python bootstrap.py
OK backtest_engine.py sha256=0a7288ec...
OK strategies.py sha256=1cb505bc...
DATA BTCUSDT_4h.json: RESTORED sha256=b03466fc12ffd50f38a595ea554dc764b9de550674a82c718d41261fdc8e15c2
DATA ETHUSDT_4h.json: RESTORED sha256=b93b0979f782dbfd778150ba61ccf66c081628e6cc3a5ec1e92b3c328d38c583
DATA fng_daily.json: RESTORED sha256=ed1321e10a3f44f0d75c6327327581ee509364fe688f3b53fefc60e680c29b50
DATA fetch_manifest.json: RESTORED sha256=1928796ee72168df3924c92c9c1bec0f489444ef8d3850b04417143c2cd34aae
RUNTIME_DIR reports: OK
RUNTIME_DIR ledger: OK
BOOTSTRAP_PASS
```

### 4. R1 自检（干净 worktree）
```
$ python run_r1_selfcheck.py
R1_PASS = True
 - manifest_sha256 = PASS
 - determinism_BRC20_RSI_MR_BTC = PASS
 - new_strategies_runnable = PASS
```

## 事实边界
- 数据文件 SHA 全部与已验证源一致（二进制复制，无 CRLF 转换）。
- 冻结引擎 SHA 校验在导入时强制，任何改动都会拒绝运行。
- 本验证只证明"R1 在干净环境可重建且自检通过"，**不代表**发现盈利策略、
  不代表跨会话守护可用（R3 仍 PARTIAL）、不代表 AI 研究员已实证（P0-2 BLOCKED）。
- 验证 worktree `r1_clean_verify` 为临时验证用途，不构成交付分支；未 push/merge/deploy。
