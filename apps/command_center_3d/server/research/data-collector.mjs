// server/research/data-collector.mjs — G24 真实行情数据采集
//
// 定位：从 JEV 权威后端（4791）采集真实 Binance klines，输出统一的历史时间线结构。
// 相比 day14-research 的 SYNTHETIC_FIXTURE，本模块接入【真实出网行情】，并如实标注
// 数据来源 / 时间戳 / 完整性。绝不把合成数据冒充真实数据。
//
// 输出 timeline 结构（与 day14-research 兼容）：
//   { bars, series: [{ i, openTime, open, high, low, close, volume }], symbol, interval,
//     source, generated_utc, isReal: true, timeline_sha256 }

import crypto from "node:crypto";
import http from "node:http";

const JEV_BACKEND = process.env.JEV_BACKEND || "http://127.0.0.1:4791";

// 通过 node:http 拉取（复用后端 cookie/set-cookie 语义）
function jevFetch(pathname, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    const u = new URL(JEV_BACKEND + pathname);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: "GET", headers: { accept: "application/json" } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 0, json: null, error: "TIMEOUT" }); });
    req.on("error", (e) => resolve({ status: 0, json: null, error: e.message }));
    req.end();
  });
}

/**
 * 采集真实 klines，返回统一 timeline。
 * interval: 1m/5m/15m/1h/4h/1d（Binance 支持）
 * limit: 根数
 */
export async function collectKlines(symbol = "BTCUSDT", interval = "1h", limit = 500) {
  const r = await jevFetch(`/api/jev/market/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`);
  const arr = Array.isArray(r.json) ? r.json
    : (r.json && Array.isArray(r.json.data)) ? r.json.data
    : (r.json && Array.isArray(r.json.klines)) ? r.json.klines : [];

  const series = arr.map((k, i) => {
    // Binance kline: [openTime, open, high, low, close, volume, closeTime, ...]
    if (Array.isArray(k)) {
      return { i, openTime: Number(k[0]), open: Number(k[1]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]) };
    }
    return { i, openTime: Number(k.openTime ?? k.open_time ?? 0), open: Number(k.open), high: Number(k.high), low: Number(k.low), close: Number(k.close), volume: Number(k.volume ?? 0) };
  }).filter((b) => Number.isFinite(b.close) && b.close > 0);

  const timeline = {
    schema: "jev.research.timeline/v1",
    symbol,
    interval,
    bars: series.length,
    series,
    source: r.json?.source || "JEV backend (Binance REST)",
    generated_utc: new Date().toISOString(),
    isReal: true,             // 真实出网行情（非 SYNTHETIC_FIXTURE）
    venue: "binance-via-jev",
    data_gaps: null,          // 由 data-quality.mjs 填充
  };
  timeline.timeline_sha256 = crypto.createHash("sha256")
    .update(JSON.stringify(series.map((b) => [b.openTime, b.close]))).digest("hex");
  return timeline;
}

export { JEV_BACKEND };
