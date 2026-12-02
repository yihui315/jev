# -*- coding: utf-8 -*-
"""H3 逐笔预聚合：一次遍历 zip，为两个 q 值生成 4h bars 并落盘缓存。

目的：避免 runner 对 q=0.90/0.95 各读一遍全部逐笔 zip（2× IO）。
缓存文件含 z 字段来源一致性，供 runner 与独立 verifier 共用同一份聚合结果。
"""
import glob
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import data_adapter_v5 as A

Q_VALUES = [0.90, 0.95]
SYMBOLS = ["BTCUSDT", "ETHUSDT"]
CACHE_DIR = os.path.join(HERE, "h3_bar_cache")


def aggregate(symbol):
    pat = os.path.join(A.DATA_ROOT, "spot_aggtrades", symbol, "*.zip")
    files = sorted(glob.glob(pat))
    slots = {q: {} for q in Q_VALUES}
    t0 = time.time()
    for n, p in enumerate(files, 1):
        rows = A._read_day(p)
        if not rows:
            continue
        qtys = [r[2] for r in rows]
        ths = {q: A._quantile_from(list(qtys), q) for q in Q_VALUES}
        for ts, price, qty, aggressive in rows:
            k = (ts // (4 * 3600 * 1000)) * 4 * 3600 * 1000
            for q in Q_VALUES:
                s = slots[q].get(k)
                if s is None:
                    slots[q][k] = {"t": k, "o": price, "h": price, "l": price, "c": price,
                                   "v": qty, "taker_buy_base_volume": qty if aggressive else 0.0,
                                   "large_buy_base_volume": qty if (aggressive and qty >= ths[q]) else 0.0,
                                   "large_base_volume": qty if qty >= ths[q] else 0.0}
                else:
                    s["h"] = max(s["h"], price); s["l"] = min(s["l"], price)
                    s["c"] = price; s["v"] += qty
                    if aggressive:
                        s["taker_buy_base_volume"] += qty
                    if qty >= ths[q]:
                        s["large_base_volume"] += qty
                        if aggressive:
                            s["large_buy_base_volume"] += qty
        if n % 20 == 0:
            print("  %s %d/%d files %.1fs" % (symbol, n, len(files), time.time() - t0), flush=True)

    out = {}
    for q in Q_VALUES:
        bars = []
        for s in slots[q].values():
            v = s["v"]
            s["ofi"] = s["taker_buy_base_volume"] / v if v > 0 else None
            s["lbi"] = (s["large_buy_base_volume"] / s["large_base_volume"]
                        if s["large_base_volume"] > 0 else None)
            bars.append(s)
        bars = A._sorted_unique(bars)
        out[q] = bars
        path = os.path.join(CACHE_DIR, "h3_bars_%s_q%s.json" % (symbol, str(q).replace(".", "")))
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"symbol": symbol, "q": q, "source": "spot_aggTrades_daily_4h_aggregated",
                       "n_bars": len(bars), "bars": bars}, f, ensure_ascii=False)
        print("WROTE %s bars=%d" % (path, len(bars)), flush=True)
    return out


def main():
    os.makedirs(CACHE_DIR, exist_ok=True)
    man = json.load(open(os.path.join(A.DATA_ROOT, "spot_aggtrades", "MANIFEST.json"), encoding="utf-8"))
    if man.get("total_success_files") != man.get("total_expected_files") or man.get("total_failed_files"):
        raise SystemExit("H3_COLLECTION_INCOMPLETE: %s/%s failed=%s" % (
            man.get("total_success_files"), man.get("total_expected_files"), man.get("total_failed_files")))
    for sym in SYMBOLS:
        aggregate(sym)


if __name__ == "__main__":
    main()
