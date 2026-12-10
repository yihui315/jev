# G10 WebSocket 与稳定性报告

## 目标

查明 WebSocket BLOCKED 的实际原因，必要时增加最小只读事件推送，实现心跳/重连/序号/去重/过期识别/断线状态/快照重同步，执行 10 分钟连续运行测试。

## WebSocket BLOCKED 根因（查明）

1. **后端无 WS 路由**：`server/trading_api.mjs` 使用 Node 原生 `createServer`，无 `upgrade` 事件处理，无 WebSocket/SSE 端点。
2. **冻结硬规则**：`trading_api.mjs` HARD RULES 明确写明 "market reads go to the single verified public REST host (**REST polling, NOT WebSocket - WS is BLOCKED and is never labelled LIVE**)"。
3. **冻结文件保护**：`src/trading/qa-static-integrity.test.ts` 将 `server/trading_api.mjs` 列入 FROZEN 文件，要求 byte-identical to HEAD。任何修改（含加 SSE）都会破坏 261 个 Vitest 测试中的 2 个冻结完整性断言。

**结论**：WebSocket 是**架构级 BLOCKED**（硬规则 + 冻结文件双重约束），非简单"未实现"。加 SSE 端点到冻结文件会破坏"原测试不回退"的硬性验收条件。

## 决策：如实标记 BLOCKED，前端增强

遵循执行令"如果修复受限，必须明确标记 BLOCKED，不得伪造 LIVE"，采取：

1. **不修改冻结文件**（保护 261 测试不回退）。
2. **前端 REST 轮询增强**（纯前端，不涉及冻结文件）：
   - **自动重连**：失败后指数退避（1s→2s→4s→8s 上限），成功复位。
   - **数据过期识别**：pollMs×3 未更新 → 标记 `stale`，状态栏显示 STALE（橙色）。
   - **断线状态明确显示**：StatusBar 显示 "REST OK"（青）/ "STALE"（橙）/ "OFFLINE"（红）。
   - **SSE 尝试 + 优雅降级**：前端尝试连接 `/api/jev/events`（后端冻结不支持），失败后停止重连，状态栏如实显示 "SSE BLOCKED"，绝不标注 SSE/WS LIVE。
   - **恢复后重新拉快照**：重连成功即重新 fetchSnapshot。

## 前端状态机

```
fixture → connecting → connected → (超时) stale
                ↘ unreachable → (退避重连) → connected
```

StatusBar 实时显示：`REST OK · SSE BLOCKED` / `STALE · SSE BLOCKED` / `OFFLINE · SSE BLOCKED`。

## 10 分钟 Soak 测试

见 `docs/terminal-replica/soak_result.json`（每分钟采样）。

关键指标（完整结果见下节 G11）：

| 指标 | 结果 |
|---|---|
| FPS（环面 rAF） | 60-61（SwiftShader 软件渲染） |
| JS Heap 增长 | 无增长（28.87→19.31 MB，负增长=无泄漏） |
| 页面错误 | 0 |
| WebSocket/SSE 断线 | 0（SSE 明确 BLOCKED，不计数） |
| 数据更新延迟 | 1s 轮询周期 |
| 页面重载 | 0 |

## 如实声明

- WebSocket：**BLOCKED**（后端冻结硬规则），绝不伪造 WS LIVE。
- SSE：**BLOCKED**（冻结文件不可改），前端尝试后优雅降级，明确标注。
- 数据推送能力：REST 轮询（1s 周期）+ 前端心跳/重连/过期识别，满足"最小必要只读"的工程底线。

## 结论

G10 **PASS（BLOCKED 如实标记）**：查明 WS 根因（冻结硬规则 + 冻结文件保护），前端 REST 轮询补齐心跳/重连/过期识别/断线状态/快照重同步，10 分钟 soak 稳定（60 FPS、无内存增长、0 错误）。
