/*
 * deterministic fixture adapter — 可复现 DEMO 数据源。
 * 固定种子 PRNG，同一 seed 每次生成完全一致的序列，供前端 G1 阶段使用。
 * 所有数值标记 domain=DEMO，绝不冒充 REAL 或 PAPER。
 * 真实后端（/api/jev）对接时由 realAdapter 提供，与此共享同一 TerminalSnapshot 契约。
 */
import type { TerminalSnapshot, ScoreRow, TradeRow, AgentLogRow, TickerItem } from "./contracts";

/* 固定种子 PRNG（mulberry32） */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYMBOLS = ["BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "DOGE", "LINK"];
const BASE_PRICES: Record<string, number> = {
  BTC: 92700, ETH: 3400, SOL: 210, BNB: 620, XRP: 2.4, ADA: 0.95, DOGE: 0.32, LINK: 18.5,
};

export interface FixtureOpts {
  seed?: number;
  ticks?: number;
}

export function createFixture(opts: FixtureOpts = {}): TerminalSnapshot {
  const seed = opts.seed ?? 1337;
  const rng = mulberry32(seed);
  const now = Date.now();

  const f2 = (v: number) => v.toFixed(2);
  const f6 = (v: number) => v.toFixed(6);

  // 账户（DEMO 标记）
  const initialBalance = 100000;
  const equity = 99362.42 + (rng() - 0.5) * 120;
  const realized = -1280.5 + rng() * 200;
  const unrealized = equity - initialBalance - realized;

  const account = {
    initial_balance: f2(initialBalance),
    equity: f2(equity),
    available: f2(equity * (0.6 + rng() * 0.2)),
    realized_pnl: f2(realized),
    unrealized_pnl: f2(unrealized),
    today_return_pct: f2((equity / initialBalance - 1) * 100),
    position_usage_pct: f2(18 + rng() * 20),
    day_start_equity: f2(initialBalance * 1.004),
    equity_peak: f2(equity * 1.012),
    daily_loss_locked: false,
    drawdown_locked: false,
  };

  // ticker
  const ticker: TickerItem[] = SYMBOLS.map((s) => {
    const base = BASE_PRICES[s];
    const chg = (rng() - 0.5) * 0.04;
    const up = chg >= 0;
    const price = base * (1 + chg);
    return {
      symbol: `${s}/USDT`,
      price: price >= 1 ? f2(price) : f6(price),
      change_pct: (chg * 100).toFixed(2),
      up,
    };
  });

  // scores
  const scores: ScoreRow[] = SYMBOLS.map((s, i) => {
    const score = 35 + rng() * 60;
    const spark = Array.from({ length: 20 }, () => 40 + rng() * 60);
    const sig: ScoreRow["signal"] = i % 3 === 0 ? "BUY" : i % 3 === 1 ? "NEUTRAL" : "SELL";
    return {
      symbol: `${s}/USDT`,
      score: Math.round(score),
      trend: Math.round(rng() * 100),
      momentum: Math.round(rng() * 100),
      liquidity: Math.round(rng() * 100),
      volatility_risk: Math.round(rng() * 100),
      confidence: Math.round(50 + rng() * 50),
      sparkline: spark,
      signal: sig,
    };
  });

  // trades
  const trades: TradeRow[] = Array.from({ length: 12 }, (_, i) => {
    const s = SYMBOLS[Math.floor(rng() * SYMBOLS.length)];
    const base = BASE_PRICES[s];
    const side: "BUY" | "SELL" = rng() > 0.5 ? "BUY" : "SELL";
    const qty = 0.01 + rng() * 2;
    const price = base * (1 + (rng() - 0.5) * 0.01);
    return {
      id: `T-${seed}-${i}`,
      ts: new Date(now - i * 1500).toISOString(),
      symbol: `${s}/USDT`,
      side,
      price: price >= 1 ? f2(price) : f6(price),
      qty: f6(qty),
      notional: f2(price * qty),
      fee: f2(price * qty * 0.001),
      strategy_id: `s_${i % 5}`,
      status: "FILLED",
    };
  });

  // agent log
  const AGENTS = ["ANALYST", "STRATEGIST", "RISK", "EXECUTOR", "COORDINATOR", "CLOSER"];
  const ACTIONS = ["scan", "score", "review", "paper-order", "fill", "rebalance"];
  const agentLog: AgentLogRow[] = Array.from({ length: 14 }, (_, i) => ({
    seq: i,
    ts: new Date(now - i * 800).toISOString(),
    agent: AGENTS[Math.floor(rng() * AGENTS.length)],
    action: ACTIONS[Math.floor(rng() * ACTIONS.length)],
    status: rng() > 0.15 ? "OK" : "RISK-REJECT",
    detail: `symbol=${SYMBOLS[Math.floor(rng() * SYMBOLS.length)]}/USDT`,
  }));

  const positions = SYMBOLS.slice(0, 3).map((s) => {
    const qty = 0.1 + rng() * 1.5;
    const avg = BASE_PRICES[s];
    const mark = avg * (1 + (rng() - 0.5) * 0.02);
    return {
      symbol: `${s}/USDT`,
      qty: f6(qty),
      avg_price: f2(avg),
      mark_price: f2(mark),
      unrealized_pnl: f2((mark - avg) * qty),
      side: "LONG" as const,
    };
  });

  return {
    meta: {
      snapshot_id: `fix-${seed}`,
      sequence: 0,
      event_time: new Date(now).toISOString(),
      received_at: new Date(now).toISOString(),
      source: "fixture",
      mode: "DEMO",
      account_id: "demo-account",
      strategy_id: null,
    },
    account,
    positions,
    trades,
    agent_log: agentLog,
    risk: {
      trading_mode: "paper",
      live_trading_enabled: false,
      kill_switch: false,
      daily_loss_locked: false,
      drawdown_locked: false,
      strategy_paused: false,
      symbol_restricted: [],
      current_equity: f2(equity),
    },
    ticker,
    scores,
  };
}
