// scripts/autopilot_e2e.mjs — autopilot 纸面闭环端到端验收
//
// 用真实行情 + 真实风控闸 + 真实纸面下单，在独立 session 里走一遍
// 「行情 → decision → 风控闸放行 → 纸面成交 → 账本变化」完整链路，
// 作为 100% 自主运行的可复现验收证据。
//
// 不伪造行情、不绕过风控、不触碰真实资金。全部走 JEV 权威纸面引擎。

import http from "node:http";
import crypto from "node:crypto";

const JEV = "http://127.0.0.1:4791";

// 用 node:http 而非 undici，避免 set-cookie 合并问题
function httpRequest(method, pathname, { cookie, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(pathname, JEV);
    const req = http.request({
      host: "127.0.0.1", port: 4791,
      method, path: u.pathname + u.search,
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}),
      },
    }, (res) => {
      const setCookies = res.headers["set-cookie"] || [];
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* non-json */ }
        resolve({ status: res.statusCode, json, setCookies });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function sha256(s) { return crypto.createHash("sha256").update(String(s)).digest("hex"); }
function round2(n) { return Math.round(n * 100) / 100; }

async function bootstrapSession() {
  const r = await httpRequest("POST", "/api/jev/paper/session");
  return (r.setCookies[0] || "").split(";")[0];
}

async function getAccount(cookie) {
  const r = await httpRequest("GET", "/api/jev/paper/account", { cookie });
  return r.json.data.account;
}

async function getKlines(symbol, interval = "1m", limit = 60) {
  const r = await httpRequest("GET", `/api/jev/market/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
  const arr = Array.isArray(r.json) ? r.json : (r.json.data || r.json.klines || []);
  return arr.map((k) => (Array.isArray(k) ? Number(k[4]) : Number(k.close || k.c || k)))
    .filter((v) => Number.isFinite(v) && v > 0);
}

async function placeOrder(cookie, order) {
  return httpRequest("POST", "/api/jev/paper/orders", { cookie, body: JSON.stringify(order) });
}

function computeZ(closes) {
  const n = closes.length;
  const mean = closes.reduce((a, b) => a + b, 0) / n;
  const variance = closes.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n;
  const std = Math.sqrt(variance);
  return { z: (closes[n - 1] - mean) / std, mean, std, last: closes[n - 1] };
}

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${name}${detail ? " — " + detail : ""}`);
}

async function main() {
  console.log("=== autopilot 纸面闭环端到端验收 ===\n");

  // 1. session 引导
  const cookie = await bootstrapSession();
  check("session 引导", !!cookie, "cookie 长度 " + (cookie ? cookie.length : 0));

  // 2. 初始账户（权威，cash=10000，无持仓）
  const acc0 = await getAccount(cookie);
  check("初始账户 cash=10000", acc0.cash === 10000, "cash=" + acc0.cash);
  check("初始账户无持仓", Object.keys(acc0.positions || {}).length === 0, JSON.stringify(acc0.positions));

  // 3. 真实行情（BTC klines）
  const closes = await getKlines("BTCUSDT");
  check("真实行情可达", closes.length >= 10, "kline 根数 " + closes.length);
  const z = computeZ(closes);
  const markPrice = z.last;
  console.log(`  真实 BTC 最新价 ${markPrice}，z-score ${round2(z.z)}`);

  // 4. 风控闸（BUY decision，真实行情 context）
  const { riskCheck, RISK_CODES } = await import("../server/ai/risk-gate.mjs");
  const marketContextId = "ctx-btc-e2e-" + sha256(String(markPrice)).slice(0, 6);
  const buyDecision = {
    schemaVersion: "jev.ai.decision/v1",
    strategyId: "autopilot-mean-reversion-v1",
    symbol: "BTCUSDT", action: "BUY", side: "BUY", orderType: "MARKET",
    quantity: 0.001, limitPrice: null, confidence: 0.5,
    reason: "e2e mean-reversion entry", riskFlags: [],
    marketContextId, validForSeconds: 60,
  };
  const buyContext = {
    market_context_id: marketContextId, symbol: "BTCUSDT",
    mark_price: Math.round(markPrice * 1e8), price_ts: new Date().toISOString(),
    mark_quality: "verified", expires_at: new Date(Date.now() + 60000).toISOString(),
    networkContext: null,
  };
  const gate = riskCheck({ decision: buyDecision, context: buyContext, nowMs: Date.now() });
  check("风控闸放行 BUY", gate.approved && gate.code === RISK_CODES.APPROVED, gate.code + " notional=" + (gate.evaluated && gate.evaluated.notional_usd));

  // 5. 纸面下单（真实成交）
  const cid = "ap-e2e-" + Date.now();
  const cfid = "cf-" + sha256(cid).slice(0, 16);
  const orderRes = await placeOrder(cookie, {
    clientOrderId: cid, confirmationId: cfid,
    symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.001, limitPrice: null,
  });
  check("纸面 BUY 成交", orderRes.status === 201 && orderRes.json.ok === true, "HTTP " + orderRes.status);

  // 6. 账本变化（cash 减少，position 建立）
  const acc1 = await getAccount(cookie);
  const cashDelta = round2(acc1.cash - acc0.cash);
  const pos = acc1.positions["BTCUSDT"];
  check("账本 cash 变化", cashDelta < 0, "cash " + acc0.cash + " -> " + acc1.cash + " (" + cashDelta + ")");
  check("持仓建立", pos && Number(pos.qty) === 0.001, "qty=" + (pos && pos.qty) + " avgPrice=" + (pos && pos.avgPrice));

  // 7. 幂等（相同 clientOrderId 重复下单 → HTTP 200 且账本不重复扣款）
  const dupRes = await placeOrder(cookie, {
    clientOrderId: cid, confirmationId: cfid,
    symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.001, limitPrice: null,
  });
  const accDup = await getAccount(cookie);
  const cashUnchanged = round2(accDup.cash) === round2(acc1.cash);
  const posUnchanged = Number(accDup.positions["BTCUSDT"].qty) === Number(acc1.positions["BTCUSDT"].qty);
  check("下单幂等（重复 cid → 200 且账本不变）",
    dupRes.status === 200 && cashUnchanged && posUnchanged,
    "HTTP " + dupRes.status + " cash 不变=" + cashUnchanged + " pos 不变=" + posUnchanged);

  // 8. 平仓（SELL 全部持仓，均值回归退出）
  const sellCid = "ap-e2e-sell-" + Date.now();
  const sellCfid = "cf-" + sha256(sellCid).slice(0, 16);
  const sellRes = await placeOrder(cookie, {
    clientOrderId: sellCid, confirmationId: sellCfid,
    symbol: "BTCUSDT", side: "SELL", type: "MARKET", quantity: 0.001, limitPrice: null,
  });
  check("纸面 SELL 平仓", sellRes.status === 201 && sellRes.json.ok === true, "HTTP " + sellRes.status);

  const acc2 = await getAccount(cookie);
  const closed = !acc2.positions["BTCUSDT"] || Number(acc2.positions["BTCUSDT"].qty) === 0;
  check("平仓后持仓归零", closed, JSON.stringify(acc2.positions));
  check("平仓后 realizedPnl 有记录", typeof acc2.realizedPnl === "number", "realizedPnl=" + acc2.realizedPnl);

  // 汇总
  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n=== 汇总: ${passed} PASS / ${failed} FAIL / ${results.length} 总 ===`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("E2E 崩溃:", e.message);
  process.exit(1);
});
