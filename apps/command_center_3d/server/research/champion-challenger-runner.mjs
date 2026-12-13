// server/research/champion-challenger-runner.mjs — M4 Champion-Challenger 专项验证
//
// 覆盖 M4 四条验收 + 生命周期状态机完整性：
//   1. 历史准入与模拟准入分离（backtest_passed ≠ paper_passed）
//   2. 验证清单校验证据内容/签发权限/代码哈希/数据版本/指标/有效期
//   3. AI 研究角色不得自行签发准入结论
//   4. 未验证策略不得覆盖运行策略（Challenger 不覆盖 Champion）
//
// 硬约束：零新依赖，纯 node:assert；不碰交易账本。

import {
  verifyReceipt, canTransition, evaluatePromotion, evaluateChampionPromotion, evaluateSuspension,
  SIGNING_ROLES, LIFECYCLE, sha256,
} from "./champion-challenger.mjs";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}  ${detail}`); }
}

const codeHash = sha256("function trendSmaSignal(){...}");

function makeReceipt(overrides = {}) {
  const now = Date.now();
  return {
    evidence_sha256: sha256("backtest+oos evidence"),
    data_version: "2026-12-13",
    code_sha256: codeHash,
    metrics_json: JSON.stringify({ oosNetReturn: 0.12, oosSharpe: 0.8 }),
    validity_from: new Date(now - 86400000).toISOString(),
    validity_until: new Date(now + 86400000).toISOString(),
    signed_by: "strategy-gate:deterministic",
    ...overrides,
  };
}

function makeStrategy(lifecycle = "candidate", overrides = {}) {
  return { strategy_id: "trend-sma", lifecycle, frozen: 0, source_sha256: codeHash, ...overrides };
}

const gatePass = { ok: true, walkForward: { ok: true }, oos: { oosPassed: true, overfit: false } };
const gateFail = { ok: false, problems: ["oos failed"] };
const paperPass = { passed: true };
const paperFail = { passed: false };

console.log("\n[1] 历史准入与模拟准入分离");
{
  // 只有历史准入通过（无 paper）→ 只能到 backtest（不进 paper）
  const r1 = evaluatePromotion({ strategy: makeStrategy("candidate"), receipt: makeReceipt(), gateResult: gatePass, paperResult: null });
  check("历史准入通过 → backtest（不进 paper）", r1.promoted === true && r1.toState === "backtest", JSON.stringify(r1));
  check("未模拟 → historyPassed=true paperPassed=false", r1.historyPassed === true && r1.paperPassed === false);

  // 历史准入未过（即使有 paper）→ 不晋升
  const r2 = evaluatePromotion({ strategy: makeStrategy("candidate"), receipt: makeReceipt(), gateResult: gateFail, paperResult: paperPass });
  check("历史准入未过 → 不晋升（paper 无法绕过）", r2.promoted === false);

  // backtest → oos（历史准入第二阶段）
  const r3 = evaluatePromotion({ strategy: makeStrategy("backtest"), receipt: makeReceipt(), gateResult: gatePass, paperResult: null });
  check("backtest + 历史通过 → oos", r3.promoted === true && r3.toState === "oos", JSON.stringify(r3));

  // oos + paper 通过 → paper
  const r4 = evaluatePromotion({ strategy: makeStrategy("oos"), receipt: makeReceipt(), gateResult: gatePass, paperResult: paperPass });
  check("oos + 模拟通过 → paper", r4.promoted === true && r4.toState === "paper", JSON.stringify(r4));
}

console.log("\n[2] 验证清单六要素校验");
{
  // 完整凭证 → ok
  check("完整凭证通过", verifyReceipt(makeReceipt()).ok === true);

  // 缺 data_version → fail
  check("缺 data_version → fail", verifyReceipt(makeReceipt({ data_version: "" })).ok === false);
  // 缺 code_sha256 → fail
  check("缺 code_sha256 → fail", verifyReceipt(makeReceipt({ code_sha256: "" })).ok === false);
  // 缺 metrics_json → fail
  check("缺 metrics_json → fail", verifyReceipt(makeReceipt({ metrics_json: "" })).ok === false);
  // 有效期 from > until → fail
  const badValidity = makeReceipt({ validity_from: "2026-12-14T00:00:00Z", validity_until: "2026-12-13T00:00:00Z" });
  check("有效期 from>until → fail", verifyReceipt(badValidity).ok === false);
  // 过期 → fail
  const expired = makeReceipt({ validity_from: "2026-01-01T00:00:00Z", validity_until: "2026-01-02T00:00:00Z" });
  check("凭证过期 → fail", verifyReceipt(expired).ok === false);
  // 非法 sha256 → fail
  check("非法 code_sha256 → fail", verifyReceipt(makeReceipt({ code_sha256: "not-a-hash" })).ok === false);
}

console.log("\n[3] AI 研究角色不得自行签发准入");
{
  // signed_by = research worker（AI 角色）→ fail
  const aiSigned = makeReceipt({ signed_by: "research-worker:ai" });
  check("AI 自签 signed_by → fail", verifyReceipt(aiSigned).ok === false);

  // signed_by = 确定性门禁 → ok
  check("确定性门禁签发 → ok", verifyReceipt(makeReceipt({ signed_by: "strategy-gate:deterministic" })).ok === true);

  // 晋升时 AI 自签凭证也被拒
  const r = evaluatePromotion({ strategy: makeStrategy("candidate"), receipt: aiSigned, gateResult: gatePass, paperResult: paperPass });
  check("AI 自签凭证不能晋升", r.promoted === false);
  check("SIGNING_ROLES 仅含确定性门禁", SIGNING_ROLES.length === 1 && SIGNING_ROLES[0] === "strategy-gate:deterministic");
}

console.log("\n[4] 未验证策略不得覆盖运行策略");
{
  // 无 Champion：paper challenger 可晋升
  const noChamp = evaluateChampionPromotion({
    challenger: makeStrategy("paper"), currentChampion: null,
    receipt: makeReceipt(), gateResult: gatePass, paperResult: paperPass, championBeat: null,
  });
  check("无 Champion 时 paper challenger 晋升", noChamp.promoted === true && noChamp.assignAsChampion === true, JSON.stringify(noChamp));

  // 有 Champion 但 challenger 未显著优于之 → 不覆盖
  const beaten = evaluateChampionPromotion({
    challenger: makeStrategy("paper"), currentChampion: makeStrategy("paper"),
    receipt: makeReceipt(), gateResult: gatePass, paperResult: paperPass, championBeat: false,
  });
  check("有 Champion 且未显著优于 → 不覆盖", beaten.promoted === false, JSON.stringify(beaten));

  // 有 Champion 且显著优于 → 允许晋升
  const beat = evaluateChampionPromotion({
    challenger: makeStrategy("paper"), currentChampion: makeStrategy("paper"),
    receipt: makeReceipt(), gateResult: gatePass, paperResult: paperPass, championBeat: true,
  });
  check("有 Champion 且显著优于 → 允许晋升", beat.promoted === true && beat.assignAsChampion === true);

  // candidate（未验证）即使 gate/paper 都过，也不能直接晋升 champion（须先走 backtest→oos→paper）
  const jump = evaluateChampionPromotion({
    challenger: makeStrategy("candidate"), currentChampion: null,
    receipt: makeReceipt(), gateResult: gatePass, paperResult: paperPass, championBeat: null,
  });
  check("candidate 不可越级晋升 champion", jump.promoted === false, JSON.stringify(jump));
}

console.log("\n[5] 生命周期状态机（单向，不可回退）");
{
  check("candidate → backtest 合法", canTransition("candidate", "backtest") === true);
  check("backtest → oos 合法", canTransition("backtest", "oos") === true);
  check("oos → paper 合法", canTransition("oos", "paper") === true);
  check("paper → suspended 合法", canTransition("paper", "suspended") === true);
  check("paper 不能回退到 candidate", canTransition("paper", "candidate") === false);
  check("suspended 不能直接复活（须重新走准入）", canTransition("suspended", "paper") === false);
  check("retired 是终态（无出边）", canTransition("retired", "candidate") === false && canTransition("retired", "paper") === false);
}

console.log("\n[6] 降级判定（确定性触发）");
{
  const s1 = evaluateSuspension({ champion: makeStrategy("paper"), maxDrawdownExceeded: true, receiptExpired: false });
  check("回撤超限 → suspended", s1.shouldSuspend === true && s1.toState === "suspended");
  const s2 = evaluateSuspension({ champion: makeStrategy("paper"), maxDrawdownExceeded: false, receiptExpired: true });
  check("凭证过期 → suspended", s2.shouldSuspend === true);
  const s3 = evaluateSuspension({ champion: makeStrategy("paper"), maxDrawdownExceeded: false, receiptExpired: false });
  check("无异常 → 不降级", s3.shouldSuspend === false);
}

console.log(`\n=== M4 Champion-Challenger 验证: ${pass} PASS, ${fail} FAIL ===`);
process.exit(fail > 0 ? 1 : 0);
