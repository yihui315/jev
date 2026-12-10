/* 视觉对比 — 截图与参考帧对比（记录，不自动 FAIL 布局） */
import { test, expect } from "@playwright/test";
import { existsSync, mkdirSync } from "node:fs";

test("生成 clean actual 截图用于叠图对比", async ({ page }) => {
  await page.goto("/terminal.html", { waitUntil: "networkidle" });
  await page.waitForTimeout(4000);

  const dir = "docs/terminal-replica/playwright";
  mkdirSync(dir, { recursive: true });

  await page.screenshot({ path: `${dir}/actual.png` });
  expect(existsSync(`${dir}/actual.png`)).toBe(true);
});

test("三个视口渲染无空白", async ({ page }) => {
  for (const vp of [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 1536, height: 1896 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto("/terminal.html", { waitUntil: "networkidle" });
    await page.waitForTimeout(2000);
    const canvas = page.locator(".terminal-canvas");
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);
  }
});
