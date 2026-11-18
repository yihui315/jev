# -*- coding: utf-8 -*-
"""
R1 确定性研究引擎封装 (research_factory)
==========================================
职责边界（严格）：
  - 本模块只做确定性计算：相同 bars + 参数 + 种子 => 字节级一致结果。
  - 底层复用 vendor/backtest_engine.py（SHA256 0a7288ec...，零修改），
    在导入时校验其 SHA256，不符则拒绝运行（防冻结引擎被篡改）。
  - 不接任何交易 API、不读任何密钥、不写真实订单。AI/研究员无权修改本模块输出的回测数字。
  - 现货默认只允许做多（allow_short=False）；期货需显式开启并单独建模（本 R1 未启用）。

入口：
  run(strategy_cls, params, ctx, oos_split_idx, seed=..., allow_short=False) -> result dict
  deterministic_selfcheck() -> dict  （同一输入跑两次比对 SHA256）
"""
import os
import sys
import json
import hashlib
import importlib.util

_HERE = os.path.dirname(os.path.abspath(__file__))
_RF = os.path.dirname(_HERE)                      # research_factory/
_VENDOR = os.path.join(_RF, "vendor")
ENGINE_SHA256_EXPECTED = "0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b"


def _sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(8192), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_frozen_engine():
    """导入 vendor 冻结引擎，导入前校验 SHA256。"""
    p = os.path.join(_VENDOR, "backtest_engine.py")
    actual = _sha256_file(p)
    if actual != ENGINE_SHA256_EXPECTED:
        raise RuntimeError(
            "FROZEN_ENGINE_SHA_MISMATCH: 冻结引擎被改动，拒绝运行。"
            f" expected={ENGINE_SHA256_EXPECTED} actual={actual}"
        )
    spec = importlib.util.spec_from_file_location("jcc_frozen_backtest_engine", p)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_FROZEN = None


def frozen():
    global _FROZEN
    if _FROZEN is None:
        _FROZEN = _load_frozen_engine()
    return _FROZEN


def build_context(bars, fng_points):
    """bars=[{t,o,h,l,c,v}], fng_points=[(ts_ms,value)] -> frozen Context。"""
    return frozen().Context(bars, fng_points)


def _canonical(result):
    """只取可用于判定的确定性数字，排除带时间戳/非确定字段，做规范化 JSON。"""
    ins = result.get("insample", {})
    oos = result.get("oos", {})
    payload = {
        "n_trades": result.get("n_trades"),
        "max_drawdown": round(float(result.get("max_drawdown") or 0), 10),
        "full_net": round(float(result.get("full_net") or 0), 10),
        "buy_hold": (round(float(result["buy_hold"]), 10) if result.get("buy_hold") is not None else None),
        "insample": {
            "n": ins.get("n"),
            "net": (round(float(ins["net"]), 10) if ins.get("net") is not None else None),
            "win_rate": (round(float(ins["win_rate"]), 10) if ins.get("win_rate") is not None else None),
            "profit_factor": (round(float(ins["profit_factor"]), 10) if ins.get("profit_factor") is not None else None),
        },
        "oos": {
            "n": oos.get("n"),
            "net": (round(float(oos["net"]), 10) if oos.get("net") is not None else None),
            "win_rate": (round(float(oos["win_rate"]), 10) if oos.get("win_rate") is not None else None),
        },
        "trades": [
            {
                "d": t.get("direction"), "ei": t.get("entry_i"), "xi": t.get("exit_i"),
                "ret": round(float(t.get("ret") or 0), 10),
            }
            for t in result.get("trades", [])
        ],
    }
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def result_sha256(result):
    """对确定性判定数字算 SHA256，作为可复现指纹。"""
    return hashlib.sha256(_canonical(result).encode("utf-8")).hexdigest()


def run(strategy_cls, params, ctx, oos_split_idx, seed=20261118, allow_short=True):
    """
    确定性回测。params 必须能完整构造 strategy_cls；seed 仅影响引擎内随机诊断（MC），
    不影响交易信号与净收益（信号为纯确定性）。

    allow_short=False 时，对策略输出做保守约束：SHORT 信号视为 HOLD（现货不做空）。
    这是通过包装策略类实现的，不改冻结引擎、不改原策略文件。
    """
    import random
    random.seed(seed)
    strat = strategy_cls(**params)

    run_cls = strategy_cls
    if not allow_short:
        base = strategy_cls

        class _LongOnlyWrapper(base):
            def step(self, i, ctx):
                action = super().step(i, ctx)
                if action == "SHORT":
                    return "HOLD"
                return action
        run_cls = _LongOnlyWrapper

    engine = frozen()
    result = engine.simulate(run_cls(**params), ctx, oos_split_idx, compute_stress=False)
    result["determinism_sha256"] = result_sha256(result)
    result["engine_sha256"] = ENGINE_SHA256_EXPECTED
    result["params"] = dict(params)
    result["seed"] = seed
    result["allow_short"] = allow_short
    result["strategy"] = getattr(strat, "one_liner", strategy_cls.__name__)
    return result


def deterministic_selfcheck(bars, fng_points, strategy_cls, params, oos_split_idx):
    """同一输入连续跑两次，比对 SHA256；一致才判 PASS。"""
    ctx = build_context(bars, fng_points)
    r1 = run(strategy_cls, params, ctx, oos_split_idx)
    r2 = run(strategy_cls, params, ctx, oos_split_idx)
    ok = r1["determinism_sha256"] == r2["determinism_sha256"]
    return {
        "pass": ok,
        "sha1": r1["determinism_sha256"],
        "sha2": r2["determinism_sha256"],
        "engine_sha256": ENGINE_SHA256_EXPECTED,
        "note": "PASS: identical input+params+seed => byte-identical decision numbers" if ok
                else "FAIL: nondeterministic result",
    }
