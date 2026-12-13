# M9 发布证据清单（Release Evidence Manifest）

- 生成时间：2026-12-13
- 源码锚点（HEAD）：`8d622c02df111d94d465f8cf527f17bff9080b58`
- 分支：`feat/jev-terminal-video-replica`
- 状态：**证据汇总（非正式发布）**。正式生产发布需主理人授权。

## 一、里程碑证据汇总

| 里程碑 | 状态 | 证据 | 提交 |
|---|---|---|---|
| M0 引擎权威 | PASS | 引擎双路径归一化 SHA 一致 + 收编仓库内 + health 报告 engine_sha256 | 4c0332e/d66077b/b69540a/cfe94e6 |
| M1 数据库治理 | PASS | 0001-0007 迁移清单 + 真实副本演练 25 PASS + VACUUM INTO 备份 | — |
| M2 组合风控 | PASS | 数据诚实性修复 + 6 项闭环验证 + 集成/链路测试 | 5e2ddad |
| M3 研究工厂 | PASS | 真实 Binance 数据 5 策略 completed + worker-resilience 14 PASS | 2f9821c |
| M4 Champion-Challenger | PASS | 生命周期状态机 + 四验收 + 30 PASS | f5d307e |
| M5 Provider 核验 | PASS | 四态标记 + 证据链 + 25 PASS | 6961f2e |
| M6 前端 | NOT_STARTED | 待扩展六大入口 | — |
| M7 长期运行 | PARTIAL | Supervisor 21 PASS（代码完成，真实常驻需授权） | c6f5eec/05af3a6 |
| M8 30天验证 | IN_PROGRESS | 1/30 天（真实时间等待，不阻塞） | — |

## 二、依赖安全审计结论

- 生产运行时：**零第三方 npm 依赖**（server/engine/supervisor 全部 node: 内置模块）
- 6 个漏洞（2 Critical + 2 High + 2 Moderate）全部位于 devDependencies
- 详见 `docs/M9_DEPENDENCY_AUDIT.md`
- 处置：升级 vitest/vite/postcss 到无已知 Critical/High 版本（不阻塞，仅工具链）

## 三、硬约束合规确认

| 约束 | 状态 |
|---|---|
| HUMAN_PUBLISH_GATE（人工发布闸门） | 未破坏（自动发布全程阻断） |
| ReferenceInput.url 仅记录不触网 | 未破坏 |
| 冻结引擎 + 冻结 QA 基础设施 | 未破坏（engine_modified=false） |
| 组合风控 fail-closed | 未破坏（数据诚实性修复后更严格） |
| AI 不得自签准入 | 已落地（M4 SIGNING_ROLES 白名单） |
| AI 输出恒 ADVISORY | 已落地（M5 assertAdvisoryOnly） |

## 四、待授权/待完成清单（诚实标注）

| 项 | 状态 | 说明 |
|---|---|---|
| 正式生产发布 | 需授权 | 涉及真实资金/生产账本，需主理人授权 |
| M7 真实常驻启动 | 需授权 | 系统级开机任务 |
| M6 前端六大入口 | NOT_STARTED | P2，代码任务可继续 |
| M8 30天验证 | 真实时间 | 依赖时间流逝，不可加速 |
| devDependencies 升级 | 可执行 | vitest/vite/postcss 升级 |

## 五、结论

M0-M5 六个里程碑 PASS，M7 PARTIAL，M8 进行中（真实时间）。生产运行时零第三方
依赖、零可达 Critical/High 漏洞。**技术准入（NO-GO 解除）已基本满足，但正式
发布仍需主理人授权 + M6/M7/M8 收口。**
