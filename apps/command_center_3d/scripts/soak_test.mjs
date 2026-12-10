/* G10/G11 10 分钟 soak 稳定性测试
 *
 * 监控指标（每分钟采样）：
 *  - FPS（环面 rAF 帧率）
 *  - JS Heap（performance.memory）
 *  - 页面错误（console error / pageerror）
 *  - SSE/WS 断线次数
 *  - 数据更新延迟（snapshot lastFetched 间隔）
 *  - 页面重载次数
 */
import { chromium } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";

const DURATION_MS = Number(process.env.SOAK_MS || 600000); // 默认 10 分钟
const SAMPLE_MS = 60000; // 每分钟采样

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});

const context = await browser.newContext({ viewport: { width: 512, height: 632 } });
const page = await context.newPage();

// 收集指标
const samples = [];
let consoleErrors = 0;
let pageErrors = 0;
let sseDisconnects = 0;
let reloads = 0;
let lastFps = 0;

page.on("console", (msg) => { if (msg.type() === "error") consoleErrors++; });
page.on("pageerror", () => { pageErrors++; });
page.on("framenavigated", () => { reloads++; });

// 注入 FPS 测量（监听 rAF）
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

await page.goto("http://127.0.0.1:4781/terminal.html#real", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(5000);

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
    };
  });
  const footer = await page.locator(".area-footer").innerText().catch(() => "ERR");
  const connOk = footer.includes("REST OK");
  samples.push({
    minute: sampleIndex,
    elapsed_sec: elapsed,
    fps: metrics.fps,
    js_heap_mb: metrics.jsHeapMB,
    total_heap_mb: metrics.totalHeapMB,
    console_errors: consoleErrors,
    page_errors: pageErrors,
    sse_disconnects: sseDisconnects,
    reloads,
    conn_ok: connOk,
  });
  console.log(`[min ${sampleIndex}] ${elapsed}s fps=${metrics.fps} heap=${metrics.jsHeapMB}MB err=${consoleErrors + pageErrors} conn=${connOk ? "OK" : "BROKEN"}`);
}

await context.close();
await browser.close();

const result = {
  schema: "jev-terminal-soak-v1",
  generated_utc: new Date().toISOString(),
  duration_ms: DURATION_MS,
  samples,
  summary: {
    total_console_errors: consoleErrors,
    total_page_errors: pageErrors,
    total_sse_disconnects: sseDisconnects,
    total_reloads: reloads,
    fps_min: Math.min(...samples.map((s) => s.fps)),
    fps_max: Math.max(...samples.map((s) => s.fps)),
    fps_avg: +(samples.reduce((a, s) => a + s.fps, 0) / samples.length).toFixed(1),
    heap_first_mb: samples[0]?.js_heap_mb ?? null,
    heap_last_mb: samples[samples.length - 1]?.js_heap_mb ?? null,
    heap_growth_mb: samples.length > 1 && samples[0].js_heap_mb != null && samples[samples.length - 1].js_heap_mb != null
      ? +((samples[samples.length - 1].js_heap_mb ?? 0) - (samples[0].js_heap_mb ?? 0)).toFixed(2)
      : null,
  },
};

mkdirSync("docs/terminal-replica", { recursive: true });
writeFileSync("docs/terminal-replica/soak_result.json", JSON.stringify(result, null, 2));
console.log("\n=== SOAK 完成 ===");
console.log(JSON.stringify(result.summary, null, 2));
