# JEV 终端复刻（Terminal Replica）

本项目在 JEV 现有前端（`apps/command_center_3d`）中新增一个 **1:1 复刻参考视频的量化交易终端视图**，复用 JEV 现有后端/交易引擎/Provider Center/模拟账户/风控，不推倒重建。

## 入口与目录

- 入口：`terminal.html` → `src/terminal/main.tsx`
- 目录：`src/terminal/{layout,panels,charts,three,adapters,store,fixtures,styles,tests}`

## 数据契约

统一数据 schema 见 `src/terminal/adapters/contracts.ts`。金额为十进制字符串（Decimal 语义）。数据域严格：`DEMO` / `PUBLIC_PAPER` / `UNAVAILABLE`，绝不伪造 REAL。

- **DEMO 模式**（默认）：`adapters/fixture.ts` 提供 deterministic seeded 数据。
- **PUBLIC_PAPER 模式**：`adapters/real.ts` 对接 JEV 现有 `/api/jev` adapter（`server/trading_api.mjs`，内部 import 冻结的 `paper-server.mjs` + D1 账本）。

## 关键约束（继承 JEV 后端诚实性守卫）

- WebSocket 是 BLOCKED，只支持 REST 轮询；绝不伪造 WS LIVE。
- 账本/成交/权益权威来自服务端；前端只读，绝不自行结算。
- 风控由确定性引擎执行，AI 无绕过权限。

## 布局坐标

`src/terminal/layout/layout.json`（参考画布 512×632，设计画布 1536×1896）。

## 视觉 tokens

`src/terminal/styles/tokens.css`（主背景 #0B0C15，面板 #0D0E17，线 #242638 等）。

## 运行

```bash
cd apps/command_center_3d
npm install
npm run dev        # 打开 http://127.0.0.1:4781/terminal.html
```

## 验收

- 参考帧：`../../../../../../wtip/docs/reference/01|02|03.png`（外部提供的 512×632 抽帧）
- 对比图：`docs/terminal-replica/compare/`（clean_reference / actual / overlay / diff）
- 验收报告：`docs/terminal-replica/ACCEPTANCE.md` + `acceptance.json`
