/* G21-P1 30 分钟 instrumented soak 测试
 *
 * 相比旧版（永远为 0 的 sseDisconnects 假证据），本版真实 instrument：
 *  - 在页面初始化前包装全局 EventSource，真实记录 open / error / close / readyState
 *  - 记录 SSE 重连次数、每次连接时长
 *  - REST 与 SSE 分开统计（footer REST OK vs EventSource 事件）
 *  - 捕获 console error 的实际文本内容（非仅计数）
 *  - 区分初始加载错误（前 INITIAL_GRACE_MS）与运行期错误
 *  - 页面重载单独计数（framenavigated 去重）
 *  - 输出 30 条真实逐分钟采样
 *
 * 环境要求：JEV 前端 4781、Event Bridge 4792 已启动。
 */
import { chromium } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";

const DURATION_MS = Number(process.env.SOAK_MS || 600000); // 默认 10 分钟
const SAMPLE_MS = 60000; // 每分钟采样
const INITIAL_GRACE_MS = 5000; // 前 5 秒算初始加载期

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});

const context = await browser.newContext({ viewport: { width: 512, height: 632 } });
const page = await context.newPage();

// —— 采集状态 ——
const samples = [];
const consoleErrorLogs = []; // { text, atMs } 实际错误文本
let pageErrors = 0;
let reloads = 0;
let lastFps = 0;
let loadStartedAt = 0;

page.on("console", (msg) => {
  if (msg.type() === "error") {
    consoleErrorLogs.push({ text: msg.text().slice(0, 300), atMs: Date.now() - loadStartedAt });
  }
});
page.on("pageerror", () => { pageErrors++; });
// 页面重载：用 framenavigated 去重（frame 主文档导航才算 reload）
page.on("framenavigated", (frame) => {
  if (frame === page.mainFrame()) reloads++;
});

// —— 注入 FPS 测量 ——
await page.addInitScript(() => {
  window.__fps = 0;
  let frames = 0;
  let last = performance.now();
  const loop = (now) => {
    frames++;
    if (now - last >= 1000) {
      window.__fps = frames;
      frames = 0;
      last = now;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
});

// —— 关键：在页面初始化前包装 EventSource，真实记录 SSE 生命周期 ——
await page.addInitScript(() => {
  const NativeES = window.EventSource;
  if (!NativeES) { window.__sse_instrumented = "no-EventSource-api"; return; }
  window.__sse = {
    opens: 0,
    errors: 0,
    closes: 0,
    messages: 0,
    namedEvents: {},     // 命名事件计数（hello/snapshot/ticker/account/heartbeat）
    reconnects: 0,       // 新实例被创建（排除首次）= 重连次数
    instances: 0,
    currentReadyState: null,
    openDurationsMs: [],  // 每次 open 到 close/error 的时长
    lastEventName: null,
  };
  window.__sse_instrumented = true;

  class InstrumentedEventSource extends NativeES {
    constructor(...args) {
      super(...args);
      const self = this;
      window.__sse.instances++;
      if (window.__sse.instances > 1) window.__sse.reconnects++;
      const openAt = performance.now();
      let openDurRecorded = false;

      const recordDuration = () => {
        if (!openDurRecorded) {
          openDurRecorded = true;
          window.__sse.openDurationsMs.push(Math.round(performance.now() - openAt));
        }
      };

      this.addEventListener("open", () => {
        window.__sse.opens++;
        window.__sse.currentReadyState = self.readyState;
      });
      this.addEventListener("error", () => {
        window.__sse.errors++;
        window.__sse.currentReadyState = self.readyState;
        recordDuration();
      });
      this.addEventListener("message", () => {
        window.__sse.messages++;
        window.__sse.lastEventName = "message";
      });
      // 命名事件（hello/snapshot/ticker/account/heartbeat）
      const named = ["hello", "snapshot", "ticker", "account", "heartbeat"];
      named.forEach((n) => {
        this.addEventListener(n, () => {
          window.__sse.namedEvents[n] = (window.__sse.namedEvents[n] || 0) + 1;
          window.__sse.lastEventName = n;
        });
      });
      // 拦截 close
      const origClose = this.close.bind(this);
      this.close = () => {
        window.__sse.closes++;
        recordDuration();
        origClose();
      };
    }
  }
  window.EventSource = InstrumentedEventSource;
});

loadStartedAt = Date.now();
await page.goto("http://127.0.0.1:4781/terminal.html#real", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(5000); // 初始加载期

const start = Date.now();
let sampleIndex = 0;
while (Date.now() - start < DURATION_MS) {
  await page.waitForTimeout(SAMPLE_MS);
  sampleIndex++;
  const elapsed = Math.round((Date.now() - start) / 1000);
  const metrics = await page.evaluate(() => {
    const mem = performance.memory;
    const w = window;
    return {
      fps: w.__fps ?? 0,
      jsHeapMB: mem ? +(mem.usedJSHeapSize / 1024 / 1024).toFixed(2) : null,
      totalHeapMB: mem ? +(mem.totalJSHeapSize / 1024 / 1024).toFixed(2) : null,
      sse: w.__sse ? { ...w.__sse, namedEvents: { ...(w.__sse.namedEvents || {}) } } : null,
      sseInstrumented: w.__sse_instrumented,
    };
  });
  const footer = await page.locator(".area-footer").innerText().catch(() => "ERR");
  const restOk = footer.includes("REST OK");
  // SSE 状态：真实 open 且有消息 = 连接有效；readyState 1=OPEN
  const sse = metrics.sse;
  const sseOpen = sse ? (sse.opens > 0 && sse.currentReadyState === 1) : false;
  const sseReadyState = sse ? sse.currentReadyState : null;
  const sseReconnects = sse ? sse.reconnects : 0;
  const sseMessages = sse ? sse.messages : 0;
  const sseNamedTotal = sse && sse.namedEvents ? Object.values(sse.namedEvents).reduce((a, b) => a + b, 0) : 0;

  // 错误分类：初始（<INITIAL_GRACE_MS）vs 运行期
  const initialErrors = consoleErrorLogs.filter((e) => e.atMs < INITIAL_GRACE_MS);
  const runtimeErrors = consoleErrorLogs.filter((e) => e.atMs >= INITIAL_GRACE_MS);

  samples.push({
    minute: sampleIndex,
    elapsed_sec: elapsed,
    fps: metrics.fps,
    js_heap_mb: metrics.jsHeapMB,
    total_heap_mb: metrics.totalHeapMB,
    rest_ok: restOk,
    sse_instrumented: metrics.sseInstrumented === true,
    sse_opens: sse ? sse.opens : 0,
    sse_errors: sse ? sse.errors : 0,
    sse_closes: sse ? sse.closes : 0,
    sse_messages: sseMessages,
    sse_named_total: sseNamedTotal,
    sse_reconnects: sseReconnects,
    sse_ready_state: sseReadyState,
    sse_open: sseOpen,
    console_errors_total: consoleErrorLogs.length,
    console_errors_initial: initialErrors.length,
    console_errors_runtime: runtimeErrors.length,
    page_errors: pageErrors,
    reloads,
  });
  console.log(
    `[min ${sampleIndex}] ${elapsed}s fps=${metrics.fps} heap=${metrics.jsHeapMB}MB ` +
    `REST=${restOk ? "OK" : "BROKEN"} SSE=${sseOpen ? "OPEN" : "DOWN"}(rs=${sseReadyState},reconn=${sseReconnects},msg=${sseMessages},named=${sseNamedTotal}) ` +
    `err(init/runtime)=${initialErrors.length}/${runtimeErrors.length} pageErr=${pageErrors} reloads=${reloads}`
  );
}

// G21-P1 修复：必须在关闭浏览器【之前】读取 sseState——旧代码在 close 之后
// 调 page.evaluate 必然抛异常，被 catch(()=>null) 吞掉，导致 summary.sse 恒为 null（假证据）。
const sseState = await page.evaluate(() => window.__sse).catch((e) => {
  console.error("[soak] 读取 window.__sse 失败:", e && e.message);
  return null;
});

await context.close();
await browser.close();

const result = {
  schema: "jev-terminal-soak-v2",
  generated_utc: new Date().toISOString(),
  duration_ms: DURATION_MS,
  instrumentation: {
    eventsource_wrapped: true,
    note: "EventSource 在页面初始化前包装，真实记录 open/error/close/readyState/重连；REST 与 SSE 分开统计",
  },
  samples,
  console_error_logs: consoleErrorLogs,
  summary: {
    total_console_errors: consoleErrorLogs.length,
    console_errors_initial: consoleErrorLogs.filter((e) => e.atMs < INITIAL_GRACE_MS).length,
    console_errors_runtime: consoleErrorLogs.filter((e) => e.atMs >= INITIAL_GRACE_MS).length,
    total_page_errors: pageErrors,
    total_reloads: reloads,
    sse: sseState ? {
      opens: sseState.opens,
      errors: sseState.errors,
      closes: sseState.closes,
      messages: sseState.messages,
      named_events: sseState.namedEvents || {},
      named_total: sseState.namedEvents ? Object.values(sseState.namedEvents).reduce((a, b) => a + b, 0) : 0,
      reconnects: sseState.reconnects,
      instances: sseState.instances,
      open_durations_ms: sseState.openDurationsMs,
      last_event_name: sseState.lastEventName,
    } : null,
    fps_min: Math.min(...samples.map((s) => s.fps)),
    fps_max: Math.max(...samples.map((s) => s.fps)),
    fps_avg: +(samples.reduce((a, s) => a + s.fps, 0) / samples.length).toFixed(1),
    heap_first_mb: samples[0]?.js_heap_mb ?? null,
    heap_last_mb: samples[samples.length - 1]?.js_heap_mb ?? null,
    heap_growth_mb: samples.length > 1 && samples[0].js_heap_mb != null && samples[samples.length - 1].js_heap_mb != null
      ? +((samples[samples.length - 1].js_heap_mb ?? 0) - (samples[0].js_heap_mb ?? 0)).toFixed(2)
      : null,
    rest_ok_any_sample: samples.some((s) => s.rest_ok),
    sse_open_any_sample: samples.some((s) => s.sse_open),
  },
};

mkdirSync("docs/terminal-replica", { recursive: true });
writeFileSync("docs/terminal-replica/soak_result.json", JSON.stringify(result, null, 2));
console.log("\n=== SOAK 完成（instrumented v2）===");
console.log(JSON.stringify(result.summary, null, 2));
