# M9 故障回滚方案

> 发布候选 `wtip-v1.2.0-rc` · git HEAD `b1eecc4` · 生成时间 2026-12-14
> 本方案是发布候选的配套交付物，不触发任何实际发布操作。

## 回滚原则

1. **账本优先**：任何回滚不得破坏交易账本（`trading_desk.sqlite`）的完整性。
2. **可验证**：回滚后必须能通过全量测试 + typecheck + build + 账本重放。
3. **可追溯**：每次回滚记录触发原因、回滚到的版本、验证结果。

## 回滚层级（从快到慢）

| 层级 | 触发条件 | 回滚方式 | 恢复时间 |
|---|---|---|---|
| L1 服务回滚 | 单服务异常（如 autopilot crash loop） | `supervisor-ctl restart` 或杀进程重启 | 秒级 |
| L2 代码回滚 | 新版本引入 bug | `git revert` / `git reset --hard` 到上一稳定 HEAD | 分钟级 |
| L3 数据回滚 | 账本/数据库损坏 | 从 `runtime/backups/*.sqlite` 恢复（VACUUM INTO 备份） | 分钟级 |
| L4 全量回滚 | 依赖/环境/系统级故障 | 从 Git Bundle 恢复源码 + 数据库备份 + 重建依赖 | 小时级 |

## L1 服务回滚（最常见）

```bash
# 查看服务状态
node scripts/supervisor/daemon/supervisor-ctl.mjs status

# 停止异常服务
node scripts/supervisor/daemon/supervisor-ctl.mjs stop "rollback-reason"

# 重新启动
node scripts/supervisor/daemon/supervisor-ctl.mjs start
```

**风险锁保护**：自动恢复不得解除风险锁（`risk lock` 仅人工/授权解除）。若回滚触发风险锁，需人工确认后解除。

## L2 代码回滚

```bash
# 记录当前 HEAD（回滚前必须）
git rev-parse HEAD > /tmp/pre-rollback-head.txt

# 回滚到上一稳定版本
git revert <bad-commit>   # 保留历史（推荐）
# 或 git reset --hard <last-good-head>  # 丢弃历史（慎用，需确认）

# 验证
npx tsc --noEmit && npm run build
```

**纪律**：优先 `git revert`（保留历史，可审计）；`git reset --hard` 仅在确认无未提交工作且明确需要时使用。

## L3 数据回滚

```bash
# 查看可用备份（VACUUM INTO 产生的）
ls -la apps/command_center_3d/server/runtime/backups/*.sqlite

# 恢复前备份当前（坏）状态
cp apps/command_center_3d/server/runtime/trading_desk.sqlite \
   apps/command_center_3d/server/runtime/trading_desk.sqlite.pre-rollback-$(date +%s)

# 从备份恢复（选最近一个完整备份）
cp apps/command_center_3d/server/runtime/backups/trading_desk_backup_<latest>.sqlite \
   apps/command_center_3d/server/runtime/trading_desk.sqlite

# 验证账本重放
node scripts/m1_replica_migration_rehearsal.mjs
```

**关键约束**：恢复前必须先备份当前（坏）状态，保留现场供审计。绝不直接覆盖。

## L4 全量回滚（Git Bundle + 数据库）

```bash
# 1. 从 Git Bundle 恢复源码（bundle 是完整的 git 历史快照）
git clone wtip-v1.0-rc1.bundle /tmp/wtip-restore
# 或 git bundle verify 确认 bundle 完整后 checkout 目标版本

# 2. 恢复数据库（见 L3）

# 3. 重建依赖
cd /tmp/wtip-restore && npm ci

# 4. 全量验证
npx tsc --noEmit && npm run build && npm test
```

## 回滚决策清单（任何回滚前必查）

- [ ] 是否记录了当前 HEAD 和账本哈希？
- [ ] 是否备份了当前（坏）状态（不覆盖）？
- [ ] 回滚目标版本是否确认（非猜）？
- [ ] 回滚是否会影响风险锁（risk lock）？
- [ ] 回滚后是否跑全量验证（typecheck + build + 测试 + 账本重放）？
- [ ] 回滚原因是否记录到运行日志？

## 已准备好的回滚资产

| 资产 | 位置 | 状态 |
|---|---|---|
| Git Bundle | `docs/terminal-replica/release/wtip-v1.0-rc1.bundle` | ✅ 存在（17MB） |
| 数据库备份 | `server/runtime/backups/*.sqlite` | ✅ 3 个（VACUUM INTO） |
| 引擎+迁移哈希 | `f9ddc556...` | ✅ 发布候选已记录 |
| 回滚 ADR | `docs/ADR/ADR-0006-version-control-and-rollback.md` | ✅ 存在 |
