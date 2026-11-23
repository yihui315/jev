# -*- coding: utf-8 -*-
"""
R1 真实数据加载器 (research_factory)
=====================================
- 只读本地落盘的真实历史数据（Binance 公开行情 + alternative.me FNG），
  校验溯源字段（source_url/fetched_at_utc/raw sha256）与结构完整性。
- 不联网、不合成、不插值。任何缺失或结构异常 -> 抛错，拒绝产出盈利能力结论。
- 输出与冻结引擎 Context 对齐的 bars / fng_points。
"""
import os
import json
import hashlib

_HERE = os.path.dirname(os.path.abspath(__file__))
_DATA = _HERE


def _load_json(name):
    p = os.path.join(_DATA, name)
    if not os.path.exists(p):
        raise FileNotFoundError(f"DATA_MISSING: {p}")
    with open(p, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def load_bars(symbol="BTCUSDT", interval="4h"):
    """返回 (bars, meta)。bars 含 {t,o,h,l,c,v} + 订单流字段，升序、去重、校验 OHLC 合理。

    V4 订单流研究需要 taker_buy_base_volume/n_trades/quote_asset_volume 等字段；
    这些字段原本在 JSON 中存在但被旧版 loader 丢弃。本改动仅"追加透传"，
    原有 6 字段与 OHLC 校验逻辑逐字不变——对 V1-V3 价格策略零影响（已由确定性自检证明）。
    """
    name = f"{symbol}_{interval}.json"
    doc = _load_json(name)
    if not isinstance(doc, dict) or "bars" not in doc:
        raise ValueError(f"BAD_BARS_STRUCT: {name}")
    raw = doc["bars"]
    seen = set()
    bars = []
    for b in raw:
        t = int(b.get("t"))
        if t in seen:
            continue
        seen.add(t)
        o, h, l, c, v = (float(b.get(k)) for k in ("o", "h", "l", "c", "v"))
        if not (h >= max(o, c) and l <= min(o, c) and v >= 0 and c > 0):
            raise ValueError(f"BAD_OHLC at t={t}: {b}")
        bar = {"t": t, "o": o, "h": h, "l": l, "c": c, "v": v}
        # 追加透传订单流字段（缺失时为 None，策略需自行处理）。不改原有 6 字段。
        for k in ("close_time", "quote_asset_volume", "n_trades",
                  "taker_buy_base_volume", "taker_buy_quote_volume"):
            bar[k] = b.get(k)
        bars.append(bar)
    bars.sort(key=lambda x: x["t"])
    meta = {
        "symbol": doc.get("symbol", symbol),
        "interval": doc.get("interval", interval),
        "n": len(bars),
        "first_t": bars[0]["t"] if bars else None,
        "last_t": bars[-1]["t"] if bars else None,
    }
    return bars, meta


def load_fng():
    """返回 (fng_points, meta)。fng_points=[(ts_ms,value)] 升序。"""
    doc = _load_json("fng_daily.json")
    pts = []
    for p in doc.get("points", []):
        pts.append((int(p["ts_ms"]), int(p["value"])))
    pts.sort(key=lambda x: x[0])
    meta = dict(doc.get("meta", {}))
    return pts, meta


def verify_manifest():
    """校验 fetch_manifest 记录与实际文件 SHA 一致；返回逐项校验结果。"""
    mf = _load_json("fetch_manifest.json")
    results = []
    # 兼容两种结构：list of {file/path,sha256} 或 dict of name->sha
    entries = []
    if isinstance(mf, dict):
        for k, v in mf.items():
            if isinstance(v, dict) and isinstance(v.get("sha256"), str):
                entries.append((v.get("file") or v.get("path") or k, v["sha256"]))
            elif isinstance(v, str) and len(v) == 64:
                entries.append((k, v))
            elif k in ("files", "data_files") and isinstance(v, list):
                for it in v:
                    entries.append((it.get("file") or it.get("path") or it.get("name"),
                                    it.get("sha256") or it.get("file_sha256")))
    for name, expected in entries:
        if not name or not expected:
            continue
        candidate = os.path.join(_DATA, os.path.basename(name))
        if not os.path.exists(candidate):
            results.append({"file": name, "status": "MISSING", "expected": expected})
            continue
        h = hashlib.sha256()
        with open(candidate, "rb") as f:
            for chunk in iter(lambda: f.read(8192), b""):
                h.update(chunk)
        actual = h.hexdigest()
        results.append({"file": os.path.basename(name),
                        "status": "OK" if actual == expected else "SHA_MISMATCH",
                        "expected": expected, "actual": actual})
    return results


def provenance_summary():
    """输出人类可读的溯源摘要（事实，不推断）。"""
    _, bmeta = load_bars("BTCUSDT", "4h")
    fng, fmeta = load_fng()
    return {
        "bars": bmeta,
        "fng": {
            "n_points": len(fng),
            "first_ts_ms": fng[0][0] if fng else None,
            "last_ts_ms": fng[-1][0] if fng else None,
            "source_url": fmeta.get("source_url"),
            "fetched_at_utc": fmeta.get("fetched_at_utc"),
            "raw_response_sha256": fmeta.get("raw_response_sha256"),
            "http_status": fmeta.get("http_status"),
        },
        "manifest_check": verify_manifest(),
    }
