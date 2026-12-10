/* Playwright 配置 — 终端复刻 E2E + 视觉对比 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./src/terminal/tests",
  timeout: 60000,
  retries: 0,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4781",
    channel: "chrome",
    headless: true,
    launchOptions: {
      args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
    },
    viewport: { width: 512, height: 632 },
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 512, height: 632 } } },
  ],
});
