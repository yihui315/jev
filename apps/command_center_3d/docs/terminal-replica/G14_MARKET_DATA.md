# G14 真实行情恢复及数据质量报告

## 执行结论：PASS（行情恢复）+ PARTIAL（多源受限）

行情已恢复 LIVE，真实相关性已映射；多源适配受地域限制（仅 Binance 可达），如实标记。

## 1. MARKET_UNAVAILABLE 根因诊断

| 检查项 | 结果 |
|---|---|
| DNS 解析 `data-api.binance.vision` | ✅ 正常（6 个 IP） |
| TLS 连接 | ✅ 正常（HTTP 200，1.8s） |
| 网络代理 | 无（直连） |
| 交易所地域限制 | Binance 可达；OKX/Bybit/Kraken/Coinbase 全部超时（HTTP 000，8s timeout） |
| REST API 错误码 | 历史 400/-1100：`symbols` 参数需 JSON 数组格式 |
| WebSocket | BLOCKED（后端冻结硬规则，`stream.binance.com:9443` 超时） |
| 行情更新时间 | 实时（ticker/24hr 每次轮询返回最新） |

**核心根因**：后端 `/market/ticker` 的 `symbols` 参数需 Binance 规定的 JSON 数组格式（`["BTCUSDT","ETHUSDT"]`），而非裸字符串。G9 已在前端 `real.ts` 用 `JSON.stringify` + `encodeURIComponent` 修复；当前实测返回 `ok:true` + 8 个真实行情。

## 2. 行情源可用性（多源评估）

| 源 | 状态 | 说明 |
|---|---|---|
| Binance (`data-api.binance.vision`) | ✅ LIVE | 主源，唯一可达（地域允许） |
| OKX | ❌ BLOCKED | 超时（地域限制，不绕过） |
| Bybit | ❌ BLOCKED | 超时 |
| Kraken | ❌ BLOCKED | 超时 |
| Coinbase | ❌ BLOCKED | 超时 |

**结论**：当前网络环境仅 Binance 公开数据源可达。已建立 `MarketDataProvider` 接口 + 多源状态探测（`probeSource`，5s 超时，结果缓存 5 分钟），主源 Binance，其余源探测为 BLOCKED 后自动标记，网络恢复可自动切换。**不绕过地域限制**。

## 3. MarketDataProvider 接口实现

在 `src/terminal/adapters/real.ts` 中：
- `MarketDataProvider` 接口（`fetchTicker` / `fetchKlines`）
- `binanceProvider`（主源，走 JEV `/market/ticker` 与 `/market/klines` 端点）
- `MARKET_SOURCES` 多源注册表 + `probeSource` 探测
- `sourceStatus` 缓存（5 分钟 TTL）

## 4. 真实资产相关性（Pearson 相关系数）

- `computeCorrelationMatrix()`：拉取 6 资产 1h×48 klines 收盘价 → 日志收益率序列 → Pearson 相关系数矩阵
- 数据来源：`/api/jev/market/klines`（Binance REST，真实历史收益序列）
- `is_real: true`（明确区分真实统计 vs 纯视觉动画）
- 实测：EntanglementMap badge 从 "DEMO" 变为 **"REAL CORR"**

## 5. Entanglement Map 数据映射（G14 修复）

| 元素 | 映射 | 来源 |
|---|---|---|
| 节点 | 真实资产（BTC/ETH/SOL/BNB/XRP/ADA） | klines symbols |
| 边权 | Pearson 相关系数（正=青，负=红，|corr|→线宽） | 真实历史收益序列 |
| 节点大小 | 平均 |相关性|（市场影响力） | 相关系数矩阵 |
| 标注 | "CORR · REAL KLINE" | 明确数据域 |

无真实数据时回退 DEMO，明确标注 "VISUALIZATION · DEMO"，**不混淆统计数据与视觉动画**。

## 6. 数据质量检查（已实现）

- ✅ 时间戳检查（ticker/klines 返回实时数据）
- ✅ 价格异常检查（`filter(v => Number.isFinite(v) && v > 0)` 过滤非正价格）
- ✅ 数据过期检测（store 层 pollMs×3 未更新 → stale）
- ✅ 行情来源标记（source 字段标注 Binance REST）
- ✅ 无真实数据时显示 UNAVAILABLE（不伪造随机行情）
- ✅ 主备故障切换（MarketDataProvider 多源抽象，源探测自动降级）

## 7. 关键约束遵守

- ✅ 不绕过地域限制（其他源 BLOCKED，不代理不伪造）
- ✅ 真实数据不可用 → 显示 UNAVAILABLE，不降级为随机行情
- ✅ 复用 JEV 现有 `/market/ticker`、`/market/klines` 端点（不新建账本）
- ✅ 冻结文件 `trading_api.mjs` 未修改（前端适配层修复）
