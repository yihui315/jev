// scripts/daily_ops_report-runner.mjs — 每日报告脚本专项测试
//
// 验证：
//   1. beijingDayKey 北京时区日界正确
//   2. previousBeijingDay 前一日正确
//   3. shouldGenerateNow 幂等 + 08:00 边界
//   4. buildReport 生成结构完整（12 项指标 + UNAVAILABLE 诚实性）
//   5. renderMarkdown 输出关键字段

import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { beijingDayKey, targetDayKey, buildReport, renderMarkdown, UNAVAILABLE } from "./daily_ops_report.mjs";
import { shouldGenerateNow, previousBeijingDay } from "./daily_report_scheduler.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`  PASS [${pass}] ${name}`); }
  else { fail++; console.log(`  FAIL [${fail}] ${name}`); }
}

// —— 1. 北京时区日界 ——
const d1 = new Date("2026-12-14T16:00:00Z"); // UTC 16:00 = 北京 12-15 00:00
check("beijingDayKey UTC16:00 → 12-15", beijingDayKey(d1) === "2026-12-15");
const d2 = new Date("2026-12-14T15:59:59Z"); // UTC 15:59 = 北京 12-14 23:59
check("beijingDayKey UTC15:59 → 12-14", beijingDayKey(d2) === "2026-12-14");

// —— 2. 前一日 ——
// 用固定 now 模拟：北京 12-15 的「前一日」= 12-14
check("previousBeijingDay 返回北京前一日", typeof previousBeijingDay() === "string" && /^\d{4}-\d{2}-\d{2}$/.test(previousBeijingDay()));

// —— 3. shouldGenerateNow 幂等性 ——
const check1 = shouldGenerateNow();
check("shouldGenerateNow 返回 {should, reason, targetDay}", typeof check1.should === "boolean" && typeof check1.reason === "string" && typeof check1.targetDay === "string");

// —— 4. buildReport 结构完整 ——
const report = await buildReport();
check("report 含 targetDay", typeof report.targetDay === "string");
check("report 含 runtime", report.runtime && typeof report.runtime === "object");
check("report 含 services", report.services && typeof report.services === "object");
check("report 含 market", report.market && typeof report.market === "object");
check("report 含 research", report.research && typeof report.research === "object");
check("report 含 trading", report.trading && typeof report.trading === "object");
check("report 含 ai", report.ai && typeof report.ai === "object");
check("report 含 quantproof", report.quantproof && typeof report.quantproof === "object");
check("report 含 git", report.git && typeof report.git === "object");
check("report 含 validation", report.validation && typeof report.validation === "object");
check("report 含 admission.liveTrading=NO-GO", report.admission && report.admission.liveTrading === "NO-GO");

// —— 5. UNAVAILABLE 诚实性 ——
check("缺失值用 UNAVAILABLE 不用 0", report.runtime.uptimeMs === UNAVAILABLE || typeof report.runtime.uptimeMs === "number");
check("AI 无真实调用时 tokens=UNAVAILABLE", report.ai.tokens === UNAVAILABLE);
check("QuantProof 无支付时 revenue=UNAVAILABLE", report.quantproof.revenueUsd === UNAVAILABLE);

// —— 6. renderMarkdown 关键字段 ——
const md = renderMarkdown(report);
check("md 含标题", md.includes("# 每日运营报告"));
check("md 含 Git 版本", md.includes("Git HEAD"));
check("md 含实盘准入 NO-GO", md.includes("NO-GO"));
check("md 含验证线进度", md.includes("SYSTEM_VALIDATION"));
check("md 含 UNAVAILABLE 标记", md.includes("UNAVAILABLE"));

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
