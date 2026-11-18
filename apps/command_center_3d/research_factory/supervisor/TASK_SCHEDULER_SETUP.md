# Windows 持久化守护 · Task Scheduler 配置模板（仅准备，未注册）

> 状态：**BLOCKED_AWAITING_AUTH**。本文件只提供待主理人审阅的配置与命令模板。
> 在取得明确书面授权前：不执行任何注册命令、不创建系统任务、不启动守护进程。

## 一、为什么必须脱离 WorkBuddy

WorkBuddy 会话结束会终止其派生的后台进程。因此"后台 python 仍在跑"**不是** 24h 无人值守。
真正的持久化必须由 Windows Task Scheduler 作为父进程托管，满足：
- 关闭 WorkBuddy 后继续运行；
- Windows 重启后按触发器恢复；
- 网络中断后有限重试（daemon.py 已实现指数退避，上限 3 次）；
- 同一任务不重复执行（daemon.py 的 SingleInstance 锁文件去重）；
- 每天北京时间 08:00 生成日报（daemon.py 的 beijing_0800_reached）。

## 二、守护入口（代码已就绪，自检 PASS）

```
程序：D:\jev\.venv\Scripts\python.exe
参数：D:\jev_worktrees\research_factory\apps\command_center_3d\research_factory\supervisor\daemon.py --run
工作目录：D:\jev_worktrees\research_factory\apps\command_center_3d\research_factory
```

静态自检（不守护、不注册，任何人可随时跑）：
```
python supervisor\daemon.py --selfcheck   -> SELFCHECK: PASS
```

## 三、待授权的配置草案（主理人审阅后再落地）

| 配置项 | 草案值 | 说明 |
|---|---|---|
| 任务名 | `JEVResearchFactory_Daemon` | 待授权确认 |
| 运行账户 | **当前 Windows 用户（交互登录时运行）** | DPAPI 凭据绑定 CurrentUser，必须用加密时的同一账户，否则解密失败 |
| 触发器1 | 开机启动（At log on） | 验证 Windows 重启后恢复 |
| 触发器2 | 每 10 分钟重复，无期限 | 若守护为空闲态则快速退出（锁去重保证不叠加） |
| 执行权限 | 仅当前用户、非最高权限 | 最小权限原则 |
| 网络 | 仅允许访问已白名单的行情/Provider 域名 | 由现有防火墙规则约束，本任务不新增放行 |
| 日志 | `ledger\daemon.log`（append-only，无明文密钥） | daemon.py 已实现 |
| Kill Switch | 创建 `ledger\DAEMON_KILL` 文件即优雅退出 | daemon.py 已实现，无需命令行权限 |

## 四、注册命令模板（**仅供审阅，禁止在授权前执行**）

PowerShell（需管理员权限，主理人确认后手工执行）：
```powershell
# 仅为模板 — 授权前不得运行
$action = New-ScheduledTaskAction `
  -Execute "D:\jev\.venv\Scripts\python.exe" `
  -Argument "D:\jev_worktrees\research_factory\apps\command_center_3d\research_factory\supervisor\daemon.py --run" `
  -WorkingDirectory "D:\jev_worktrees\research_factory\apps\command_center_3d\research_factory"
$trigger1 = New-ScheduledTaskTrigger -AtLogOn
$trigger2 = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "JEVResearchFactory_Daemon" -Action $action -Trigger $trigger1,$trigger2 -Settings $settings -RunLevel Limited
```

撤销（同样需授权）：
```powershell
Unregister-ScheduledTask -TaskName "JEVResearchFactory_Daemon" -Confirm:$false
```

## 五、授权后必须实测的五项（当前均无证据）

1. **关闭 WorkBuddy 后继续运行**：结束会话后查 `reports\daemon_status.json` 的 utc 是否继续推进。
2. **Windows 重启后恢复**：重启后查任务历史与 daemon.log 是否有 CYCLE_START。
3. **网络中断后恢复**：断网再恢复，查 daemon.log 是否出现 PILOT_SPAWN_ERROR 后重试成功、未超 3 次熔断。
4. **任务不重复执行**：并发触发两次，查是否出现 LOCK_BUSY（去重生效）。
5. **每天 08:00 日报**：跨过北京时间 08:00，查 `reports\DAILY_REPORT.md` 的 mtime 是否更新。

以上五项在授权前一律标记 **BLOCKED / 无证据**，不得用"代码已就绪"替代。

## 六、Kill Switch 操作（无需命令行权限）

在 `ledger\` 目录创建空文件 `DAEMON_KILL`，守护会在当前 cycle 结束后优雅退出并释放锁。
恢复运行前删除该文件。此操作不需要管理员权限，主理人可随时执行。
