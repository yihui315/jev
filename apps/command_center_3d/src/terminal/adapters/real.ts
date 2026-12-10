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
import type { TerminalSnapshot } from "./contracts";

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
      trades: [],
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
      ticker: [],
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
