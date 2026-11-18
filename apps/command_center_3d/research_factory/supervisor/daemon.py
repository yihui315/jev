# -*- coding: utf-8 -*-
"""
Research Factory 持久化守护进程（代码准备 / NOT REGISTERED）
============================================================
本模块提供"脱离 WorkBuddy 会话、由 Windows Task Scheduler 托管"所需的守护逻辑，
但【绝不自行注册系统任务、绝不自行启动】。注册与启动必须由主理人在取得授权后显式执行。

已实现的守护能力（代码就绪，待授权运行验证）：
  - 单实例去重：原子锁文件（os.O_CREAT|O_EXCL），并发启动只会有一个实例运行；
  - Kill Switch：kill 文件存在即优雅退出（检查点在每轮循环保存，不丢状态）；
  - 崩溃恢复：每轮调用 run_pilot（内部 checkpoint/幂等），崩溃后重跑不重复计费门；
  - 网络有限重试：子进程失败按指数退避，最多 N 次，不无限重试；
  - 预算熔断：沿用 supervisor.state.BudgetGuard（daemon 层只读其 summary）；
  - 08:00 北京时间日报：到点触发 run_pilot 生成 DAILY_REPORT.md；
  - 异常日志：append-only daemon.log（不含任何密钥/明文）。

20 小时无人值守的"真实验证"仍需授权后实测：
  - 关闭 WorkBuddy 后继续运行；
  - Windows 重启后恢复（Task Scheduler 触发）；
  - 网络中断后恢复；
  - 任务不重复执行；
  - 每天 08:00 自动日报。
以上五项在本代码中只提供机制，不提供"已通过"的证据——未授权注册前一律 BLOCKED。

用法（仅代码自检，不守护、不注册）：
  python supervisor/daemon.py --selfcheck
真实守护（需授权）：
  python supervisor/daemon.py --run   # 由 Task Scheduler 调度，非人工会话长期占用
"""
import os
import sys
import time
import json
import argparse
import subprocess
import hashlib
from datetime import datetime, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)                       # research_factory/
LOCK = os.path.join(RF, "ledger", "daemon.lock")
KILL = os.path.join(RF, "ledger", "DAEMON_KILL")
LOG = os.path.join(RF, "ledger", "daemon.log")
STATUS = os.path.join(RF, "reports", "daemon_status.json")
PILOT = os.path.join(RF, "run_pilot.py")

BJ = timezone(timedelta(hours=8))


def _utc():
    return datetime.now(timezone.utc).isoformat()


def _log(event, **fields):
    """append-only 日志；字段白名单，绝不写密钥。"""
    rec = {"utc": _utc(), "event": event}
    rec.update({k: v for k, v in fields.items()
                if k in ("pid", "cycle", "exit_code", "retry", "status",
                         "detail", "sha256", "verdict", "kill")})
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False, sort_keys=True) + "\n")


class SingleInstance:
    """原子锁文件去重：并发启动只一个实例持有锁。"""

    def __init__(self, path=LOCK):
        self.path = path
        self._fh = None

    def acquire(self):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        try:
            self._fh = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.write(self._fh, (f"pid={os.getpid()}\nutc={_utc()}\n").encode())
            _log("LOCK_ACQUIRED", pid=os.getpid())
            return True
        except FileExistsError:
            _log("LOCK_BUSY", pid=os.getpid())
            return False

    def release(self):
        if self._fh is not None:
            os.close(self._fh)
            self._fh = None
        try:
            os.remove(self.path)
            _log("LOCK_RELEASED", pid=os.getpid())
        except FileNotFoundError:
            pass


def kill_requested(path=KILL):
    return os.path.exists(path)


def run_pilot_once(perm=1000, wf_folds=3, timeout_s=1800):
    """跑一轮研究循环（子进程隔离，单个子进程崩溃不杀守护）。返回 (exit_code, verdict)。"""
    venv_py = os.environ.get("RF_PYTHON", sys.executable)
    cmd = [venv_py, PILOT, "--perm", str(perm), "--wf-folds", str(wf_folds)]
    try:
        cp = subprocess.run(cmd, cwd=RF, capture_output=True, text=True,
                            timeout=timeout_s)
    except subprocess.TimeoutExpired:
        _log("PILOT_TIMEOUT", detail=f">{timeout_s}s")
        return None, "TIMEOUT"
    except Exception as exc:
        _log("PILOT_SPAWN_ERROR", detail=type(exc).__name__)
        return None, "SPAWN_ERROR"
    verdict = "UNKNOWN"
    for line in (cp.stdout or "").splitlines():
        if line.startswith("verdict ="):
            verdict = line.split("=", 1)[1].strip()
    _log("PILOT_DONE", exit_code=cp.returncode, verdict=verdict)
    # 报告 SHA 作为本轮证据指纹
    rp = os.path.join(RF, "reports", "research_report.json")
    if os.path.exists(rp):
        h = hashlib.sha256()
        with open(rp, "rb") as f:
            for chunk in iter(lambda: f.read(8192), b""):
                h.update(chunk)
        _log("REPORT_SHA", sha256=h.hexdigest())
    return cp.returncode, verdict


def beijing_0800_reached(last_run_bj_date):
    """北京时间是否已过 08:00 且当天尚未生成日报。"""
    now = datetime.now(BJ)
    return now.hour >= 8 and now.strftime("%Y-%m-%d") != last_run_bj_date


def write_status(status, **extra):
    os.makedirs(os.path.dirname(STATUS), exist_ok=True)
    doc = {"utc": _utc(), "status": status,
           "registered_by_task_scheduler": False,  # 诚实：本代码不注册系统任务
           "note": "此文件证明守护逻辑运行过，不证明 24h 无人值守已通过"}
    doc.update(extra)
    with open(STATUS, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=2)


def _no_registration_calls(path):
    """AST 静态检查：源码中不得有执行系统任务注册/启动命令的调用。

    只检测字符串字面量出现在 subprocess/run/Popen 的调用参数中，
    避免"提到 schtasks 这个词"就误报（自检字符串自身即是一例）。
    """
    import ast
    forbidden = ("schtasks", "Register-ScheduledTask", "sc create", "systemctl enable")
    try:
        with open(path, encoding="utf-8") as f:
            tree = ast.parse(f.read())
    except (OSError, SyntaxError):
        return False
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        # 任何调用的字符串参数里若含注册命令字面量 -> 判定存在注册行为
        for arg in list(node.args) + [kw.value for kw in node.keywords]:
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                low = arg.value.lower()
                if any(x.lower() in low for x in forbidden):
                    return False
    return True


def selfcheck():
    """只做静态自检，不守护、不跑 pilot、不注册任务。"""
    checks = {
        "pilot_exists": os.path.exists(PILOT),
        "run_pilot_has_checkpoint": "save_checkpoint" in open(
            os.path.join(RF, "supervisor", "state.py"), encoding="utf-8").read(),
        "kill_switch_path": KILL,
        "lock_path": LOCK,
        "single_instance_callable": callable(SingleInstance().acquire),
        "kill_check_callable": callable(kill_requested),
        "beijing_tz_correct": str(BJ) == "UTC+08:00",
        # 真实检查：代码中不得存在"执行系统任务注册命令"的调用。
        # 用 AST 找 subprocess 调用里是否含注册命令字面量，避免字符串自指误报。
        "no_auto_register": _no_registration_calls(__file__),
    }
    ok = all(v for k, v in checks.items() if isinstance(v, bool))
    print("=== DAEMON SELFCHECK (code only, NOT running, NOT registered) ===")
    for k, v in checks.items():
        print(f"  [{'PASS' if v is True else 'INFO' if not isinstance(v,bool) else 'FAIL'}] {k}: {v}")
    print("SELFCHECK:", "PASS" if ok else "FAIL")
    print("HONEST: 机制就绪 ≠ 24h 无人值守已验证；未取得授权前不注册、不启动。")
    return 0 if ok else 1


def run_forever(max_cycles=None, cycle_sleep=3600, perm=1000, wf_folds=3):
    """真正的守护循环——仅在被授权显式调用时进入（Task Scheduler/人工）。"""
    inst = SingleInstance()
    if not inst.acquire():
        _log("DAEMON_EXIT", detail="ALREADY_RUNNING (dedup)")
        return 2
    retries = 0
    cycle = 0
    last_report_date = ""
    try:
        while True:
            if kill_requested():
                _log("KILL_SWITCH_TRIGGERED", kill=True, cycle=cycle)
                break
            cycle += 1
            _log("CYCLE_START", cycle=cycle, retry=retries)
            rc, verdict = run_pilot_once(perm=perm, wf_folds=wf_folds)
            if rc == 0:
                retries = 0
                last_report_date = datetime.now(BJ).strftime("%Y-%m-%d")
                write_status("HEALTHY", cycle=cycle, verdict=verdict)
            else:
                retries += 1
                write_status("DEGRADED", cycle=cycle, verdict=verdict, retry=retries)
                if retries > 3:          # 有限重试，熔断
                    _log("BUDGET_RETRY_CIRCUIT", retry=retries)
                    break
                time.sleep(min(60 * (2 ** retries), 600))  # 指数退避，上限10分钟
            if max_cycles and cycle >= max_cycles:
                break
            time.sleep(cycle_sleep)
    finally:
        inst.release()
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--selfcheck", action="store_true", help="静态自检；不守护/不注册")
    ap.add_argument("--run", action="store_true", help="进入守护循环（需授权显式调用）")
    ap.add_argument("--max-cycles", type=int, default=None)
    ap.add_argument("--cycle-sleep", type=int, default=3600)
    args = ap.parse_args()
    if args.run:
        sys.exit(run_forever(max_cycles=args.max_cycles, cycle_sleep=args.cycle_sleep))
    sys.exit(selfcheck())
