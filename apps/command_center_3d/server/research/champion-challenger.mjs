// server/research/champion-challenger.mjs — M4 Champion-Challenger 策略完整生命周期
//
// 定位：把「研究候选」到「运行策略」的晋升，从一段隐式代码变成一个可审计的
// 确定性状态机。核心是把【历史准入】（backtest/OOS 通过）与【模拟准入】
// （paper 运行通过）显式分离，并保证只有确定性门禁能签发准入、未验证的
// Challenger 绝不覆盖运行中的 Champion。
//
// 生命周期状态机（单向，不可回退，只允许确定性门禁推进）：
//   candidate ──历史准入──▶ backtest_passed ──模拟准入──▶ paper_passed ──晋升──▶ champion
//      │                        │                        │
//      └────────────────────────┴────────────────────────┴──▶ suspended / retired
//
// 硬约束（M4 四条验收，全部 fail-closed）：
//   1. 历史准入与模拟准入分离：backtest_passed ≠ paper_passed，两个独立闸门。
//   2. 验证清单校验【证据内容 / 签发权限 / 代码哈希 / 数据版本 / 指标 / 有效期】。
//   3. AI 研究角色不得自行签发准入：signed_by 必须是确定性门禁角色
//      （"strategy-gate:deterministic"），research worker 只能产出「研究结论」，
//      不能写 signed_by 为自身。
//   4. 未验证策略不得覆盖运行策略：只有 paper_passed 且通过晋升门禁的 Challenger
//      才能成为 Champion；Champion 降级只发生在确定性门禁判定（如回撤超限）。
//
// 数据来源：research.sqlite 的 strategy_versions / validation_receipts /
// research_experiments / research_strategy_results（M3 已建表）。
// 与引擎层 strategy-registry.mjs 的 evaluateStrategyGate（Cloudflare D1）互为镜像：
// 本模块是【本地研究工厂侧】的生命周期管理，引擎层是【生产准入侧】的最终判定。

import { createHash } from "node:crypto";

// 允许签发准入的角色（白名单）。AI 研究角色（research worker / 任何 LLM）不在此列。
export const SIGNING_ROLES = Object.freeze(["strategy-gate:deterministic"]);

// 生命周期状态（与 research-db.mjs strategy_versions 的 CHECK 约束严格一致，
// 也与引擎层 strategy-registry.mjs 的 ACTIVE_LIFECYCLES 语义对齐）：
//   candidate → backtest（历史回测准入）→ oos（样本外准入）→ paper（模拟准入）
//   champion 不是独立 lifecycle 值，而是「paper 状态中被指派为运行策略」的标记，
//   通过独立的 champion 指派记录承载，避免新增枚举破坏既有 CHECK 约束。
export const LIFECYCLE = Object.freeze({
  CANDIDATE: "candidate",
  BACKTEST: "backtest",   // 历史回测准入通过
  OOS: "oos",             // 样本外验证通过
  PAPER: "paper",         // 纸面模拟准入通过（可晋升 champion）
  SUSPENDED: "suspended",
  RETIRED: "retired",
});

// 合法状态迁移（单向，只允许确定性门禁推进）
const TRANSITIONS = Object.freeze({
  candidate: ["backtest", "suspended", "retired"],
  backtest: ["oos", "suspended", "retired"],
  oos: ["paper", "suspended", "retired"],
  paper: ["suspended", "retired"], // paper 是最高活跃态；champion 是 paper 下的指派标记
  suspended: ["retired"], // 暂停后只能退役，不能直接复活（需重新走完整准入）
  retired: [],
});

// 历史准入 = backtest + oos 两阶段（与引擎层 ACTIVE_LIFECYCLES 前两段对应）
// 模拟准入 = paper 阶段
export const HISTORY_LIFECYCLES = Object.freeze(["backtest", "oos"]);
export const PAPER_LIFECYCLE = LIFECYCLE.PAPER;

// 准入证据清单必填字段（M4 验收第 2 条）
const REQUIRED_RECEIPT_FIELDS = Object.freeze([
  "evidence_sha256", // 证据内容哈希（防篡改）
  "data_version",    // 数据版本
  "code_sha256",     // 策略代码哈希
  "metrics_json",    // 指标
  "validity_from",   // 有效期起
  "validity_until",  // 有效期止
  "signed_by",       // 签发权限
]);

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

/**
 * 校验单份准入凭证（validation_receipts 行）。
 * 返回 { ok, problems }：evidence 六要素缺一即 fail-closed。
 */
export function verifyReceipt(receipt) {
  const problems = [];
  if (!receipt || typeof receipt !== "object") {
    return { ok: false, problems: ["receipt missing"] };
  }
  for (const k of REQUIRED_RECEIPT_FIELDS) {
    if (receipt[k] == null || receipt[k] === "") {
      problems.push(`receipt.${k}: missing`);
    }
  }
  // 签发权限：AI 研究角色不得自签（M4 验收第 3 条）
  if (receipt.signed_by != null && !SIGNING_ROLES.includes(receipt.signed_by)) {
    problems.push(`receipt.signed_by: ${receipt.signed_by} is not an authorized signing role`);
  }
  // 代码哈希格式（64 位 hex）
  if (receipt.code_sha256 != null && !/^[0-9a-f]{64}$/.test(String(receipt.code_sha256))) {
    problems.push("receipt.code_sha256: not a valid sha256");
  }
  if (receipt.evidence_sha256 != null && !/^[0-9a-f]{64}$/.test(String(receipt.evidence_sha256))) {
    problems.push("receipt.evidence_sha256: not a valid sha256");
  }
  // 有效期：validity_from <= validity_until，且未过期
  const from = Date.parse(receipt.validity_from);
  const until = Date.parse(receipt.validity_until);
  if (Number.isFinite(from) && Number.isFinite(until) && from > until) {
    problems.push("receipt.validity: from > until");
  }
  if (Number.isFinite(until) && until < Date.now()) {
    problems.push("receipt.validity: expired");
  }
  return { ok: problems.length === 0, problems };
}

/**
 * 校验策略当前状态能否执行目标迁移（单向状态机）。
 */
export function canTransition(from, to) {
  const allowed = TRANSITIONS[from];
  return !!allowed && allowed.includes(to);
}

/**
 * Champion-Challenger 核心：给定研究库里的策略当前状态 + 准入证据，
 * 决定是否允许晋升，以及晋升到哪个状态。纯函数，不写库（由调用方落库）。
 *
 * @param strategy  strategy_versions 行（含 lifecycle / frozen / source_sha256）
 * @param receipt   validation_receipts 行（该策略最新准入凭证）
 * @param gateResult  gate.mjs runGate 的输出（历史准入判定）
 * @param paperResult paper 模拟运行结果（模拟准入判定，可为 null 表示尚未模拟）
 * @returns { promoted, toState, problems, reason }
 */
export function evaluatePromotion({ strategy, receipt, gateResult, paperResult }) {
  const problems = [];
  const current = strategy?.lifecycle || LIFECYCLE.CANDIDATE;

  // 冻结策略不可晋升（代码已被锚定，变更需新版本）
  if (strategy && Number(strategy.frozen) === 1) {
    problems.push("strategy is frozen; promotion requires a new version");
  }

  // 准入凭证六要素校验（M4 验收第 2 条）
  const receiptCheck = verifyReceipt(receipt);
  if (!receiptCheck.ok) problems.push(...receiptCheck.problems);

  // 代码哈希一致性：凭证登记的 code_sha256 必须与策略当前 source_sha256 一致
  if (receipt?.code_sha256 && strategy?.source_sha256 && receipt.code_sha256 !== strategy.source_sha256) {
    problems.push("code_sha256 mismatch: receipt vs strategy source");
  }

  // 历史准入：gate.mjs 硬门禁必须 ok（M4 验收第 1 条上半）
  const historyPassed = !!(gateResult && gateResult.ok === true);
  // 模拟准入：paper 运行必须通过（M4 验收第 1 条下半）
  const paperPassed = !!(paperResult && paperResult.passed === true);

  // 目标状态判定（单向，绝不回退）。三阶段分步准入：
  //   candidate → backtest  只需历史回测准入
  //   backtest  → oos       样本外验证通过（gate 已含 walk-forward + OOS）
  //   oos       → paper     只需模拟准入
  let toState = null;
  if (current === LIFECYCLE.CANDIDATE) {
    if (historyPassed) toState = LIFECYCLE.BACKTEST;
    else problems.push("historical backtest admission not passed (walk-forward/OOS gate failed)");
  } else if (current === LIFECYCLE.BACKTEST) {
    if (historyPassed) toState = LIFECYCLE.OOS;
    else problems.push("oos admission not passed");
  } else if (current === LIFECYCLE.OOS) {
    if (paperPassed) toState = LIFECYCLE.PAPER;
    else problems.push("paper admission not passed (no qualifying paper run)");
  } else {
    // paper / suspended / retired 等状态：不在此处推进（晋升 champion 走
    // evaluateChampionPromotion，降级走 evaluateSuspension）
    problems.push(`no promotion path from lifecycle '${current}'`);
  }

  const promoted = toState != null && problems.length === 0 && canTransition(current, toState);

  return {
    promoted,
    toState: promoted ? toState : null,
    problems,
    reason: problems.length ? problems.join("; ") : (toState ? `${current} -> ${toState}` : "no valid promotion path"),
    historyPassed,
    paperPassed,
  };
}

/**
 * 晋升为 Champion 的最终门禁（M4 验收第 4 条）：
 * 只有 paper_passed 状态 + 完整凭证 + 历史/模拟双准入通过的 Challenger，
 * 且当前没有更优 Champion（或需显式对比），才允许晋升。
 *
 * 这里实现「未验证不得覆盖」：若当前已有 Champion，且 Challenger 未通过
 * 完整门禁，则返回 promoted=false，绝不覆盖。
 *
 * @param challenger  待晋升策略
 * @param currentChampion 当前运行策略（可为 null 表示尚无 Champion）
 * @param championBeat  对比结果：challenger 是否在独立模拟中显著优于 champion
 *                      （由隔离模拟对比得出，非 AI 主观判断）
 */
export function evaluateChampionPromotion({ challenger, currentChampion, receipt, gateResult, paperResult, championBeat }) {
  const problems = [];
  const current = challenger?.lifecycle;

  // 基础门禁：必须是 paper 状态（已通过 backtest → oos → paper 三阶段准入）
  if (current !== LIFECYCLE.PAPER) {
    problems.push(`challenger lifecycle must be paper, got '${current}'`);
  }

  // 冻结策略不可晋升
  if (challenger && Number(challenger.frozen) === 1) {
    problems.push("strategy is frozen; promotion requires a new version");
  }

  // 准入凭证六要素 + 签发权限
  const receiptCheck = verifyReceipt(receipt);
  if (!receiptCheck.ok) problems.push(...receiptCheck.problems);

  // 代码哈希一致性
  if (receipt?.code_sha256 && challenger?.source_sha256 && receipt.code_sha256 !== challenger.source_sha256) {
    problems.push("code_sha256 mismatch: receipt vs strategy source");
  }

  // 历史准入 + 模拟准入都必须通过（双闸门，缺一不可）
  const historyPassed = !!(gateResult && gateResult.ok === true);
  const paperPassed = !!(paperResult && paperResult.passed === true);
  if (!historyPassed) problems.push("historical admission not passed");
  if (!paperPassed) problems.push("paper admission not passed");

  // 已有 Champion 时，Challenger 必须显著优于之（隔离模拟对比，非主观）
  if (currentChampion && championBeat !== true) {
    problems.push("existing champion not beaten in isolated simulation; challenger cannot replace it");
  }

  const promoted = problems.length === 0;

  return {
    promoted,
    // champion 不是独立 lifecycle 值，而是 paper 状态下的运行指派标记；
    // 晋升动作 = 把该策略指派为运行策略（调用方据此写 champion_assignments）。
    toState: promoted ? LIFECYCLE.PAPER : null,
    assignAsChampion: promoted,
    problems,
    reason: promoted ? "challenger assigned as champion" : problems.join("; "),
    historyPassed,
    paperPassed,
  };
}

/**
 * 降级判定：Champion 触犯硬约束（如真实回撤超限）→ suspended。
 * 由确定性门禁触发，非 AI 主观。
 */
export function evaluateSuspension({ champion, maxDrawdownExceeded, receiptExpired }) {
  const problems = [];
  if (maxDrawdownExceeded) problems.push("champion real drawdown exceeded threshold");
  if (receiptExpired) problems.push("champion receipt expired");
  const shouldSuspend = problems.length > 0;
  return {
    shouldSuspend,
    toState: shouldSuspend ? LIFECYCLE.SUSPENDED : null,
    problems,
  };
}

export const __test = {
  verifyReceipt, canTransition, evaluatePromotion, evaluateChampionPromotion, evaluateSuspension,
  sha256, SIGNING_ROLES, LIFECYCLE, TRANSITIONS,
};
