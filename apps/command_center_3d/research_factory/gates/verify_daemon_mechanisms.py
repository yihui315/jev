# -*- coding: utf-8 -*-
"""daemon 无人值守机制的受控实测（零系统任务 / 零付费 / 零实盘）。

目的：daemon.py 目前只有 --selfcheck 静态自检。本脚本用真实锁文件、真实
subprocess 语义与受控 monkeypatch，把能从代码层面证明的机制升级为运行证据：
  T1 单实例锁并发去重 + 释放后可重入
  T2 Kill Switch 优雅退出且不丢 checkpoint
  T3 子进程连续失败 -> 有限重试熔断（非无限重试）
  T4 checkpoint 幂等（同 exp_id/gate 不重复计）
  T5 08:00 日报触发的跨日/同日去重逻辑

隔离：所有 LOCK/KILL/LOG/STATUS/DB/EVID 重定向到 tempfile 临时目录，绝不触碰
真实 ledger；run_pilot_once 被 mock，因此不会发起任何 AI 调用、不写真实报告、不下单。
run_forever 的 time.sleep 被置 no-op 以压缩测试时长。

诚实边界：本脚本证明"机制按代码运行"，不证明"关闭 WorkBuddy 后继续运行"、
"Windows 重启后恢复"、"真实跨日 08:00 自动日报"——后三项需系统任务托管，仍 BLOCKED。

用法：python gates/verify_daemon_mechanisms.py
证据：reports/daemon_mechanism_verification.json
"""
import os
import sys
import json
import tempfile
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)
SUP = os.path.join(RF, "supervisor")
sys.path[:0] = [SUP, RF]

import daemon as D   # noqa: E402
import state as S    # noqa: E402

RESULTS = []


def check(name, cond, detail=""):
    RESULTS.append({"name": name, "pass": bool(cond), "detail": str(detail)})
    return bool(cond)


def main():
    tmp = tempfile.mkdtemp(prefix="rf_daemon_mech_")

    # 隔离所有运行时路径（顶层常量在 import 时已指向真实目录，这里重定向）
    D.LOCK = os.path.join(tmp, "daemon.lock")
    D.KILL = os.path.join(tmp, "DAEMON_KILL")
    D.LOG = os.path.join(tmp, "daemon.log")
    D.STATUS = os.path.join(tmp, "daemon_status.json")
    S.DB = os.path.join(tmp, "experiments.sqlite")
    S.EVID = os.path.join(tmp, "evidence.jsonl")
    S.LEDGER = tmp

    # ---- T1 单实例锁并发去重 ----
    s1 = D.SingleInstance(D.LOCK)
    s2 = D.SingleInstance(D.LOCK)
    a1 = s1.acquire()
    a2 = s2.acquire()
    check("T1_dedup_second_lock_busy", a1 is True and a2 is False,
          f"first={a1}, concurrent_second={a2}")
    s1.release()
    a3 = s2.acquire()
    check("T1b_release_then_reacquire", a3 is True, f"after_release={a3}")
    s2.release()

    # ---- T2 Kill Switch 优雅退出 + 不丢 checkpoint ----
    # 观察项：kill_requested(path=KILL) 的默认参数在 import 时绑定真实路径，
    # 重定向 D.KILL 不会改变其默认检查路径。这里用原函数 + 显式传隔离路径，
    # 既保持原 os.path.exists 逻辑，又做到零污染真实 ledger。
    orig_kill_requested = D.kill_requested
    D.kill_requested = lambda: orig_kill_requested(D.KILL)
    kill_calls = []

    def fake_pilot_kill(**kw):
        kill_calls.append(1)
        S.init()
        S.save_checkpoint("exp_mech_kill", "GATE_1", {"cycle": len(kill_calls)})
        if len(kill_calls) == 1:
            with open(D.KILL, "w", encoding="utf-8") as fh:
                fh.write("stop")
        return 0, "NO_SURVIVOR"

    D.run_pilot_once = fake_pilot_kill
    saved_sleep = D.time.sleep
    D.time.sleep = lambda _s: None
    rc = D.run_forever(max_cycles=10, cycle_sleep=0)
    check("T2_kill_switch_graceful_exit", rc == 0 and len(kill_calls) == 1,
          f"rc={rc}, pilot_calls={len(kill_calls)} (kill set after 1st cycle)")
    cp = S.load_checkpoint("exp_mech_kill", "GATE_1")
    check("T2b_checkpoint_survives_kill", cp is not None and cp.get("result", {}).get("cycle") == 1,
          f"checkpoint={cp}")
    if os.path.exists(D.KILL):
        os.remove(D.KILL)

    # ---- T3 有限重试熔断 ----
    fail_calls = []

    def fake_pilot_fail(**kw):
        fail_calls.append(1)
        return None, "SPAWN_ERROR"

    D.run_pilot_once = fake_pilot_fail
    rc3 = D.run_forever(max_cycles=100, cycle_sleep=0)
    # retries 序列 1,2,3,4；第 4 次 retries>3 触发熔断退出 -> 恰好 4 次 pilot 调用
    check("T3_retry_circuit_breaker", rc3 == 0 and len(fail_calls) == 4,
          f"rc={rc3}, pilot_calls={len(fail_calls)} (expect 4 then circuit break)")

    # ---- T4 checkpoint 幂等 ----
    S.init()
    eid = "exp_mech_idem"
    S.upsert_exp(eid, "IDEA_CREATED", {})
    S.save_checkpoint(eid, "GATE_1", {"r": 1})
    c1 = S.load_checkpoint(eid, "GATE_1")
    S.save_checkpoint(eid, "GATE_1", {"r": 1})
    c2 = S.load_checkpoint(eid, "GATE_1")
    check("T4_checkpoint_idempotent",
          bool(c1 and c2 and c1["sha256"] == c2["sha256"]),
          f"sha_before={c1 and c1['sha256']}, sha_after={c2 and c2['sha256']}")
    check("T4b_is_done", S.is_done(eid, "GATE_1") is True, "is_done(GATE_1)=True")

    # ---- T5 日报触发逻辑（纯函数，注入日期字符串） ----
    today = datetime.now(D.BJ).strftime("%Y-%m-%d")
    same_day = D.beijing_0800_reached(today)
    check("T5_same_day_no_repeat", same_day is False,
          f"beijing_0800_reached(today)={same_day}")
    hour = datetime.now(D.BJ).hour
    old_day = D.beijing_0800_reached("1999-01-01")
    if hour >= 8:
        check("T5b_new_day_triggers_after_0800", old_day is True,
              f"hour={hour}, new_day={old_day}")
    else:
        # 当前未到 08:00：函数应保守返回 False；跨日到点触发留待系统级实测。
        check("T5b_before_0800_conservative_false", old_day is False,
              f"hour={hour} (<8), new_day={old_day} — 跨日到点触发仍 BLOCKED(需系统任务)")

    D.time.sleep = saved_sleep

    ok = sum(1 for x in RESULTS if x["pass"])
    verdict = "PASS_ALL" if ok == len(RESULTS) else "FAIL"
    evidence = {
        "schema": "jev-research-factory/daemon-mechanism/1",
        "purpose": "mechanism-level proof; NOT a substitute for unattended 24h system-level verification",
        "isolation": "LOCK/KILL/LOG/STATUS/DB/EVID redirected to tempfile; run_pilot_once mocked; time.sleep no-op",
        "checks": RESULTS,
        "passed": ok,
        "total": len(RESULTS),
        "verdict": verdict,
        "still_blocked": [
            "关闭 WorkBuddy 后继续运行（需系统任务托管）",
            "Windows 重启后恢复（需系统任务触发）",
            "真实跨日 08:00 自动日报（需连续运行跨日）",
        ],
        "honest_note": "机制级实测通过只证明代码按设计运行；系统级无人值守三项仍无证据，维持 BLOCKED。",
    }
    path = os.path.join(RF, "reports", "daemon_mechanism_verification.json")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(evidence, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(json.dumps({"verdict": verdict, "passed": ok, "total": len(RESULTS),
                      "evidence": path}, ensure_ascii=False))
    return 0 if verdict == "PASS_ALL" else 1


if __name__ == "__main__":
    sys.exit(main())
