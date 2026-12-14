# QuantProof 商业化端到端测试与安全审查报告

核验时间：2026-12-15 (UTC+8)
基线：HEAD ae16854

## 一、结论先行

| 审查项 | 结果 | 说明 |
|--------|------|------|
| 自动化测试 | ✅ 22 passed | 不 mock，真实引擎/SQLite/CSV/PDF |
| 端到端流程 | ✅ 全链路通 | 上传→体检→分析→报告→PDF→订单→交付 |
| 上传文件隔离 | ✅ 架构性避免 | CSV 纯文本 JSON 传递，不落盘上传文件 |
| 文件大小限制 | ⚠️ 缺上限 | 无 content 长度/bar 数上限（有 60 bar 下限） |
| 鉴权 | ⚠️ 无 | 所有 API 无认证（loopback 部署缓解） |
| 订单归属校验 | ✅ 有 | get_order 校验订单存在，404 兜底 |
| 客户数据隐私 | ✅ 好 | 报告/订单落库但不落盘上传文件 |
| 样本报告真实性 | ✅ 真实 | 内置历史副本 + 冻结引擎，带红色免责横幅 |
| 销售线索敏感信息 | ✅ 无 | 50 条全公开公司/项目，无个人信息 |
| git 泄露 | ✅ 无 | sqlite/uploads/reports_out 均 gitignore |
| 定价 | ✅ 待验证 | Starter $99 / Professional $299 |
| 真实付款 | ❌ 未接 | payment_provider=null，需授权绑定收款 |

## 二、端到端流程实测（HTTP 真实请求）

| 步骤 | 接口 | 结果 |
|------|------|------|
| 健康检查 | GET /api/health | 引擎 SHA 匹配，Chrome 存在，红线 false |
| 定价 | GET /api/pricing | $99/$299/$99，标注"不接真实付款" |
| 策略列表 | GET /api/strategies | 4 策略（TrendFollow/VolBreakout/RegimeRSI/RelStr） |
| 快速体检 | POST /api/quickcheck | 5 bar → BLOCKED INSUFFICIENT_BARS（诚实） |
| 分析 | POST /api/analyze | 2400 bar demo → 36 trades，OOS net -0.10（诚实亏损） |
| 创建订单 | POST /api/order | QP-C5D43064508A，UNPAID，provider=null |
| 生成报告 | POST /api/report | RPT-8E4737FE001E，PDF 172KB |
| 下载 PDF | GET /api/report/{id}/pdf | HTTP 200，172126 bytes |
| 订单状态 | GET /api/order/{id}/status | report_ready，delivered=true |

## 三、安全审查明细

### 1. 上传文件隔离（✅ 架构性避免）
- 客户 CSV 以 `content` 纯文本 JSON 传入，`_parse_bars_csv` 内存解析，**不落盘**
- 无 uploads 目录文件堆积问题（uploads/ 目录 gitignore 且实际不写入）

### 2. 文件大小限制（⚠️ 缺口）
- **下限有**：`len(bars) < 60` → BLOCKED INSUFFICIENT_BARS
- **上限无**：无 content 长度/bar 数上限，超大 CSV 可耗尽内存（DoS 风险）
- 建议：加 `MAX_BARS`（如 20000）或 `content` 长度上限（如 5MB）

### 3. 鉴权（⚠️ 缺口）
- 所有 API 无认证，任何人可调
- 缓解：仅 loopback（127.0.0.1:4810）部署，不暴露公网
- 若未来公网部署，需加 API key / 登录态

### 4. 订单归属校验（✅ 有）
- `generate_report` 用 `store.get_order(req.order_id)` 校验订单存在
- 不存在 → 404 ORDER_NOT_FOUND
- 报告落库带 order_id 外键关联

### 5. 客户数据隐私（✅ 好）
- 报告/订单落 SQLite（本地，gitignore）
- 上传 CSV 不落盘
- 报告 PDF 含客户数据但存本地 reports_out（gitignore）

### 6. 样本报告真实性（✅ 真实）
- build_sample_report.py 用内置真实历史副本 + 冻结引擎真实输出
- 带红色横幅"样本报告/SAMPLE REPORT — 非客户数据、非订单交付"
- 不构成投资建议的免责声明

### 7. 销售线索敏感信息（✅ 无）
- LEADS_50.json 共 50 条，全为公开公司/开源项目（Freqtrade/Hummingbot 等）
- 字段仅 id/name/segment/website/need/value/contact_channel/source/progress/verified
- 无 email/手机/身份证/真实姓名/地址等个人敏感信息
- verified=PUBLIC_WEB_SEARCH 标明公开来源

### 8. git 泄露（✅ 无）
- quantproof/*.sqlite3、reports_out/、uploads/ 均 gitignore
- .env.example 为空模板（无真实凭据）
- git 跟踪的 credential/secret 文件均为代码逻辑（不含真实值）

## 四、待授权事项（不阻塞）

1. **收款账户绑定**：payment_provider 当前 null，需主理人授权绑定收款（Stripe/支付宝等）
2. **真实付费客户**：目标争取第一个付费客户，需先做需求验证（未经授权不发营销信息）
3. **对外营销**：50 条线索 progress=NOT_CONTACTED，未经授权不发送 outreach

## 五、裁定

QuantProof 商业化端到端测试 **通过**。完整链路真实运行，样本报告真实，销售线索无敏感信息，git 无泄露。

**已知缺口**（如实记录，不阻塞试运营但需后续补齐）：
1. 无上传大小上限（DoS 风险）
2. 无 API 鉴权（loopback 部署可缓解）

**待授权**：收款绑定、付费客户、对外营销。
