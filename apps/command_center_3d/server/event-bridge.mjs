// JEV Event Bridge — 独立只读事件桥（G15）
//
// 设计原则：
//  - 冻结文件（server/trading_api.mjs）不得修改，本服务是独立进程。
//  - 不建立第二套交易账本，不修改冻结撮合引擎。
//  - 只读轮询 JEV 权威后端（4791）的 /paper/account、/market/ticker，
//    再通过 SSE 推送给前端。
//  - 诚实标注：这是「由 REST 轮询生成的事件流」，非「原生事件推送」。
//    事件延迟 = 本桥轮询周期（默认 1s），不会比直接 REST 轮询更快。
//  - 提供：SSE、心跳、事件序号、快照重同步、数据过期标记、断线重连。
//
// 端口：4792（独立于 JEV 后端 4791 与前端 4781）。

import http from "node:http";

const UPSTREAM = process.env.JEV_EVENT_BRIDGE_UPSTREAM || "http://127.0.0.1:4791";
const PORT = Number(process.env.JEV_EVENT_BRIDGE_PORT || 4792);
const POLL_MS = Number(process.env.JEV_EVENT_BRIDGE_POLL_MS || 1000);
const HEARTBEAT_MS = Number(process.env.JEV_EVENT_BRIDGE_HEARTBEAT_MS || 15000);

// G21-P5：CORS 从 * 收紧为明确允许的本地前端来源（不开放任意 origin）
const ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:4781",   // JEV 前端（唯一产品入口）
  "http://localhost:4781",
  "http://127.0.0.1:4781/",  // 尾斜杠变体
  "http://localhost:4781/",
]);

/* —— 校验请求来源：无 Origin（同源/非浏览器）放行；有 Origin 必须在白名单内 —— */
function isOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // 非浏览器请求（curl 等）无 Origin，放行（只读无副作用）
  // 规范化：去掉尾斜杠后匹配
  const normalized = origin.replace(/\/$/, "");
  return ALLOWED_ORIGINS.has(origin) || ALLOWED_ORIGINS.has(normalized);
}

let seq = 0;
const clients = new Set(); // { res, lastEventId }
let sessionCookie = "";

/* —— 上游只读拉取（复用 JEV 权威端点，不建立第二账本） —— */
async function fetchUpstream(rel, opts = {}) {
  try {
    const res = await fetch(UPSTREAM + rel, {
      headers: {
        accept: "application/json",
        ...(sessionCookie ? { cookie: sessionCookie } : {}),
        ...(opts.headers || {}),
      },
      ...opts,
    });
    // 捕获 session cookie（set-cookie），供后续 account 请求携带
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) sessionCookie = setCookie.split(";")[0];
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/* —— session 引导（account 端点需要 session，幂等） —— */
async function ensureSession() {
  if (sessionCookie) return;
  try {
    await fetchUpstream("/api/jev/paper/session", { method: "POST", body: "{}" });
  } catch {
    /* 保持未引导，account 会返回 null，前端降级处理 */
  }
}

/* —— SSE 推送工具 —— */
function sseSend(res, event, data) {
  seq += 1;
  const id = String(seq);
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  res.write(`id: ${id}\n`);
  res.write(`event: ${event}\n`);
  res.write(`data: ${payload}\n\n`);
  return id;
}

function broadcast(event, data) {
  const id = sseSend.__proto__ ? String(seq) : null; // 占位，避免未定义
  for (const c of clients) {
    try {
      sseSend(c.res, event, data);
    } catch {
      /* 客户端已断开，清理在 close 时处理 */
    }
  }
  void id;
}

/* —— 快照聚合（account + ticker，只读，不写账本） —— */
async function buildSnapshot() {
  await ensureSession();
  const account = await fetchUpstream("/api/jev/paper/account");
  const ticker = await fetchUpstream(
    "/api/jev/market/ticker?symbols=" + encodeURIComponent(JSON.stringify(["BTCUSDT", "ETHUSDT"]))
  );
  return {
    schema: "jev.event-bridge.snapshot/v1",
    ts: new Date().toISOString(),
    account: account?.data ?? null,
    ticker: (ticker?.data ?? null),
    source: "REST_POLLING (event bridge, read-only)",
    channel: "SSE",
    websocket: "BLOCKED",
  };
}

/* —— 主循环：轮询上游 → 检测变化 → SSE 推送 —— */
let lastAccountHash = "";
let lastTickerHash = "";

async function poll() {
  const snap = await buildSnapshot();
  const accountHash = JSON.stringify(snap.account ?? null);
  const tickerHash = JSON.stringify(snap.ticker ?? null);

  if (accountHash !== lastAccountHash) {
    lastAccountHash = accountHash;
    broadcast("account", { type: "account", ...snap, seq_hint: seq });
  }
  if (tickerHash !== lastTickerHash) {
    lastTickerHash = tickerHash;
    broadcast("ticker", { type: "ticker", ...snap, seq_hint: seq });
  }
}

/* —— 心跳 —— */
function heartbeat() {
  broadcast("heartbeat", { type: "heartbeat", ts: new Date().toISOString(), upstream: UPSTREAM });
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname === "/health") {
    // G21-P5：与 /events 同等的来源校验——不开放任意 Origin
    if (!isOriginAllowed(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "ORIGIN_NOT_ALLOWED" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      schema: "jev.event-bridge/v1", ok: true, upstream: UPSTREAM,
      channel: "SSE", websocket: "BLOCKED", clients: clients.size,
      event_latency_note: "REST polling-generated events; latency = poll interval",
    }));
    return;
  }
  if (u.pathname === "/events") {
    // G21-P5：来源校验——不在白名单的浏览器 Origin 拒绝（403），不开放任意来源
    if (!isOriginAllowed(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "ORIGIN_NOT_ALLOWED" }));
      return;
    }
    const origin = req.headers.origin || "http://127.0.0.1:4781";
    // SSE 订阅
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "connection": "keep-alive",
      "access-control-allow-origin": origin, // 明确回显允许的来源（非 *）
      "vary": "origin",
    });
    res.write(`retry: ${POLL_MS}\n\n`);
    const client = { res, lastEventId: 0 };
    clients.add(client);
    // 首条 hello + 立即快照重同步
    sseSend(res, "hello", { type: "hello", channel: "SSE", websocket: "BLOCKED", poll_ms: POLL_MS });
    buildSnapshot().then((snap) => sseSend(res, "snapshot", { type: "snapshot", ...snap })).catch(() => {});
    req.on("close", () => { clients.delete(client); });
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: false, error: "NOT_FOUND" }));
});

setInterval(poll, POLL_MS);
setInterval(heartbeat, HEARTBEAT_MS);

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[jev-event-bridge] listening http://127.0.0.1:${PORT}`);
  console.log(`[jev-event-bridge] upstream=${UPSTREAM} channel=SSE websocket=BLOCKED`);
  console.log(`[jev-event-bridge] poll_ms=${POLL_MS} heartbeat_ms=${HEARTBEAT_MS}`);
  console.log(`[jev-event-bridge] NOTE: events are REST-polling-generated, not native push`);
});
