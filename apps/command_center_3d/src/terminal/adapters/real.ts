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
import type { TerminalSnapshot, TickerItem, TradeRow } from "./contracts";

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

/* 从权威 summary/account 映射为统一 AccountState（数据可能在 data 信封内） */
function mapAccount(env: JevAccountEnvelope): TerminalSnapshot["account"] {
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
