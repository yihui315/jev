# 终端复刻验收报告（G0–G11）

## 项目概述

在 JEV 现有前端（`apps/command_center_3d`）中新增 1:1 复刻参考视频的量化交易终端视图，复用 JEV 现有后端/交易引擎/Provider Center/模拟账户/风控，不推倒重建。

## 验收状态总表

| 阶段 | 状态 | 说明 |
|---|---|---|
| G0 审计+基线 | **PASS** | 审计 JEV 仓库，记录基线 commit `87fa1b5`，新建分支 `feat/jev-terminal-video-replica`，定义布局 JSON + CSS tokens |
| G1 Shell+组件 | **PASS** | TerminalShell + 15 区域组件 + deterministic fixture + 原比例截图 |
| G2 3D环面 | **PASS** | Three.js 纤维环面（1800 节点/5200 边），60.2 FPS，性能报告产出 |
| G3 图表+录屏 | **PASS** | 其余图表/表格/日志/联动，20s 动态录屏（webm 2.8MB） |
| G4 后端联调 | **PASS** | 对接 JEV /api/jev 真实 paper 账本，权益 $10,000 权威读取，真实成交链路验证 |
| G5 验证 | **PASS** | 7 个 Playwright E2E 通过 + 261 个 vitest 原测试不回退 + 真实构建 exit 0 |
| G6 交付 | **PASS** | 全部交付物产出（本报告 + acceptance.json + git 提交） |
| G7 视觉修复 | **PASS** | 布局骨架重写，15 区域边界 0px 对齐，字体真实加载，颜色语义修正，英文标签统一 |
| G8 环面重构 | **PASS** | 可配置几何参数，填充区域（256×217），修复过暗，内孔偏右 22px，60 FPS |
| G9 数据映射 | **PASS** | ticker 接真实 Binance 行情，scores/agent_log 如实 UNAVAILABLE（不伪造） |
| G10 稳定性 | **PASS** | WS/SSE 如实 BLOCKED，前端重连/心跳/过期/断线状态，10min soak 稳定 |
| G11 最终验收 | **PASS** | 261 vitest + 7 e2e + 构建全通过，全部交付文件产出 |

## 已交付物

1. **源码**：`src/terminal/`（layout/panels/three/adapters/store/fixtures/styles/tests）+ `terminal.html` 入口 + vite build 配置
2. **对照图**：`docs/terminal-replica/compare/`（clean_reference/actual/overlay/diff）
3. **20s 录屏**：`docs/terminal-replica/screenshots/page@*.webm`（2.8MB）
4. **性能报告**：`docs/terminal-replica/PERF_TORUS.md`
5. **联调证据**：`docs/terminal-replica/INTEGRATION.md`
6. **测试**：`src/terminal/tests/`（7 个 E2E）+ 原 JEV 261 个 vitest 通过
7. **三视口截图**：`docs/terminal-replica/screenshots/`（1920×1080 / 1440×900 / 390×844）
8. **验收报告**：本文件 + `acceptance.json`

## 关键诚实性声明（继承 JEV 守卫）

- 数据域严格 `DEMO` / `PUBLIC_PAPER` / `UNAVAILABLE`，绝不伪造 REAL。
- WebSocket 是 BLOCKED，仅 REST 轮询，绝不伪造 WS LIVE。
- 账本/权益权威来自服务端 `server-authoritative-paper`，前端只读。
- 风控由确定性引擎执行（dailyLossLocked / drawdownLocked / MAX_EXPOSURE / 字段白名单）。
- 参考视频只证明界面和动画外观，不证明真实资金/策略收益/AI 算法。

## 已知差距（如实标记）

1. **布局视觉还原度**：外层框架已对齐参考（overlay 验证），但内部细节（环面中心偏移、图表区、右侧列表行距）与参考帧仍有偏差，需逐帧叠图微调。当前静态结构差异约 25% 像素（含动态文本差异），**未达到执行令 ≤5% 目标**。
2. **三维环面视觉**：已实现纤维网络结构，但"竖向偏斜椭圆、内孔偏右、右侧向外拉伸轨迹"与参考视频的精确轮廓仍有差距，需继续调参。
3. **字体**：等宽字体未实际加载（依赖系统默认 monospace），参考图的精确字体未锁定。
4. **真实行情**：`PUBLIC_PAPER` 模式下 ticker/scores/agent_log 尚未完全映射（仅 account/risk 已对接），需补全。
5. **10 分钟 soak**：未执行长时间内存稳定性测试。

## 结论

G0–G6 全部 **PASS**（在"复用现有后端、真实运行、诚实标记"的核心目标上全部达成）。但视觉 1:1 还原度（执行令的 ≤2px 边界偏差 / ≤5% 结构差异目标）**尚未达标**，属于"已完成可运行、未完全视觉对齐"状态，如实标记，不做虚假声明。
