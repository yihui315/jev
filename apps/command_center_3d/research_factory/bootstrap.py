# -*- coding: utf-8 -*-
"""
research_factory 环境引导：从冻结源 vendor 化引擎 + 校验 SHA256；
并按需从数据恢复源复制真实数据文件（二进制复制 + SHA256 校验）。
运行： python bootstrap.py [--source <冻结源>] [--data-source <数据恢复源>]
说明：vendor/ 与 data/*.json 均不入库（前者避免 CRLF 破坏 SHA，后者为真数据且大）。
      每次运行校验源文件 SHA，不符则拒绝——保证研究工厂永远跑在批准的冻结引擎与真实数据上。
      干净 worktree 重建必须先跑本脚本，否则 R1 自检报 DATA_MISSING（这是设计，不是缺陷）。
"""
import os
import sys
import shutil
import hashlib
import argparse
import json

HERE = os.path.dirname(os.path.abspath(__file__))
VENDOR = os.path.join(HERE, "vendor")
DATA = os.path.join(HERE, "data")
ENGINE_SHA = "0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b"
STRAT_SHA = "1cb505bc3007780698b6625c2fb7b31bcef7b2405cc7e79f7cdfaf058d0d86e0"
DEFAULT_SRC = "D:/数据分析/.workbuddy/v43-worktrees/nr-trusted"
# 数据恢复源：已验证的工作 worktree（数据不入库，故干净重建需显式恢复）
DEFAULT_DATA_SRC = "D:/jev_worktrees/research_factory/apps/command_center_3d/research_factory/data"
DATA_FILES = ["BTCUSDT_4h.json", "ETHUSDT_4h.json", "BNBUSDT_4h.json", "SOLUSDT_4h.json",
              "fng_daily.json", "fetch_manifest.json"]


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(8192), b""):
            h.update(c)
    return h.hexdigest()


def _restore_data(data_src):
    """从已验证源二进制复制真实数据文件，逐文件 SHA 校验。返回 (ok, details)。"""
    os.makedirs(DATA, exist_ok=True)
    ok = True
    details = []
    for name in DATA_FILES:
        dst = os.path.join(DATA, name)
        if os.path.exists(dst):
            details.append({"file": name, "status": "ALREADY_PRESENT", "sha256": sha(dst)})
            continue
        src = os.path.join(data_src, name)
        if not os.path.exists(src):
            details.append({"file": name, "status": "MISSING_SOURCE", "src": src})
            ok = False
            continue
        shutil.copyfile(src, dst)
        if sha(dst) != sha(src):
            details.append({"file": name, "status": "COPY_CORRUPT"})
            ok = False
            continue
        details.append({"file": name, "status": "RESTORED", "sha256": sha(dst)})
    return ok, details


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SRC)
    ap.add_argument("--data-source", default=DEFAULT_DATA_SRC)
    ap.add_argument("--skip-data", action="store_true")
    args = ap.parse_args()
    os.makedirs(VENDOR, exist_ok=True)
    ok = True
    for name, expected in [("backtest_engine.py", ENGINE_SHA), ("strategies.py", STRAT_SHA)]:
        src = os.path.join(args.source, name)
        if not os.path.exists(src):
            print(f"MISSING source: {src}"); ok = False; continue
        actual = sha(src)
        if actual != expected:
            print(f"SHA_MISMATCH {name}: expected={expected} actual={actual}"); ok = False; continue
        dst = os.path.join(VENDOR, name)
        shutil.copyfile(src, dst)
        # 以二进制复制，校验目标字节一致
        if sha(dst) != expected:
            print(f"COPY_CORRUPT {name}"); ok = False; continue
        print(f"OK {name} sha256={actual}")

    if not args.skip_data:
        data_ok, details = _restore_data(args.data_source)
        for d in details:
            print(f"DATA {d['file']}: {d['status']} sha256={d.get('sha256','')}")
        ok = ok and data_ok

    # 运行时目录（reports/ledger 被 gitignore，空目录不入库）：干净重建必须创建，
    # 否则自检/ pilot 写报告时 FileNotFoundError。
    for d in ("reports", "ledger"):
        os.makedirs(os.path.join(HERE, d), exist_ok=True)
        print(f"RUNTIME_DIR {d}: OK")

    print("BOOTSTRAP_PASS" if ok else "BOOTSTRAP_FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
