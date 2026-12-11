/* 终端复刻 E2E 测试 — 渲染完整性 + 动态 + 模式切换 + 移动适配 */
import { test, expect } from "@playwright/test";

test.describe("终端复刻 E2E", () => {
  test("终端完整渲染 15 个区域", async ({ page }) => {
    await page.goto("/terminal.html", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);

    // 关键面板标题应存在
    const titles = await page.locator(".panel-title").allTextContents();
    const joined = titles.join(" ");
    for (const t of [
      "WALLET", "ENTANGLEMENT", "EDGE OSCILLATOR", "EXIT SIMULATOR",
      "TOROIDAL", "SCORE LADDER", "QUANT METRICS", "SCORE MIX",
      "MATCH RIVER", "TRADE TAPE", "AGENT LOG",
    ]) {
      expect(joined).toContain(t);
    }

    // Header 品牌
    await expect(page.locator(".area-header")).toContainText("TRADING SYSTEM");
    // Footer PAPER/DEMO
    await expect(page.locator(".area-footer")).toContainText("PAPER");
  });

  test("DEMO 模式显示 DEMO 标注（诚实性）", async ({ page }) => {
    await page.goto("/terminal.html", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    await expect(page.locator(".area-footer")).toContainText("DEMO");
  });

  test("动态渲染：ticker 横移 + 数据变化", async ({ page }) => {
    await page.goto("/terminal.html", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    const ticker1 = await page.locator(".area-ticker").textContent();
    await page.waitForTimeout(2000);
    const ticker2 = await page.locator(".area-ticker").textContent();
    // ticker 内容应变化（价格刷新）
    expect(ticker1).not.toBe(ticker2);
  });

  test("真实模式 (#real) 能拿到 JEV 账本", async ({ page }) => {
    // 需要后端 4791 在跑；若不可达，此测试标记 skip 而非 fail
    let backendUp = false;
    try {
      const r = await page.request.get("http://127.0.0.1:4791/api/jev/health");
      backendUp = r.ok();
    } catch {
      backendUp = false;
    }
    test.skip(!backendUp, "JEV 后端 4791 未运行，跳过真实联调测试");

    await page.goto("/terminal.html#real", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    // WALLET 面板应显示权威权益（$10,000.00 量级），非 0
    const wallet = page.locator(".area-wallet");
    await expect(wallet).toContainText("10,000");
  });

  test("移动端 390×844 渲染不崩溃", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/terminal.html", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    // 终端画布应存在
    await expect(page.locator(".terminal-canvas")).toBeVisible();
  });
});
