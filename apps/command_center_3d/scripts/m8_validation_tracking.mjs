// scripts/m8_validation_tracking.mjs — M8 长期运行验证（两条线区分）
//
// 定位：把 G29 的「30 天天数覆盖」升级为「两条验证线」的显式区分：
//
//   SYSTEM_VALIDATION   —— 系统有效运行验证。验证系统能 24/7 稳定运行：
//                          心跳前进、账本连续、服务健康、无崩溃重启。
//                          即使 0 成交、0 策略，只要系统稳定运行就算「有效」。
//
//   STRATEGY_VALIDATION —— 固定合格策略真实时间模拟验证。验证一个已通过
//                          准入门禁的合格策略在真实时间下的 paper 表现。
//                          需要「存在合格策略」才启动；无合格策略时持续 HOLD。
//
// 硬约束（执行令 M8，不可绕过）：
//   - 不得把 30 天 HOLD 运行作为 30 天盈利证明。
//   - 停机必须如实记录（不伪造 uptime）。
//   - 没有合格策略时持续 HOLD、研究和数据采集。
//   - 所有运行证据必须对应实际源码、策略版本和风险配置。
//
// 两条线独立计日：
//   - SYSTEM_VALIDATION 从「系统首次稳定运行」起算，每天一条，30 天 → PASS。
//   - STRATEGY_VALIDATION 从「合格策略开始 paper 运行」起算，仅在有真实成交
//     的天数计为有效样本天，HOLD 天数不计入策略盈利证据（但计入系统运行）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIR = path.join(__dirname, "..", "docs", "terminal-replica");
const TRACKING_FILE = path.join(DEFAULT_DIR, "m8-validation-tracking.jsonl");

const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);

/**
 * 加载 M8 验证追踪记录。
 * @param file 追踪文件路径（默认 docs/terminal-replica/m8-validation-tracking.jsonl）
 */
export function loadTracking(file = TRACKING_FILE) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

/**
 * 追加一条追踪记录（按 day + line 去重：同一天同一条线只保留最新）。
 * @param line "SYSTEM_VALIDATION" | "STRATEGY_VALIDATION"
 * @param record { uptimeMs, tickCount, paperFillCount, riskApprovedCount, equityUsd, strategyId, sourceSha, riskConfig, ... }
 */
export function appendTracking(file, line, record) {
  const logs = loadTracking(file);
  const dk = dayKey();
  const idx = logs.findIndex((l) => l.day === dk && l.line === line);
  const entry = { day: dk, line, collectedAt: new Date().toISOString(), ...record };
  if (idx >= 0) logs[idx] = entry;
  else logs.push(entry);
  logs.sort((a, b) => (a.day < b.day ? -1 : (a.line < b.line ? -1 : 1)));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, logs.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { entry, total: logs.length };
}

/**
 * 判定两条线的独立状态。
 *
 * 判定规则（诚实，不把 HOLD 当盈利）：
 *   SYSTEM_VALIDATION：
 *     - 0 天 → NOT_STARTED
 *     - < 30 天 → IN_PROGRESS
 *     - ≥ 30 天连续 → PASS（系统稳定运行验证完成）
 *   STRATEGY_VALIDATION：
 *     - 0 条 → NOT_STARTED（无合格策略，持续 HOLD）
 *     - 有记录但 < 30 个「有效样本天」→ IN_PROGRESS
 *     - ≥ 30 个「有效样本天」（有真实成交）→ PASS
 *     - 关键：HOLD 天数（0 成交）不计入策略盈利证据
 */
export function judgeM8(logs, nowDayKey = dayKey()) {
  const sysDays = new Set(logs.filter((l) => l.line === "SYSTEM_VALIDATION").map((l) => l.day));
  const strat = logs.filter((l) => l.line === "STRATEGY_VALIDATION");
  // 有效样本天 = 有真实成交（paperFillCount > 0 或 riskApprovedCount > 0）的策略验证天
  const stratValidDays = new Set(strat.filter((l) => (l.paperFillCount || 0) > 0 || (l.riskApprovedCount || 0) > 0).map((l) => l.day));
  const stratTotalDays = new Set(strat.map((l) => l.day));

  // SYSTEM_VALIDATION
  const sysDistinct = sysDays.size;
  let sysStatus;
  if (sysDistinct === 0) sysStatus = "NOT_STARTED";
  else if (sysDistinct < 30) sysStatus = "IN_PROGRESS";
  else {
    const sorted = [...sysDays].sort();
    let continuous = true;
    for (let i = 1; i < sorted.length; i++) {
      if (Math.round((Date.parse(sorted[i]) - Date.parse(sorted[i - 1])) / 86400000) > 1) { continuous = false; break; }
    }
    sysStatus = continuous ? "PASS" : "PARTIAL";
  }

  // STRATEGY_VALIDATION
  const stratValidDistinct = stratValidDays.size;
  let stratStatus;
  let stratNote;
  if (stratTotalDays.size === 0) {
    stratStatus = "NOT_STARTED";
    stratNote = "无合格策略，持续 HOLD/研究/数据采集（HOLD 不计入策略盈利证据）";
  } else if (stratValidDistinct < 30) {
    stratStatus = "IN_PROGRESS";
    stratNote = `有效样本天 ${stratValidDistinct}/30（HOLD 天 ${stratTotalDays.size - stratValidDistinct} 天不计入盈利证据）`;
  } else {
    stratStatus = "PASS";
    stratNote = `有效样本天 ${stratValidDistinct} 天，策略真实时间模拟验证完成`;
  }

  return {
    SYSTEM_VALIDATION: { status: sysStatus, distinctDays: sysDistinct, requiredDays: 30 },
    STRATEGY_VALIDATION: { status: stratStatus, distinctDays: stratValidDistinct, totalDays: stratTotalDays.size, holdDays: stratTotalDays.size - stratValidDistinct, note: stratNote },
    // 诚实：绝不以 SYSTEM PASS 冒充策略盈利
    profitProof: stratValidDistinct >= 30 ? "PENDING_FORMAL_REPORT" : "INSUFFICIENT",
  };
}

// CLI 入口：node scripts/m8_validation_tracking.mjs [--summary]
const isDirectRun = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("m8_validation_tracking.mjs");
if (isDirectRun) {
  const logs = loadTracking();
  const judged = judgeM8(logs);
  console.log("=== M8 长期运行验证（两条线）===");
  console.log(`SYSTEM_VALIDATION:   ${judged.SYSTEM_VALIDATION.status} (${judged.SYSTEM_VALIDATION.distinctDays}/30 天)`);
  console.log(`STRATEGY_VALIDATION: ${judged.STRATEGY_VALIDATION.status} (${judged.STRATEGY_VALIDATION.distinctDays}/30 有效样本天, ${judged.STRATEGY_VALIDATION.holdDays} HOLD 天)`);
  console.log(`盈利证明: ${judged.profitProof}`);
  if (judged.STRATEGY_VALIDATION.note) console.log(`策略说明: ${judged.STRATEGY_VALIDATION.note}`);
  process.exit(0);
}

export const __test = { loadTracking, appendTracking, judgeM8, dayKey, TRACKING_FILE };
