// scripts/daily_report_scheduler.mjs — 每日报告调度器（T2）
//
// 职责：在每日北京时间 08:00 生成前一日运营报告。
// 设计：不常驻独立进程（Windows detached 进程跨会话存活不可靠），
//       而是暴露 maybeRunDailyReport() 供 supervisor daemon 的 60s 循环调用。
//       daemon 常驻 → 报告调度随 daemon 存活，无需额外进程。
//
// 幂等：同一天（北京）只生成一次。判断「今日报告是否已生成」= reports/daily/{昨日}.md 存在。
//
// 用法：
//   node scripts/daily_report_scheduler.mjs --once   # 手动触发一次（用于测试/补跑）
//   node scripts/daily_report_scheduler.mjs --check  # 检查现在是否应生成（不生成）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeReport } from "./daily_ops_report.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPORTS_DIR = path.join(__dirname, "..", "reports", "daily");

// 北京时间 08:00 触发。北京 = UTC+8，故「前一日」的判定边界在北京时区。
function beijingNow() {
  return new Date(Date.now() + 8 * 3600 * 1000);
}
function beijingDayKey(d) {
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// 前一日（北京）
function previousBeijingDay() {
  const bj = beijingNow();
  return beijingDayKey(new Date(bj.getTime() - 86400000));
}

// 是否到了「应生成前一日报告」的时间窗口（北京 08:00 之后）
function shouldGenerateNow() {
  const bj = beijingNow();
  const hour = bj.getUTCHours(); // 注意：beijingNow 是 UTC+8 偏移后的时间，其 getUTCHours() 即北京小时
  const targetDay = previousBeijingDay();
  const reportPath = path.join(REPORTS_DIR, `${targetDay}.md`);
  // 已生成则跳过（幂等）
  if (fs.existsSync(reportPath)) return { should: false, reason: "already-generated", targetDay };
  if (hour < 8) return { should: false, reason: "before-08:00", targetDay };
  return { should: true, reason: "due", targetDay };
}

// 供 daemon 循环调用：满足条件则生成报告，返回结果（不抛错）
async function maybeRunDailyReport() {
  const check = shouldGenerateNow();
  if (!check.should) return { generated: false, ...check };
  try {
    const { mdPath, jsonPath, day } = await writeReport();
    return { generated: true, targetDay: day, mdPath, jsonPath };
  } catch (e) {
    return { generated: false, error: e.message, targetDay: check.targetDay };
  }
}

// CLI 入口（测试/补跑用）
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("daily_report_scheduler.mjs");
if (isDirectRun) {
  if (process.argv.includes("--once")) {
    maybeRunDailyReport().then((r) => {
      console.log(JSON.stringify(r, null, 2));
      process.exit(0);
    });
  } else if (process.argv.includes("--check")) {
    console.log(JSON.stringify(shouldGenerateNow(), null, 2));
    process.exit(0);
  } else {
    console.log("用法: node daily_report_scheduler.mjs [--once | --check]");
    process.exit(0);
  }
}

export { shouldGenerateNow, maybeRunDailyReport, previousBeijingDay, beijingDayKey };
export const __test = { shouldGenerateNow, previousBeijingDay, beijingDayKey, REPORTS_DIR };
