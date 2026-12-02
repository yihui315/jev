# -*- coding: utf-8 -*-
"""V5 DATA EDGE 数据适配层：把非 K 线归档转换为冻结引擎可消费的 bar 序列。

不改冻结引擎（SHA 0a7288ec…）。本模块只负责：
  - H3: 逐笔 aggTrades -> 4h bar（含 ofi / lbi 分层字段）
  - H1: funding 8h 点 + mark 4h 价格 -> bar（含 funding_rate）
  - H4: mark/index/spot 4h -> bar（含 basis）
所有时间戳统一 ms；所有字段只用 <= 当前 bar 的可见数据。
"""
import glob
import math
import os
import zipfile

DATA_ROOT = "D:/数据分析/jev_v3_p0_baseline/data_edge/raw"


def _norm_ts(ts):
    """13 位 ms / 16 位 µs 统一为 ms。"""
    ts = int(ts)
    return ts // 1000 if ts >= 10 ** 14 else ts


def _csv_lines(path):
    """流式产出 zip 内 CSV 行（bytes），自动跳过表头。"""
    with zipfile.ZipFile(path) as z:
        members = sorted(x for x in z.namelist() if x.lower().endswith(".csv"))
        for m in members:
            with z.open(m) as fh:
                first = True
                for line in fh:
                    if first:
                        first = False
                        head = line.lstrip().lower()
                        if head.startswith(b"open_time") or head.startswith(b"calc_time") or head.startswith(b"aggtradeid"):
                            continue
                    if line.strip():
                        yield line


def _sorted_unique(bars):
    d = {}
    for b in bars:
        d[int(b["t"])] = b
    return [d[k] for k in sorted(d)]


# ---------------------------------------------------------------------------
# H1: funding + mark
# ---------------------------------------------------------------------------
def load_mark_bars(symbol):
    pat = os.path.join(DATA_ROOT, "mark_monthly", symbol, "*.zip")
    out = []
    for p in sorted(glob.glob(pat)):
        for line in _csv_lines(p):
            a = line.strip().split(b",")
            if len(a) < 5:
                continue
            try:
                t = _norm_ts(a[0])
                o, h, l, c = (float(a[i]) for i in (1, 2, 3, 4))
                v = float(a[5]) if len(a) > 5 else 0.0
            except (ValueError, IndexError):
                continue
            out.append({"t": t, "o": o, "h": h, "l": l, "c": c, "v": v})
    return _sorted_unique(out)


def load_funding_points(symbol):
    pat = os.path.join(DATA_ROOT, "funding_um", symbol, "*.zip")
    pts = []
    for p in sorted(glob.glob(pat)):
        for line in _csv_lines(p):
            a = line.strip().split(b",")
            if len(a) < 3:
                continue
            try:
                pts.append((_norm_ts(a[0]), float(a[2])))
            except (ValueError, IndexError):
                continue
    return sorted(set(pts))


def build_h1_bars(symbol):
    """funding 8h 点向前填充到 mark 4h bar；只允许 calc_time <= bar.t。"""
    bars = load_mark_bars(symbol)
    pts = load_funding_points(symbol)
    if not bars or not pts:
        return []
    ts = [p[0] for p in pts]
    import bisect
    for b in bars:
        pos = bisect.bisect_right(ts, b["t"]) - 1
        b["funding_rate"] = pts[pos][1] if pos >= 0 else None
        b["funding_calc_time"] = pts[pos][0] if pos >= 0 else None
    return bars


# ---------------------------------------------------------------------------
# H4: basis
# ---------------------------------------------------------------------------
def load_basis_bars(symbol):
    mark = os.path.join(DATA_ROOT, "basis", "um_markPriceKlines", symbol, "*.zip")
    idx = os.path.join(DATA_ROOT, "basis", "um_indexPriceKlines", symbol, "*.zip")

    def read(pat):
        d = {}
        for p in sorted(glob.glob(pat)):
            for line in _csv_lines(p):
                a = line.strip().split(b",")
                if len(a) < 5:
                    continue
                try:
                    t = _norm_ts(a[0])
                    d[t] = {"o": float(a[1]), "h": float(a[2]), "l": float(a[3]),
                            "c": float(a[4]), "v": float(a[5]) if len(a) > 5 else 0.0}
                except (ValueError, IndexError):
                    continue
        return d

    mb, ib = read(mark), read(idx)
    out = []
    for t in sorted(set(mb) & set(ib)):
        m, x = mb[t], ib[t]
        if x["c"] <= 0:
            continue
        out.append({"t": t, "o": m["o"], "h": m["h"], "l": m["l"], "c": m["c"], "v": m["v"],
                    "index_close": x["c"],
                    "basis": (m["c"] - x["c"]) / x["c"]})
    return out


# ---------------------------------------------------------------------------
# H3: 逐笔 aggTrades -> 4h bar
# ---------------------------------------------------------------------------
def _quantile_from(vals, q):
    if not vals:
        return None
    vals.sort()
    pos = (len(vals) - 1) * float(q)
    lo, hi = int(math.floor(pos)), int(math.ceil(pos))
    return vals[lo] if lo == hi else vals[lo] + (vals[hi] - vals[lo]) * (pos - lo)


def _read_day(path):
    """单日 zip 只读一遍，返回 (ts, price, qty, aggressive_buy) 列表。"""
    rows = []
    for line in _csv_lines(path):
        a = line.rstrip(b"\n").split(b",")
        if len(a) < 7:
            continue
        try:
            rows.append((_norm_ts(a[5]), float(a[1]), float(a[2]),
                         a[6].strip().lower() not in (b"true", b"1")))
        except (ValueError, IndexError):
            continue
    return rows


def load_aggtrades_bars(symbol, q):
    """把逐笔归档聚合为 4h bar。q 为当日大单分位阈值（0.90/0.95）。"""
    pat = os.path.join(DATA_ROOT, "spot_aggtrades", symbol, "*.zip")
    out = []
    for p in sorted(glob.glob(pat)):
        rows = _read_day(p)
        if not rows:
            continue
        thr = _quantile_from([r[2] for r in rows], q)
        slots = {}
        for ts, price, qty, aggressive_buy in rows:
            k = (ts // (4 * 3600 * 1000)) * 4 * 3600 * 1000
            s = slots.get(k)
            if s is None:
                slots[k] = {"t": k, "o": price, "h": price, "l": price, "c": price,
                            "v": qty, "taker_buy_base_volume": 0.0,
                            "large_buy_base_volume": 0.0, "large_base_volume": 0.0}
                s = slots[k]
            else:
                s["h"] = max(s["h"], price); s["l"] = min(s["l"], price)
                s["c"] = price; s["v"] += qty
            # is_buyer_maker=True -> 主动方为卖方；主动买入必须取反（已在 _read_day 归一）
            if aggressive_buy:
                s["taker_buy_base_volume"] += qty
            if qty >= thr:
                s["large_base_volume"] += qty
                if aggressive_buy:
                    s["large_buy_base_volume"] += qty
        for s in slots.values():
            v = s["v"]
            s["ofi"] = s["taker_buy_base_volume"] / v if v > 0 else None
            s["lbi"] = (s["large_buy_base_volume"] / s["large_base_volume"]
                        if s["large_base_volume"] > 0 else None)
        out.extend(slots.values())
    return _sorted_unique(out)
