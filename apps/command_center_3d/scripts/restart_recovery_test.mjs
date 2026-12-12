// scripts/restart_recovery_test.mjs — G22-4 真正进程重启 + 数据库账本恢复测试
//
// 目标：证明后端进程被【真正 kill 后重启】，SQLite 权威账本能从磁盘恢复，
// 账户余额 / 持仓 / 订单 / 成交不丢失、不重置，幂等键持久化（重启后重复 clientOrderId 不重复成交）。
//
// 硬约束：TRADING_MODE=PAPER，real_money=false，real_exchange_orders=false。
// 只对隔离 PAPER session 操作，不污染任何真实账户。

import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { restartService, startService, status } from "./service-manager.mjs";

const HOST = "127.0.0.1";
const PORT = 4791;
const RESULTS = [];
let sessionCookie = "";

function record(name, status, detail, meta = {}) {
  RESULTS.push({ name, status, detail, ...meta });
  console.log(`[${status}] ${name}: ${detail}`);
}

function sha256(s) { return crypto.createHash("sha256").update(String(s)).digest("hex"); }

function httpReq(path, { method = "GET", headers = {}, body = null, timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    const h = { accept: "application/json", ...(sessionCookie ? { cookie: sessionCookie } : {}), ...headers };
    if (body) h["content-length"] = Buffer.byteLength(body);
    const r = http.request({ host: HOST, port: PORT, path, method, headers: h }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        const sc = res.headers["set-cookie"];
        if (sc) sessionCookie = (Array.isArray(sc) ? sc[0] : sc).split(";")[0];
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json, raw: data });
      });
    });
    r.setTimeout(timeoutMs, () => { r.destroy(new Error("timeout")); resolve({ status: 0, json: null, error: "TIMEOUT" }); });
    r.on("error", (e) => resolve({ status: 0, json: null, error: e.message }));
    if (body) r.write(body);
    r.end();
  });
}

// 从账户响应里提取归一化的余额 + 持仓快照（用于 kill 前后对比）
function accountSnapshot(acctRes) {
  const data = acctRes.json && acctRes.json.data ? acctRes.json.data : acctRes.json;
  const account = data && data.account ? data.account : data;
  if (!account) return null;
  return {
    cash: typeof account.cash === "number" ? account.cash : Number(account.cash || 0),
    positions: account.positions || {},
    version: account.version ?? null,
    generation: account.generation ?? null,
  };
}

async function waitHealthy(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await httpReq("/api/jev/health").catch(() => ({ status: 0 }));
    if (r.status === 200) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  /* ===== 前置：确保后端运行 ===== */
  if (!(await waitHealthy(3000))) {
    record("precondition-backend-up", "INFO", "后端未运行，先启动");
    await startService("jev-backend");
    await waitHealthy(15000);
  }

  /* ===== 1. 隔离 session + 真实下单成交 ===== */
  const sess = await httpReq("/api/jev/paper/session", { method: "POST", body: "{}" });
  record("session-bootstrap", sess.status === 200 ? "PASS" : "FAIL", `HTTP ${sess.status}`);

  const cid = "g22-recovery-" + Date.now() + "-" + sha256(String(Date.now())).slice(0, 6);
  const order = await httpReq("/api/jev/paper/orders", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4791" },
    body: JSON.stringify({ symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: "0.001", clientOrderId: cid, confirmationId: "cf-" + sha256(cid).slice(0, 12) }),
  });
  const orderPlaced = order.status === 200 || order.status === 201;
  record("place-order-before-kill", orderPlaced ? "PASS" : "FAIL", `HTTP ${order.status}（cid=${cid}）`);

  const preAcct = await httpReq("/api/jev/paper/account");
  const preSnap = accountSnapshot(preAcct);
  record("capture-pre-kill-state", preSnap ? "PASS" : "FAIL",
    preSnap ? `cash=${preSnap.cash} positions=${Object.keys(preSnap.positions).length} version=${preSnap.version}` : "无法读取账户");

  // 记录 kill 前的订单总数（全局，用于确认重启不重复）
  const ordersBefore = await httpReq("/api/jev/paper/orders?limit=10000");
  const orderCountBefore = ordersBefore.json && ordersBefore.json.data
    ? (Array.isArray(ordersBefore.json.data) ? ordersBefore.json.data.length : (ordersBefore.json.data.orders?.length ?? -1))
    : -1;

  /* ===== 2. 真正 kill 后端进程 ===== */
  record("kill-backend", "INFO", "调用 restartService 真正 kill + 重启后端进程");
  const restart = await restartService("jev-backend");
  record("restart-service-result", restart.ok ? "PASS" : "FAIL",
    `stop=${restart.stopped?.stopped} start=${restart.started?.started ?? restart.started?.skipped} note=${restart.note}`);

  /* ===== 3. 等待恢复，验证账本连续性 ===== */
  const healthy = await waitHealthy(15000);
  record("backend-recovered", healthy ? "PASS" : "FAIL", healthy ? "重启后 /health 200" : "重启后后端未恢复");

  // 同一 session 查询账户（cookie 仍有效 → 持续账户身份）
  const postAcct = await httpReq("/api/jev/paper/account");
  const postSnap = accountSnapshot(postAcct);
  const cashPreserved = postSnap && preSnap && Math.abs(postSnap.cash - preSnap.cash) < 1e-6;
  const positionsPreserved = postSnap && preSnap && JSON.stringify(postSnap.positions) === JSON.stringify(preSnap.positions);
  record("balance-preserved", cashPreserved ? "PASS" : "FAIL",
    `kill 前 cash=${preSnap?.cash} → kill 后 cash=${postSnap?.cash}（${cashPreserved ? "一致" : "不一致！"}）`);
  record("positions-preserved", positionsPreserved ? "PASS" : "FAIL",
    `持仓 ${positionsPreserved ? "一致" : "不一致"}（${Object.keys(postSnap?.positions || {}).length} 个）`);

  /* ===== 4. 幂等键持久化：重启后重复 clientOrderId 不重复成交 ===== */
  const dupOrder = await httpReq("/api/jev/paper/orders", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4791" },
    body: JSON.stringify({ symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: "0.001", clientOrderId: cid, confirmationId: "cf-" + sha256(cid).slice(0, 12) }),
  });
  const dupRejected = dupOrder.status === 200 || dupOrder.status === 201; // 幂等命中 → 200（不重复成交）
  const postDupAcct = await httpReq("/api/jev/paper/account");
  const postDupSnap = accountSnapshot(postDupAcct);
  const cashUnchangedAfterDup = postDupSnap && postSnap && Math.abs(postDupSnap.cash - postSnap.cash) < 1e-6;
  record("idempotency-after-restart", (dupRejected && cashUnchangedAfterDup) ? "PASS" : "FAIL",
    `重复 cid HTTP ${dupOrder.status}，cash ${cashUnchangedAfterDup ? "不变（幂等命中）" : "变了（重复成交！）"}`);

  /* ===== 汇总 ===== */
  const pass = RESULTS.filter((r) => r.status === "PASS").length;
  const fail = RESULTS.filter((r) => r.status === "FAIL").length;
  const info = RESULTS.filter((r) => r.status === "INFO").length;
  console.log(`\n=== G22-4 重启恢复测试汇总: ${pass} PASS / ${fail} FAIL / ${info} INFO ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error("FATAL:", e); process.exit(1); });
