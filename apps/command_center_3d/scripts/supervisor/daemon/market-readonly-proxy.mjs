// scripts/supervisor/daemon/market-readonly-proxy.mjs — 最小只读行情透传代理
//
// 定位：research 数据采集（data-collector.mjs）需要一个 /api/jev/market/klines 端点，
// 而该端点由正式交易桌后端 trading_api.mjs（4791）提供。为避免在 research 场景下
// 启动正式后端（会加载/打开真实交易账本 trading_desk.sqlite，属生产级操作），
// 本代理只实现「只读行情透传」：直接转发 data-api.binance.vision 的 klines，
// 不触碰任何账本、不承载任何交易路径。
//
// 硬约束：
//   - 仅绑定 127.0.0.1，端口可配（默认 4793，避免与正式 4791 冲突）。
//   - 只实现 GET /api/jev/market/klines，其余一律 404。
//   - 只读转发 Binance REST，不做任何写操作、不伪造数据、不缓存半态。
//   - 与 research 的 JEV_BACKEND 环境变量配合：JEV_BACKEND=http://127.0.0.1:4793。

import { createServer } from "node:http";

const HOST = "127.0.0.1";
const PORT = Number(process.env.MARKET_PROXY_PORT || 4793);
const VERIFIED_HOST = "data-api.binance.vision";
const MARKET_BASE = `https://${VERIFIED_HOST}/api/v3`;

async function fetchBinanceKlines(symbol, interval, limit) {
  const safeSymbol = /^[A-Z0-9]{3,20}$/.test(symbol) ? symbol : "BTCUSDT";
  const safeInterval = /^[0-9]+[mhdw]$/.test(interval) ? interval : "1h";
  const safeLimit = Math.min(1000, Math.max(10, Number(limit) || 200));
  const url = `${MARKET_BASE}/klines?symbol=${encodeURIComponent(safeSymbol)}&interval=${safeInterval}&limit=${safeLimit}`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`BINANCE_HTTP_${res.status}`);
  const data = await res.json();
  return { data, source: VERIFIED_HOST, isReal: true, symbol: safeSymbol, interval: safeInterval };
}

const server = createServer(async (req, res) => {
  const u = new URL(req.url, `http://${HOST}:${PORT}`);
  res.setHeader("content-type", "application/json; charset=utf-8");

  if (req.method === "GET" && u.pathname === "/api/jev/market/klines") {
    try {
      const symbol = (u.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
      const interval = u.searchParams.get("interval") || "1h";
      const limit = u.searchParams.get("limit") || "200";
      const payload = await fetchBinanceKlines(symbol, interval, limit);
      res.statusCode = 200;
      res.end(JSON.stringify(payload));
    } catch (err) {
      res.statusCode = 502;
      res.end(JSON.stringify({ ok: false, error: String(err.message || err), code: "MARKET_UNAVAILABLE" }));
    }
    return;
  }

  if (req.method === "GET" && u.pathname === "/health") {
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, role: "market-readonly-proxy", market: VERIFIED_HOST }));
    return;
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ ok: false, error: "NOT_FOUND (readonly proxy: klines only)" }));
});

server.listen(PORT, HOST, () => {
  console.log(`[market-readonly-proxy] listening http://${HOST}:${PORT} (klines -> ${VERIFIED_HOST})`);
});

process.on("SIGTERM", () => server.close(() => process.exit(0)));
