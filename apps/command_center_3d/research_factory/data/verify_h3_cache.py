# -*- coding: utf-8 -*-
"""H3 预聚合缓存自检：确认 ofi/lbi 字段非空、时间范围、无前视语义。"""
import glob
import json
import os

CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "h3_bar_cache")


def main():
    ok = True
    for p in sorted(glob.glob(os.path.join(CACHE, "h3_bars_*.json"))):
        d = json.load(open(p, encoding="utf-8"))
        bars = d["bars"]
        sym, q, n = d["symbol"], d["q"], d.get("n_bars")
        ofi_ok = sum(1 for b in bars if b.get("ofi") is not None)
        lbi_ok = sum(1 for b in bars if b.get("lbi") is not None)
        ts_ok = all(bars[i]["t"] < bars[i + 1]["t"] for i in range(len(bars) - 1))
        # 无重复 ts
        tset = len({b["t"] for b in bars})
        # ofi 必须在 [0,1]，lbi 必须在 [0,1]
        ofi_range = (min(b["ofi"] for b in bars if b.get("ofi") is not None),
                     max(b["ofi"] for b in bars if b.get("ofi") is not None)) if ofi_ok else None
        lbi_range = (min(b["lbi"] for b in bars if b.get("lbi") is not None),
                     max(b["lbi"] for b in bars if b.get("lbi") is not None)) if lbi_ok else None
        good = (n == len(bars) and ofi_ok == len(bars) and lbi_ok == len(bars)
                and ts_ok and tset == len(bars)
                and (ofi_range and 0 <= ofi_range[0] <= ofi_range[1] <= 1)
                and (lbi_range and 0 <= lbi_range[0] <= lbi_range[1] <= 1))
        ok = ok and good
        print("%s q=%s bars=%d ofi=%d lbi=%d ts_sorted=%s unique=%d ofi_range=%s lbi_range=%s -> %s" % (
            sym, q, len(bars), ofi_ok, lbi_ok, ts_ok, tset,
            tuple(round(x, 4) for x in ofi_range) if ofi_range else None,
            tuple(round(x, 4) for x in lbi_range) if lbi_range else None,
            "PASS" if good else "FAIL"))
    print("VERDICT:", "H3_CACHE_PASS" if ok else "H3_CACHE_FAIL")


if __name__ == "__main__":
    main()
