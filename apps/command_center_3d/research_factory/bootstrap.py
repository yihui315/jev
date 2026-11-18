# -*- coding: utf-8 -*-
"""
research_factory 环境引导：从冻结源 vendor 化引擎 + 校验 SHA256。
运行： python bootstrap.py [--source D:/数据分析/.workbuddy/v43-worktrees/nr-trusted]
说明：vendor/ 不入库（避免 CRLF 转换破坏 SHA）。每次运行校验源 SHA，
      不符则拒绝——保证研究工厂永远跑在批准的冻结引擎上。
"""
import os
import sys
import shutil
import hashlib
import argparse

HERE = os.path.dirname(os.path.abspath(__file__))
VENDOR = os.path.join(HERE, "vendor")
ENGINE_SHA = "0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b"
STRAT_SHA = "1cb505bc3007780698b6625c2fb7b31bcef7b2405cc7e79f7cdfaf058d0d86e0"
DEFAULT_SRC = "D:/数据分析/.workbuddy/v43-worktrees/nr-trusted"


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(8192), b""):
            h.update(c)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SRC)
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
    print("BOOTSTRAP_PASS" if ok else "BOOTSTRAP_FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
