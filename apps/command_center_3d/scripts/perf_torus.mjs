/* 3D 环面性能测量 — 测量 FPS/帧时间，输出 JSON */
import { chromium } from "playwright";

const URL = process.env.TERMINAL_URL || "http://127.0.0.1:4781/terminal.html";

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});

const page = await browser.newPage({ viewport: { width: 512, height: 632 } });
await page.goto(URL, { waitUntil: "networkidle", timeout: 30000 });
await page.waitForTimeout(3000);

const result = await page.evaluate(() => {
  return new Promise((resolve) => {
    let frames = 0;
    const t0 = performance.now();
    let last = t0;
    const durations = [];
    function loop(now) {
      durations.push(now - last);
      last = now;
      frames++;
      if (now - t0 >= 3000) {
        const elapsed = (now - t0) / 1000;
        const fps = frames / elapsed;
        const sorted = durations.slice().sort((a, b) => a - b);
        resolve({
          fps: Number(fps.toFixed(1)),
          avgFrameMs: Number((durations.reduce((s, v) => s + v, 0) / durations.length).toFixed(2)),
          p95FrameMs: Number(sorted[Math.floor(sorted.length * 0.95)].toFixed(2)),
          frames,
          elapsedSec: Number(elapsed.toFixed(2)),
        });
        return;
      }
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  });
});

const mem = await page.evaluate(() => {
  return performance.memory
    ? { usedJSHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize }
    : null;
});

console.log(JSON.stringify({ ...result, memory: mem }, null, 2));
await browser.close();
