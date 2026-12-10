/* 终端 20s 录屏脚本 — 用系统 Chrome 录制，输出 webm */
import { chromium } from "playwright";

const URL = process.env.TERMINAL_URL || "http://127.0.0.1:4781/terminal.html";
const OUT = process.env.OUT || "docs/terminal-replica/screenshots/terminal_20s.webm";
const SECONDS = Number(process.env.SECONDS || 20);

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});

const context = await browser.newContext({
  viewport: { width: 512, height: 632 },
  deviceScaleFactor: 1,
  recordVideo: { dir: "docs/terminal-replica/screenshots", size: { width: 512, height: 632 } },
});

const page = await context.newPage();
await page.goto(URL, { waitUntil: "networkidle", timeout: 30000 });
// 等待环面与面板渲染
await page.waitForTimeout(2000);

// 录制 SECONDS 秒
await page.waitForTimeout(SECONDS * 1000);

await context.close();
await browser.close();
console.log(`录制完成 ${SECONDS}s → ${OUT}`);
