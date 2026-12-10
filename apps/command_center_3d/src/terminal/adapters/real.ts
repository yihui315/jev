/*
 * real adapter — 对接 JEV 现有 /api/jev 后端（复用，不重建）。
 *
 * 目标端点：JEV Trading Desk 单一数据适配器（vite proxy 转发到 4791 的
 * server/trading_api.mjs），其内部 import 冻结的 paper-server.mjs + D1 账本。
 *
 * 关键约束（继承 JEV 后端诚实性守卫）：
 *  - WebSocket 是 BLOCKED，只支持 REST 轮询；绝不伪造 WS LIVE。
 *  - 账本/成交/权益权威来自服务端（server-authoritative-paper）；前端只读。
 *  - 金额为十进制字符串。
 *  - session 通过 POST /paper/session + same-origin cookie bootstrap。
 */
import type { TerminalSnapshot, TickerItem, TradeRow, CorrelationMatrix, MarketDataProvider, MarketSourceId, MarketSourceStatus } from "./contracts";

const API_BASE = "/api/jev";

async function jevFetch<T>(rel: string, opts: RequestInit = {}): Promise<T> {
  const base = API_BASE.endsWith("/") ? API_BASE.slice(0, -1) : API_BASE;
  const url = base + (rel.startsWith("/") ? rel : "/" + rel);
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: { accept: "application/json", ...(opts.body ? { "content-type": "application/json" } : {}) },
    ...opts,
  });
  if (!res.ok) {
    throw new Error(`JEV ${rel} -> HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

function toStr(v: unknown, fallback = "0"): string {
  if (v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : fallback;
}

interface JevAccountEnvelope {
  ok: boolean;
  mode?: string;
  data?: {
    ok?: boolean;
    mode?: string;
    account?: Record<string, unknown>;
    summary?: Record<string, unknown>;
    marks?: Record<string, unknown>;
    markQuality?: string;
  };
  account?: Record<string, unknown>;
  summary?: Record<string, unknown>;
  marks?: Record<string, unknown>;
  markQuality?: string;
  [k: string]: unknown;
}

let sessionBootstrapped = false;

/* —— G9 数据映射：从 JEV 真实端点映射 ticker 与 trades —— */

/* Binance 24hr ticker → 统一 TickerItem（source=Binance REST, channel=REST_POLLING） */
function mapTicker(payload: unknown): { items: TickerItem[]; source: string } {
  const arr = Array.isArray(payload) ? payload : [];
  const items: TickerItem[] = arr.map((t: Record<string, unknown>) => {
    const price = Number(t.lastPrice ?? t.last ?? 0);
    const chg = Number(t.priceChangePercent ?? t.changePercent ?? 0);
    return {
      symbol: String(t.symbol ?? "").replace("USDT", "/USDT"),
      price: price >= 1 ? price.toFixed(2) : price.toFixed(6),
      change_pct: chg.toFixed(2),
      up: chg >= 0,
    };
  });
  return { items, source: "binance:/ticker/24hr (REST_POLLING)" };
}

/* 服务端订单/成交投影 → 统一 TradeRow（source=server-authoritative projection） */
function mapTrades(payload: unknown): TradeRow[] {
  const data = (payload as { data?: { trades?: unknown[]; orders?: unknown[] } })?.data;
  const trades = Array.isArray(data?.trades) ? data!.trades : [];
  return trades.slice(0, 40).map((rawT: unknown, i: number) => {
    const t = rawT as Record<string, unknown>;
    const price = Number(t.price ?? t.avgPrice ?? 0);
    const qty = Number(t.quantity ?? t.qty ?? 0);
    return {
      id: String(t.id ?? t.tradeId ?? t.confirmationId ?? `jev-t-${i}`),
      ts: String(t.ts ?? t.time ?? t.filledAt ?? new Date().toISOString()),
      symbol: String(t.symbol ?? "").replace("USDT", "/USDT"),
      side: String(t.side ?? "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY",
      price: price >= 1 ? price.toFixed(2) : price.toFixed(6),
      qty: qty.toFixed(6),
      notional: (price * qty).toFixed(2),
      fee: "0.00",
      strategy_id: t.strategyId ? String(t.strategyId) : null,
      status: String(t.status ?? "FILLED").toUpperCase(),
    };
  });
}

/* —— G14 真实行情与数据质量：MarketDataProvider 多源抽象 —— */

/* 可用的公开行情源（按地域可达性排序；当前环境仅 Binance data-api 可达） */
const MARKET_SOURCES: { id: MarketSourceId; base: string; note: string }[] = [
  { id: "binance", base: "https://data-api.binance.vision/api/v3", note: "Binance 公开数据源（当前环境可达，主源）" },
  { id: "okx", base: "https://www.okx.com/api/v5", note: "OKX 公开 API" },
  { id: "bybit", base: "https://api.bybit.com/v5", note: "Bybit 公开 API" },
  { id: "kraken", base: "https://api.kraken.com/0/public", note: "Kraken 公开 API" },
  { id: "coinbase", base: "https://api.coinbase.com/v2", note: "Coinbase 公开 API" },
];

/* 行情源状态缓存（探测一次，避免每次快照都探测所有源） */
const sourceStatus = new Map<MarketSourceId, { status: MarketSourceStatus; latency: number | null; checked: string }>();

async function probeSource(id: MarketSourceId, base: string): Promise<{ status: MarketSourceStatus; latency: number | null }> {
  const cached = sourceStatus.get(id);
  if (cached && Date.now() - new Date(cached.checked).getTime() < 300_000) {
    return { status: cached.status, latency: cached.latency };
  }
  const started = performance.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    // 仅探测公开 ticker 端点（只读，无需 API key）
    const probeUrl = id === "binance" ? `${base}/ticker/price?symbol=BTCUSDT`
      : id === "okx" ? `${base}/market/ticker?instId=BTC-USDT`
      : id === "bybit" ? `${base}/market/tickers?category=spot&symbol=BTCUSDT`
      : id === "kraken" ? `${base}/Ticker?pair=XBTUSD`
      : `${base}/prices/BTC-USD/spot`;
    const res = await fetch(probeUrl, { signal: ctrl.signal });
    clearTimeout(timer);
    const latency = Math.round(performance.now() - started);
    const status: MarketSourceStatus = res.ok ? "LIVE" : "DEGRADED";
    sourceStatus.set(id, { status, latency, checked: new Date().toISOString() });
    return { status, latency };
  } catch {
    // 网络不可达/地域限制/超时 → BLOCKED（不绕过，不伪造）
    sourceStatus.set(id, { status: "BLOCKED", latency: null, checked: new Date().toISOString() });
    return { status: "BLOCKED", latency: null };
  }
}

/* Binance MarketDataProvider（唯一当前可达源，作为主源） */
export const binanceProvider: MarketDataProvider = {
  id: "binance",
  status: "LIVE",
  async fetchTicker(symbols: string[]) {
    const res = await jevFetch<{ data?: unknown }>(
      "/market/ticker?symbols=" + encodeURIComponent(JSON.stringify(symbols))
    );
    return mapTicker(res?.data ?? res).items;
  },
  async fetchKlines(symbol: string, interval: string, limit: number) {
    const res = await jevFetch<{ data?: unknown }>(
      `/market/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`
    );
    const arr = Array.isArray(res?.data) ? res.data : [];
    return arr.map((k) => (Array.isArray(k) ? k.map(Number) : []));
  },
};

/* —— G14：真实资产相关性（Pearson 相关系数，基于真实历史收益序列） —— */

/**
 * 用 klines 收盘价序列计算资产的日志收益率，再算 Pearson 相关系数。
 * 这是真实历史收益序列（REAL），非合成动画数据。
 */
function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  const ma = a.slice(0, n).reduce((s, v) => s + v, 0) / n;
  const mb = b.slice(0, n).reduce((s, v) => s + v, 0) / n;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma, db = b[i] - mb;
    cov += da * db; va += da * da; vb += db * db;
  }
  const denom = Math.sqrt(va * vb);
  return denom === 0 ? 0 : cov / denom;
}

async function computeCorrelationMatrix(symbols: string[], interval = "1h", limit = 48): Promise<CorrelationMatrix | null> {
  try {
    // 拉取每个资产的 klines 收盘价，算日志收益率序列
    const closeSeries = new Map<string, number[]>();
    for (const sym of symbols) {
      try {
        const klines = await binanceProvider.fetchKlines(sym, interval, limit);
        const closes = klines.map((k) => k[4]).filter((v) => Number.isFinite(v) && v > 0);
        if (closes.length < 8) continue;
        // 日志收益率
        const rets: number[] = [];
        for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
        closeSeries.set(sym, rets);
      } catch {
        /* 单个资产失败不阻断整体 */
      }
    }
    const validSymbols = [...closeSeries.keys()];
    if (validSymbols.length < 2) return null;
    const matrix: number[][] = validSymbols.map((s1) =>
      validSymbols.map((s2) => (s1 === s2 ? 1 : pearson(closeSeries.get(s1)!, closeSeries.get(s2)!)))
    );
    return {
      symbols: validSymbols,
      matrix,
      source: "/api/jev/market/klines (Binance REST, 真实历史收益序列)",
      computed_at: new Date().toISOString(),
      window: `${interval} x ${limit}`,
      is_real: true,
    };
  } catch {
    return null;
  }
}

/* 从权威 summary/account 映射为统一 AccountState（数据可能在 data 信封内） */function mapAccount(env: JevAccountEnvelope): TerminalSnapshot["account"] {
  const inner = (env.data ?? env) as Record<string, unknown>;
  const acct = (inner.account ?? env.account ?? {}) as Record<string, unknown>;
  const sum = (inner.summary ?? env.summary ?? {}) as Record<string, unknown>;
  const initial = toStr(acct.initialCash ?? acct.cash ?? 0);
  const equity = toStr(sum.equity ?? acct.cash ?? 0);
  const cash = toStr(sum.availableCash ?? sum.cash ?? acct.cash ?? 0);
  const dayStart = toStr(acct.dayStartEquity ?? initial);
  const peak = toStr(acct.equityPeak ?? equity);

  return {
    initial_balance: initial,
    equity,
    available: cash,
    realized_pnl: toStr(sum.realizedPnl ?? 0),
    unrealized_pnl: toStr(sum.unrealizedPnl ?? 0),
    today_return_pct:
      Number(dayStart) > 0
        ? (((Number(equity) - Number(dayStart)) / Number(dayStart)) * 100).toFixed(2)
        : "0",
    position_usage_pct: toStr(sum.exposurePct ?? 0),
    day_start_equity: dayStart,
    equity_peak: peak,
    daily_loss_locked: Boolean(sum.dailyLossLocked),
    drawdown_locked: Boolean(sum.drawdownLocked),
  };
}

export interface RealAdapter {
  fetchSnapshot(): Promise<TerminalSnapshot>;
  placeOrder(body: {
    symbol: string;
    side: "BUY" | "SELL";
    type: "MARKET" | "LIMIT";
    qty: string;
    strategy_id?: string;
  }): Promise<unknown>;
  available(): Promise<boolean>;
}

export const realAdapter: RealAdapter = {
  async available(): Promise<boolean> {
    try {
      await jevFetch("/health");
      return true;
    } catch {
      return false;
    }
  },

  async fetchSnapshot(): Promise<TerminalSnapshot> {
    const now = Date.now();
    // 首次 bootstrap session（幂等，服务端可重复）
    if (!sessionBootstrapped) {
      try {
        await jevFetch("/paper/session", { method: "POST", body: "{}" });
        sessionBootstrapped = true;
      } catch {
        /* session 可能已活跃或后端不可达，继续尝试 account */
      }
    }

    const raw = await jevFetch<JevAccountEnvelope>("/paper/account");
    const innerOk = raw.ok ?? raw.data?.ok ?? false;
    const account = innerOk ? mapAccount(raw) : null;

    // G9: 并行拉取真实行情 ticker 与订单/成交投影（失败不阻断主快照）
    let ticker: TickerItem[] = [];
    let tickerSource = "UNAVAILABLE";
    let trades: TradeRow[] = [];
    let tradesSource = "UNAVAILABLE";
    try {
      const tk = await jevFetch<{ data?: unknown }>(
        "/market/ticker?symbols=" + encodeURIComponent(JSON.stringify(["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "LINKUSDT"]))
      );
      const mapped = mapTicker(tk?.data ?? tk);
      ticker = mapped.items;
      tickerSource = mapped.source;
    } catch {
      ticker = [];
      tickerSource = "UNAVAILABLE (market REST blocked)";
    }
    try {
      const od = await jevFetch<{ data?: unknown }>("/paper/orders");
      trades = mapTrades(od);
      tradesSource = "/api/jev/paper/orders (server projection)";
    } catch {
      trades = [];
      tradesSource = "UNAVAILABLE";
    }

    // G14: 并行计算真实资产相关性（基于 klines 历史收益序列，非合成）
    // 与行情源状态探测（多源可达性，仅 Binance 可达时其余标记 BLOCKED）
    const [correlation] = await Promise.all([
      computeCorrelationMatrix(["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT"]).catch(() => null),
      // 行情源探测（后台，不阻塞快照）
      (async () => {
        for (const s of MARKET_SOURCES) {
          if (s.id !== "binance") void probeSource(s.id, s.base);
        }
      })(),
    ]);

    // G9: agent_log 与 scores 无真实数据源（agents=BLOCKED, strategies=NO_DATA），
    // 明确标记 UNAVAILABLE，绝不伪造 Agent 执行结果或策略评分。
    return {
      meta: {
        snapshot_id: `jev-${now}`,
        sequence: 0,
        event_time: new Date(now).toISOString(),
        received_at: new Date(now).toISOString(),
        source: "/api/jev/paper/account",
        mode: "PUBLIC_PAPER",
        account_id: "jev-paper",
        strategy_id: null,
      },
      account,
      positions: [],
      trades,
      agent_log: [],
      risk: {
        trading_mode: "paper",
        live_trading_enabled: false,
        kill_switch: false,
        daily_loss_locked: account?.daily_loss_locked ?? false,
        drawdown_locked: account?.drawdown_locked ?? false,
        strategy_paused: false,
        symbol_restricted: [],
        current_equity: account?.equity ?? "0",
      },
      ticker,
      scores: [],
      correlation,
    };
  },

  async placeOrder(body) {
    // JEV 引擎 validateInput 仅允许：clientOrderId/confirmationId/symbol/side/type/quantity/limitPrice
    // confirmationId 为幂等键，规则 /^[a-zA-Z0-9._:-]{8,100}$/
    const cid = `confirm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return jevFetch("/paper/orders", {
      method: "POST",
      body: JSON.stringify({
        symbol: body.symbol,
        side: body.side,
        type: body.type,
        quantity: body.qty,
        clientOrderId: `wtip-${Date.now().toString(36)}`,
        confirmationId: cid,
        ...(body.type === "LIMIT" && (body as { limitPrice?: string }).limitPrice
          ? { limitPrice: (body as { limitPrice?: string }).limitPrice }
          : {}),
      }),
    });
  },
};
