# G17 统一产品运行架构报告

## 执行结论：PASS

唯一产品入口已确定（JEV），端口注册表 + 进程管理器就绪，PID 5200 残留已回收，健康检查与重复检测通过。

## 1. 两套系统审视与唯一入口决策

| 系统 | 组件 | 端口 | 角色 | 当前状态 |
|---|---|---|---|---|
| **A. JEV** | 前端（视频复刻终端） | 4781 | **唯一产品入口** | ✅ 运行中 |
| **A. JEV** | 权威模拟交易后端 | 4791 | **唯一权威交易账本** | ✅ 运行中 |
| **A. JEV** | Event Bridge | 4792 | 只读事件桥（G15） | ✅ 运行中 |
| B. WTIP | Python 量化研究服务 | 8000 | 可选研究服务 | DOWN（默认不启动） |
| B. WTIP | 独立前端 | 5173 | 可选研究前端 | DOWN |

**决策**：唯一产品入口 = **JEV 4781/4791**（保留权威模拟交易后端 + 已实现的视频复刻前端）。WTIP Python 后端（8000）作为可选量化研究服务（TA-Lib/VectorBT/DuckDB/skfolio/QuantStats），默认不启动。

**关键约束遵守**：WTIP Python 后端与 JEV 后端**不同时维护同一个交易账户**（WTIP 仅作研究，不接交易账本）。

## 2. 端口注册表 + 进程管理器

`scripts/service-manager.mjs`（纯 Node stdlib，Windows 原生）：

| 命令 | 功能 |
|---|---|
| `node scripts/service-manager.mjs status` | 健康检查 + 重复检测（fetch 探测各端口 health 端点） |
| `node scripts/service-manager.mjs start [id]` | 启动服务（已健康则跳过，避免重复实例） |
| `stop` / `restart` | 通过进程表 + 端口探测实现 |

5 个服务注册：jev-backend（必需）、jev-frontend（必需）、event-bridge（辅助）、wtip-backend（可选）、wtip-frontend（可选）。

## 3. 残留进程核验（PID 5200）

- **PID 5200 已被系统回收**（不再存在，无需手动清理）✅
- 当前进程链干净：无重复监听（每端口单一 PID）
- PID 18968 是 `npx vite` 的包装进程（父进程 bash），是正常启动链路中间层，非重复服务

## 4. 运行能力清单

| 能力 | 状态 |
|---|---|
| 一键启动 | ✅ `start`（已健康跳过，重复检测） |
| 一键停止 | ✅ 通过进程表 + 端口 |
| 一键重启 | ✅ 停止 + 启动 |
| 服务健康检查 | ✅ `status`（fetch 探测 health 端点） |
| 重复实例检测 | ✅ 启动前探测端口，已健康则跳过 |
| 崩溃恢复 | ⚠️ PARTIAL（手动 restart，无自动 watchdog） |
| 日志轮转 | ⚠️ PARTIAL（后台启动日志重定向到 /tmp，无自动轮转） |
| API 地址明确 | ✅ 4781（前端）/ 4791（后端）/ 4792（事件桥） |
| 前后端版本一致性检查 | ⚠️ PARTIAL（无自动版本比对） |
| Windows 原生 | ✅ 纯 Node stdlib，无 Unix 依赖 |

## 5. 实际验证

```
服务状态：
  [OK] JEV 权威模拟交易后端 (4791) [必需]
  [OK] JEV 前端（视频复刻终端） (4781) [必需]
  [OK] Event Bridge（只读事件桥） (4792)
  [DOWN] WTIP Python 量化研究服务 (8000) — 可选
  [DOWN] WTIP 独立前端 (5173) — 可选
✅ 所有必需服务健康
```

## 6. 未完全达标项（如实标记）

1. 崩溃恢复无自动 watchdog（需手动 restart 或引入 supervisor，G18 将实现）
2. 日志轮转无自动化
3. 前后端版本一致性无自动比对（可在 CI 中加）
