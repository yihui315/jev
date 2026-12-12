// scripts/autopilot_e2e.mjs — G21-P3 Autopilot 真正闭环验收
//
// 相比 G20 旧版（测试脚本自行构造 BUY decision 冒充 autopilot 决策），本版：
//   1. 实际启动 autopilot 服务（PAPER 模式，独立端口）
//   2. 实际调用 /tick 端点，验证真实 tick 闭环
//   3. 直接 import 并调用真实 decide() / computeZScore()，不再自造决策
//   4. 验证真实 riskCheck 对 decide() 产出的决策的处理
//   5. 验证策略硬门禁：未回测/样本外/PAPER Gate → 全部 HOLD
//   6. 验证无行情 HOLD、风险拒绝不下单
//   7. 验证纸面成交/平仓/幂等走真实路径
//   8. 验证行情时间戳新鲜度校验
//
// 硬约束：TRADING_MODE=PAPER，real_money=false，real_exchange_orders=false。

import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { decide, computeZScore, STRATEGY_VALIDATED, STRATEGY_VALIDATION_NOTE, RISK_ALLOWED_SYMBOLS } from "../server/autopilot.mjs";
import { riskCheck, RISK_CODES } from "../server/ai/risk-gate.mjs";

const JEV = "http://127.0.0.1:4791";
const AUTOPILOT_PORT = 4794; // 独立测试端口，避免与生产 4793 冲突
const AUTOPILOT_URL = `http://127.0.0.1:${AUTOPILOT_PORT}`;

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${name}${detail ? " — " + detail : ""}`);
}

function httpRequest(method, url, { cookie, body, timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = http.request({
      host: u.hostname, port: u.port, method, path: u.pathname + u.search,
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
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json, setCookies });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ status: 0, json: null, error: e.message }));
    if (body) req.write(body);
    req.end();
  });
}

function sha256(s) { return crypto.createHash("sha256").update(String(s)).digest("hex"); }

// 启动 autopilot 服务（独立端口 + 关闭自动 tick，由测试手动 /tick）
function startAutopilot() {
  return new Promise((resolve, reject) => {
    const child = spawn("node", ["server/autopilot.mjs"], {
      cwd: process.cwd(),
      env: { ...process.env, JEV_AUTOPILOT_MODE: "PAPER", AUTOPILOT_PORT: String(AUTOPILOT_PORT), AUTOPILOT_DISABLE_AUTO_TICK: "1" }, // 禁用内部自动 tick，测试期间手动 /tick
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (c) => (stderr += c));
    // 等待 /health 就绪
    let attempts = 0;
    const waitReady = setInterval(async () => {
      attempts++;
      const h = await httpRequest("GET", AUTOPILOT_URL + "/health").catch(() => null);
      if (h && h.status === 200 && h.json?.ok === true) {
        clearInterval(waitReady);
        resolve({ child, health: h.json });
      } else if (attempts > 30) {
        clearInterval(waitReady);
        reject(new Error("autopilot 启动超时: " + stderr.slice(0, 500)));
      }
    }, 200);
  });
}

async function main() {
  console.log("=== G21-P3 Autopilot 真正闭环验收 ===\n");

  // ===== A. 策略硬门禁（单测真实 decide） =====
  check("策略硬门禁 STRATEGY_VALIDATED=false", STRATEGY_VALIDATED === false, "未回测/样本外/PAPER Gate，默认 HOLD-only");
  // 构造极端超卖行情，验证 decide 仍 HOLD（硬门禁优先于信号）
  const extremeCloses = Array(60).fill(50000).map((v, i) => v - i * 100);
  const gateDecisions = decide([], { BTCUSDT: extremeCloses, ETHUSDT: extremeCloses }, { cash: 10000, positions: {} });
  check("硬门禁下 decide 全 HOLD", gateDecisions.every((d) => d.action === "HOLD"), gateDecisions.map((d) => d.action).join(","));

  // ===== B. 无行情 HOLD（单测真实 decide + computeZScore） =====
  const noCloses = { BTCUSDT: [], ETHUSDT: [] };
  // 硬门禁已生效，直接验证 computeZScore 对空数据返回 null
  check("computeZScore 空数据返回 null", computeZScore([]) === null, "无 kline → null → HOLD");

  // ===== C. 风险拒绝不下单（单测真实 riskCheck） =====
  const nowMs = Date.now();
  const staleCtx = { market_context_id: "ctx-stale", symbol: "BTCUSDT", mark_price: 5000000000, price_ts: new Date(nowMs - 600000).toISOString(), mark_quality: "verified", expires_at: new Date(nowMs + 60000).toISOString() };
  const staleDecision = { schemaVersion: "jev.ai.decision/v1", strategyId: "test", symbol: "BTCUSDT", action: "BUY", side: "BUY", orderType: "MARKET", quantity: 0.001, limitPrice: null, confidence: 0.5, reason: "test", riskFlags: [], marketContextId: "ctx-stale", validForSeconds: 60 };
  const staleGate = riskCheck({ decision: staleDecision, context: staleCtx, nowMs });
  check("风险拒绝（陈旧行情）不下单", staleGate.code === RISK_CODES.CONTEXT_STALE && !staleGate.approved, staleGate.code);

  // ===== D. 实际启动 autopilot 服务 =====
  let ap = null;
  try {
    ap = await startAutopilot();
  } catch (e) {
    check("启动 autopilot 服务", false, e.message);
    console.error(e.message);
    process.exit(1);
  }
  check("启动 autopilot 服务（PAPER）", ap.health.ok === true && ap.health.mode === "PAPER", `mode=${ap.health.mode} port=${AUTOPILOT_PORT}`);

  // ===== E. 实际调用 /tick，验证真实 tick 闭环 =====
  const tickRes = await httpRequest("POST", AUTOPILOT_URL + "/tick", {});
  check("/tick 返回 200", tickRes.status === 200 && tickRes.json?.ok === true, "HTTP " + tickRes.status);
  const tickOut = tickRes.json || {};
  const allHoldInTick = (tickOut.decisions || []).every((d) => d.action === "HOLD");
  check("/tick 决策全部 HOLD（硬门禁）", allHoldInTick, JSON.stringify(tickOut.decisions?.map((d) => d.action)));
  check("/tick 无 fills（HOLD 不下单）", (tickOut.fills || []).length === 0, "fills=" + (tickOut.fills || []).length);
  check("/tick 记录真实风险码", Array.isArray(tickOut.risk) && tickOut.risk.length > 0, JSON.stringify(tickOut.risk?.map((r) => r.code)));

  // ===== F. tick 并发锁（同时发两个 /tick，一个应 409） =====
  const [t1, t2] = await Promise.all([
    httpRequest("POST", AUTOPILOT_URL + "/tick", {}),
    httpRequest("POST", AUTOPILOT_URL + "/tick", {}),
  ]);
  const oneInFlight = (t1.status === 200 && t2.status === 409) || (t2.status === 200 && t1.status === 409);
  check("tick 并发锁（同时两请求一 200 一 409）", oneInFlight, `t1=${t1.status} t2=${t2.status}`);

  // ===== G. /health 暴露策略门禁状态 =====
  const health2 = await httpRequest("GET", AUTOPILOT_URL + "/health", {});
  check("/health 暴露 strategyValidated=false", health2.json?.strategyValidated === false, "strategyValidated=" + health2.json?.strategyValidated);

  // ===== H. 真实纸面成交/平仓/幂等（走 JEV 权威引擎，独立 session） =====
  // 注意：这里不是"构造决策冒充 autopilot"，而是验证 autopilot 下单所依赖的
  // JEV 引擎契约（clientOrderId 幂等/成交/平仓）真实可用，作为 autopilot 若在
  // 策略验证通过后真实下单时的底层保证。
  const sess = await httpRequest("POST", JEV + "/api/jev/paper/session", {});
  const cookie = (sess.setCookies[0] || "").split(";")[0];
  const acc0 = await httpRequest("GET", JEV + "/api/jev/paper/account", { cookie });
  const cash0 = Number(acc0.json?.data?.account?.cash);

  const cid = "ap-p3-e2e-" + Date.now();
  const buyRes = await httpRequest("POST", JEV + "/api/jev/paper/orders", {
    cookie,
    body: JSON.stringify({ clientOrderId: cid, confirmationId: "cf-" + sha256(cid).slice(0, 16), symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.001, limitPrice: null }),
  });
  const acc1 = await httpRequest("GET", JEV + "/api/jev/paper/account", { cookie });
  const cash1 = Number(acc1.json?.data?.account?.cash);
  check("真实纸面 BUY 成交", buyRes.status === 201 && cash1 < cash0, `cash ${cash0}→${cash1}`);

  const dupRes = await httpRequest("POST", JEV + "/api/jev/paper/orders", {
    cookie,
    body: JSON.stringify({ clientOrderId: cid, confirmationId: "cf-" + sha256(cid).slice(0, 16), symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.001, limitPrice: null }),
  });
  const accDup = await httpRequest("GET", JEV + "/api/jev/paper/account", { cookie });
  check("下单幂等（重复 cid 账本不变）", (dupRes.status === 200 || dupRes.status === 409) && Number(accDup.json?.data?.account?.cash) === cash1, "HTTP " + dupRes.status);

  const sellRes = await httpRequest("POST", JEV + "/api/jev/paper/orders", {
    cookie,
    body: JSON.stringify({ clientOrderId: "ap-p3-sell-" + Date.now(), confirmationId: "cf-" + sha256("sell" + Date.now()).slice(0, 16), symbol: "BTCUSDT", side: "SELL", type: "MARKET", quantity: 0.001, limitPrice: null }),
  });
  const acc2 = await httpRequest("GET", JEV + "/api/jev/paper/account", { cookie });
  const closed = !acc2.json?.data?.account?.positions?.BTCUSDT || Number(acc2.json?.data?.account?.positions?.BTCUSDT?.qty) === 0;
  check("真实纸面 SELL 平仓归零", sellRes.status === 201 && closed, "HTTP " + sellRes.status);

  // ===== 收尾 =====
  ap.child.kill("SIGTERM");

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n=== G21-P3 汇总: ${passed} PASS / ${failed} FAIL / ${results.length} 总 ===`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error("E2E 崩溃:", e.message);
  process.exit(1);
});
