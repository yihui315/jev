# -*- coding: utf-8 -*-
"""分析引擎封装：复用 research_factory 冻结引擎（SHA 锁定），不修改其任何字节。

对外暴露 analyze(bars, fng, strategy_name, params, oos_ratio) -> dict。
所有统计数字来自冻结引擎真实计算；引擎不可用时返回 status=BLOCKED，绝不编造。
"""
import sys
import json
import hashlib
from pathlib import Path

from . import config

RF = config.RF
if str(RF) not in sys.path:
    sys.path.insert(0, str(RF))

ENGINE_SHA_EXPECTED = "0a7288ec21ef5f00916f497fc66aa11dff6934e628a7c98788970b5d43329b3b"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(8192), b""):
            h.update(chunk)
    return h.hexdigest()


def engine_health() -> dict:
    """只读校验冻结引擎 SHA 是否匹配；返回健康度，任何异常如实报 BLOCKED。"""
    vendor = RF / "vendor" / "backtest_engine.py"
    if not vendor.exists():
        return {"ok": False, "status": "BLOCKED", "reason": "FROZEN_ENGINE_MISSING", "path": str(vendor)}
    actual = _sha256_file(vendor)
    ok = actual == ENGINE_SHA_EXPECTED
    return {
        "ok": ok,
        "status": "OK" if ok else "BLOCKED",
        "engine_sha256_expected": ENGINE_SHA_EXPECTED,
        "engine_sha256_actual": actual,
        "reason": None if ok else "FROZEN_ENGINE_SHA_MISMATCH",
    }


def load_demo_bars() -> tuple:
    """加载内置演示数据（真实历史行情副本），返回 (bars, meta)。"""
    with open(config.DEMO_BARS, "r", encoding="utf-8-sig") as f:
        doc = json.load(f)
    bars = []
    seen = set()
    for b in doc["bars"]:
        t = int(b["t"])
        if t in seen:
            continue
        seen.add(t)
        o, h, l, c, v = (float(b[k]) for k in ("o", "h", "l", "c", "v"))
        if not (h >= max(o, c) and l <= min(o, c) and v >= 0 and c > 0):
            raise ValueError(f"BAD_OHLC at t={t}")
        bars.append({"t": t, "o": o, "h": h, "l": l, "c": c, "v": v})
    bars.sort(key=lambda x: x["t"])
    meta = {"symbol": doc.get("symbol", "BTCUSDT"), "interval": doc.get("interval", "4h"),
            "n": len(bars), "first_t": bars[0]["t"], "last_t": bars[-1]["t"],
            "source": "embedded_real_history_copy"}
    return bars, meta


def load_demo_fng() -> list:
    with open(config.DEMO_FNG, "r", encoding="utf-8-sig") as f:
        doc = json.load(f)
    return [(int(p["ts_ms"]), int(p["value"])) for p in doc.get("points", [])]


def list_strategies() -> list:
    """返回内置策略清单（来自冻结策略库），供产品页选择。"""
    from strategies import registered as s1
    out = []
    for name in dir(s1):
        obj = getattr(s1, name)
        if isinstance(obj, type) and name[0].isupper() and hasattr(obj, "step") and hasattr(obj, "name"):
            out.append({"key": name, "name": getattr(obj, "name", name),
                        "one_liner": getattr(obj, "one_liner", "") or ""})
    return out


def _get_strategy_cls(key: str):
    for mod in ("registered", "registered_v2", "registered_v4", "registered_v5"):
        try:
            m = __import__(f"strategies.{mod}", fromlist=[key])
            if hasattr(m, key):
                return getattr(m, key)
        except Exception:
            continue
    raise KeyError(f"STRATEGY_NOT_FOUND: {key}")


def analyze(bars: list, fng: list, strategy_key: str = "TrendFollow",
            params: dict = None, oos_ratio: float = 0.28) -> dict:
    """核心分析：冻结引擎回测 + OOS + 压力测试 + MC 回撤 + 相对基准。

    返回 dict 含 status。任何失败返回 status=BLOCKED + reason，数字字段一律不臆造。
    """
    health = engine_health()
    if not health["ok"]:
        return {"status": "BLOCKED", "reason": health["reason"], "engine_health": health}
    if not bars or len(bars) < 60:
        return {"status": "BLOCKED", "reason": "INSUFFICIENT_BARS", "min_required": 60, "received": len(bars)}

    try:
        from engine.engine import run, build_context
        cls = _get_strategy_cls(strategy_key)
        p = dict(params or {})
        ctx = build_context(bars, fng or [])
        split = int(len(bars) * (1.0 - oos_ratio))
        split = max(50, min(len(bars) - 10, split))
        result = run(cls, p, ctx, split, allow_short=False)

        # 压力测试与 MC 需要 compute_stress=True；engine.run 固定 False，
        # 故直接调用冻结引擎 simulate 拿完整压力项（同参数、同 SHA）。
        fr = __import__("engine.engine", fromlist=["frozen"]).frozen()
        inst = cls(**p)
        full = fr.simulate(inst, ctx, split, compute_stress=True)

        return {
            "status": "OK",
            "engine_health": health,
            "strategy": strategy_key,
            "strategy_name": getattr(cls, "name", strategy_key),
            "params": p,
            "oos_split_idx": split,
            "n_bars": len(bars),
            "n_trades": full.get("n_trades"),
            "full_net": full.get("full_net"),
            "max_drawdown": full.get("max_drawdown"),
            "buy_hold": full.get("buy_hold"),
            "excess": full.get("excess"),
            "insample": full.get("insample"),
            "oos": full.get("oos"),
            "slippage_sensitivity": full.get("slippage_sensitivity"),
            "monte_carlo": full.get("monte_carlo"),
            "determinism_sha256": result.get("determinism_sha256"),
            "execution_model": full.get("execution_model"),
            "red_line": {"real_money": config.REAL_MONEY,
                         "real_exchange_orders": config.REAL_EXCHANGE_ORDERS},
        }
    except Exception as e:
        return {"status": "BLOCKED", "reason": "ENGINE_ERROR", "detail": str(e)[:400],
                "engine_health": health}


def integrity_check(bars: list) -> dict:
    """数据完整性检查：结构、OHLC 合理性、去重、排序、时间跨度。"""
    issues = []
    if not bars:
        return {"ok": False, "n": 0, "issues": ["EMPTY_DATA"]}
    seen = set()
    prev_t = None
    for i, b in enumerate(bars):
        try:
            t = int(b["t"]); o = float(b["o"]); h = float(b["h"])
            l = float(b["l"]); c = float(b["c"]); v = float(b["v"])
        except (KeyError, ValueError, TypeError):
            issues.append(f"ROW_{i}_BAD_FIELDS"); continue
        if t in seen:
            issues.append(f"ROW_{i}_DUPLICATE_T"); continue
        seen.add(t)
        if not (h >= max(o, c) and l <= min(o, c) and v >= 0 and c > 0):
            issues.append(f"ROW_{i}_BAD_OHLC")
        if prev_t is not None and t <= prev_t:
            issues.append(f"ROW_{i}_UNSORTED")
        prev_t = t
    return {
        "ok": len(issues) == 0,
        "n": len(bars),
        "issues": issues[:50],
        "n_issues": len(issues),
        "first_t": bars[0].get("t") if bars else None,
        "last_t": bars[-1].get("t") if bars else None,
    }
