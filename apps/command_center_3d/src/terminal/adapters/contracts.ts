/*
 * 终端复刻 — 统一数据契约 V1.0
 * 金额用十进制字符串（Decimal 语义），不落二进制浮点。
 * 数据来源分三种域：PAPER / DEMO / UNAVAILABLE，绝不伪造 REAL。
 */
export type DataDomain = "PAPER" | "DEMO" | "UNAVAILABLE";

export type DataMode = "DEMO" | "PUBLIC_PAPER";

export interface SnapshotMeta {
  snapshot_id: string;
  sequence: number;
  event_time: string;   // ISO-8601 UTC
  received_at: string;  // ISO-8601 UTC
  source: string;       // e.g. "fixture" | "/api/jev/paper/account"
  mode: DataMode;
  account_id: string;
  strategy_id: string | null;
}

export interface AccountState {
  initial_balance: string;
  equity: string;            // 权威快照权益
  available: string;         // 可用现金
  realized_pnl: string;
  unrealized_pnl: string;
  today_return_pct: string;
  position_usage_pct: string;
  day_start_equity: string;
  equity_peak: string;
  daily_loss_locked: boolean;
  drawdown_locked: boolean;
}

export interface PositionRow {
  symbol: string;
  qty: string;
  avg_price: string;
  mark_price: string;
  unrealized_pnl: string;
  side: "LONG" | "SHORT";
}

export interface TradeRow {
  id: string;
  ts: string;          // ISO UTC
  symbol: string;
  side: "BUY" | "SELL";
  price: string;
  qty: string;
  notional: string;
  fee: string;
  strategy_id: string | null;
  status: string;
}

export interface AgentLogRow {
  seq: number;
  ts: string;
  agent: string;       // Coordinator / Analyst / Risk / ...
  action: string;
  status: string;
  detail: string;
}

export interface RiskState {
  trading_mode: "paper";
  live_trading_enabled: false;
  kill_switch: boolean;
  daily_loss_locked: boolean;
  drawdown_locked: boolean;
  strategy_paused: boolean;
  symbol_restricted: string[];
  current_equity: string;
}

export interface TickerItem {
  symbol: string;
  price: string;
  change_pct: string;
  up: boolean;
}

export interface ScoreRow {
  symbol: string;
  score: number | null;       // 缺数据 => null，不出分数
  trend: number | null;
  momentum: number | null;
  liquidity: number | null;
  volatility_risk: number | null;
  confidence: number | null;
  sparkline: number[];
  signal: "BUY" | "SELL" | "NEUTRAL" | "NONE";
}

export interface TerminalSnapshot {
  meta: SnapshotMeta;
  account: AccountState | null;
  positions: PositionRow[];
  trades: TradeRow[];
  agent_log: AgentLogRow[];
  risk: RiskState;
  ticker: TickerItem[];
  scores: ScoreRow[];
}

/* 后端契约（对接 /api/jev 时使用，与现有 JEV paper 契约一致） */
export interface JevPaperAccount {
  cash: string | number;
  equity: string | number;
  positions: Record<string, { qty: string | number; avgPrice: string | number }>;
  orders: unknown[];
  trades: unknown[];
  equityPeak: string | number;
  dayStartEquity: string | number;
  [k: string]: unknown;
}
