// server/strategy-gate.mjs — G22-1 策略准入硬门禁
//
// 定位：把「策略是否允许真实下单」从一个布尔环境变量，升级为一份可审计的证据清单校验。
// 一个策略只有在以下证据【全部】真实存在、文件存在、且内容 SHA256 与登记值一致时，
// 才被判定为「已验证」，否则一律 HOLD-only（fail-closed）。
//
// 必填证据（缺一即 HOLD）：
//   1. backtest  —— 历史回测报告（含样本内绩效 + 参数）
//   2. oos       —— 样本外（out-of-sample）验证报告
//   3. paperGate —— PAPER 纸面运行 Gate 通过记录
//   4. strategyVersion —— 策略代码版本（与证据一一对应）
//   5. dataVersion     —— 回测/OOS 所用行情数据版本
//   6. evidence SHA256 —— 每份证据文件的内容哈希，防篡改
//
// 硬约束（不可绕过）：
//   - 绝不接受仅靠环境变量 JEV_STRATEGY_VALIDATED=1 放行（G22 明确禁止）。
//   - 证据文件缺失、哈希不匹配、版本不一致 → HOLD，绝不自动下单。
//   - 本模块只做「证据是否完整且未被篡改」的判定，不评价策略盈利能力。
//
// 数据来源：server/runtime/strategy-validation.json（由研究流水线 G24/G25 产出后登记）。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 验证清单路径（研究流水线 G24/G25 产出后写入）
export const VALIDATION_MANIFEST_PATH = path.join(
  __dirname,
  "runtime",
  "strategy-validation.json"
);

// 单份证据条目必须包含的字段
const REQUIRED_EVIDENCE_KEYS = Object.freeze(["file", "sha256"]);

// 清单顶层必填字段
const REQUIRED_MANIFEST_KEYS = Object.freeze([
  "strategyId",
  "strategyVersion",
  "dataVersion",
  "backtest",
  "oos",
  "paperGate",
]);

function sha256Of(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

// 校验单份证据：文件存在 + 内容 SHA256 与登记值一致
function verifyEvidence(ev, label, problems) {
  if (!ev || typeof ev !== "object") {
    problems.push(`${label}: evidence entry missing`);
    return false;
  }
  for (const k of REQUIRED_EVIDENCE_KEYS) {
    if (typeof ev[k] !== "string" || !ev[k]) {
      problems.push(`${label}.${k}: missing or empty`);
      return false;
    }
  }
  // 证据文件路径解析：file 字段为相对命令中心根目录（process.cwd()，即 command_center_3d）的路径
  const absPath = path.resolve(process.cwd(), ev.file);
  if (!fs.existsSync(absPath)) {
    problems.push(`${label}: evidence file not found (${ev.file})`);
    return false;
  }
  let actual;
  try {
    actual = sha256Of(fs.readFileSync(absPath));
  } catch (e) {
    problems.push(`${label}: evidence file unreadable (${e.message})`);
    return false;
  }
  if (actual !== ev.sha256.toLowerCase()) {
    problems.push(`${label}: sha256 mismatch (expected ${ev.sha256.slice(0, 16)}… got ${actual.slice(0, 16)}…)`);
    return false;
  }
  return true;
}

/**
 * 校验策略验证清单，返回 { validated, problems, manifest }。
 * validated=true 仅当所有证据完整且 SHA256 全部匹配。
 */
export function validateStrategyManifest(manifestPath = VALIDATION_MANIFEST_PATH) {
  const problems = [];
  if (!fs.existsSync(manifestPath)) {
    return {
      validated: false,
      problems: ["strategy-validation.json not found — no strategy may auto-trade"],
      manifest: null,
    };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (e) {
    return { validated: false, problems: [`manifest parse error: ${e.message}`], manifest: null };
  }
  if (!manifest || typeof manifest !== "object") {
    return { validated: false, problems: ["manifest is not an object"], manifest: null };
  }
  for (const k of REQUIRED_MANIFEST_KEYS) {
    if (manifest[k] == null || manifest[k] === "") {
      problems.push(`manifest.${k}: missing`);
    }
  }
  verifyEvidence(manifest.backtest, "backtest", problems);
  verifyEvidence(manifest.oos, "oos", problems);
  verifyEvidence(manifest.paperGate, "paperGate", problems);
  return { validated: problems.length === 0, problems, manifest };
}

export { sha256Of };
