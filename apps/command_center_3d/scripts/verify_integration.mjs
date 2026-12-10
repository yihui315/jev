/* 前后端联调验证 — #real 模式下验证前端拿到真实 JEV paper 账本 */
import { chromium } from "playwright";

const URL = process.env.TERMINAL_URL || "http://127.0.0.1:4781/terminal.html";

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});

const page = await browser.newPage({ viewport: { width: 512, height: 632 } });

// 捕获前端实际发起的 /api/jev 请求与响应
const apiCalls = [];
page.on("response", async (res) => {
  if (res.url().includes("/api/jev")) {
    let body = null;
    try { body = await res.json(); } catch {}
    apiCalls.push({ url: res.url(), status: res.status(), body });
  }
});

await page.goto(URL + "#real", { waitUntil: "networkidle", timeout: 30000 });
await page.waitForTimeout(4000);

// 读取页面内 store 状态（通过 window 暴露的 marker 不可用，改从 DOM 读 WALLET 面板权益）
const walletText = await page.evaluate(() => {
  // 找到 WALLET 面板里的权益数字
  const panels = Array.from(document.querySelectorAll(".panel"));
  const wallet = panels.find((p) => p.textContent?.includes("WALLET"));
  return wallet ? wallet.textContent : null;
});

console.log(JSON.stringify({
  apiCalls: apiCalls.map((c) => ({ url: c.url.replace("http://127.0.0.1:4781", ""), status: c.status, ok: c.body?.ok ?? null })),
  walletPanelText: walletText?.slice(0, 300) ?? null,
}, null, 2));

await browser.close();
