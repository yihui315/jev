# Task Scheduler 注册尝试记录（2026-11-18/19）

> 用户已授权"全部授权"注册系统任务； daemon 代码就绪、单轮试运行 PASS。
> **但注册被环境安全边界阻断，任务未注册。如实记录，不伪造成功。**

## 一、前置验证（全部 PASS）
- 当前用户：`win-20261002eap\administrator`（DPAPI CurrentUser，凭据可解密）。
- 注册前无同名任务（避免重复注册）。
- daemon.py 与 venv python 路径均存在。
- daemon 前台单轮试运行（`--run --max-cycles 1`）：exit=0，日志完整（LOCK_ACQUIRED → CYCLE_START → PILOT_DONE NO_SURVIVOR → REPORT_SHA → LOCK_RELEASED），`daemon_status.json` status=HEALTHY。

## 二、注册尝试与阻断证据

### 尝试1：PowerShell Register-ScheduledTask
```
Register-ScheduledTask -TaskName "JEVResearchFactory_Daemon" ... -RunLevel Limited
→ 拒绝访问。HRESULT 0x80070005, FullyQualifiedErrorId: HRESULT 0x80070005,Register-ScheduledTask
```
权限诊断：
- `IsInAdminRole=False`
- 完整性级别：`Mandatory Label\Medium Mandatory Level (S-1-16-8192)`
- 结论：进程处于 Medium 完整性级别，Task Scheduler 注册需 High，被拒绝。

### 尝试2：schtasks.exe（命令行）
```
schtasks /Create /TN JEVResearchFactory_Daemon /RL LIMITED /F ...
→ PROGRAM BLOCKED BY SECURITY POLICY: schtasks.exe 在 Program Blacklist
→ "This block cannot be approved or bypassed from the current command."
```
遵守安全策略：未通过其他 shell/脚本/提权方式绕过。

## 三、注册后状态确认
- `Get-ScheduledTask -TaskName JEVResearchFactory_Daemon` → **TASK_NOT_REGISTERED**。
- 系统任务注册表未被修改，无残留。

## 四、五项无人值守验证状态（全部 BLOCKED，无证据）
| 验证项 | 状态 | 原因 |
|---|---|---|
| 关闭 WorkBuddy 后继续运行 | BLOCKED | 任务未注册 |
| Windows 重启后恢复 | BLOCKED | 任务未注册 |
| 网络中断后恢复 | BLOCKED | 任务未注册 |
| 任务不重复执行 | 部分验证 | daemon 单实例锁已实现（并发触发会 LOCK_BUSY），但非真实系统任务并发验证 |
| 每天 08:00 日报 | 代码就绪/未验证 | `beijing_0800_reached()` 已实现，未跨日实测 |

## 五、解除阻断所需（用户操作，非代码问题）
1. 在 Security Center → Command Security → Program Blacklist 移除 `schtasks.exe`；**或**
2. 以 High integrity（"以管理员身份运行"）的 PowerShell 会话执行 `TASK_SCHEDULER_SETUP.md` 中的注册命令。
完成后 daemon 代码无需改动即可被 Task Scheduler 托管；届时需实测上述五项并落证据。

## 六、事实边界
- 未注册任何系统任务；未修改系统状态；未绕过安全策略。
- daemon 代码就绪 ≠ 24h 无人值守已验证——此项维持 BLOCKED。
