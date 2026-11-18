# -*- coding: utf-8 -*-
"""
P0-2 AI 研究员：通过统一 Provider 接口调用 MiniMax M3 提出研究假设
====================================================================
硬边界（用户 P0-2 / FACTORY_RULES 冻结）：
  - 只走 jcc_core.ProviderRegistry（与历史真实成功版本 SHA 完全一致），不自造 HTTP 客户端。
  - 密钥只读引用主树 DPAPI store；本模块不含、不复制、不输出任何明文密钥。
  - AI 只输出"研究假设文字"（结构化 dict），不生成可执行策略代码、不改门禁常量、
    不改判门结果、无权宣布通过。
  - 真实付费调用默认关闭（BudgetGuard max_calls=0）；必须显式授权才启用，且有硬上限。
  - 调用结果记录 usage/cost/request_id，日志仅 last4，无明文。

store 路径来源（按优先级）：
  1) 环境变量 JCC_PROVIDER_CREDENTIALS（运行期注入，不入库）
  2) 默认主树 runtime 路径（本机已发现，仅引用，不复制）
"""
import os
import sys
import json
import hashlib

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)
# worktree 自带 jcc_core，SHA 已验证与历史成功版本一致
_PRODUCT_PKGS = os.path.abspath(os.path.join(RF, "..", "..", "packages"))
if _PRODUCT_PKGS not in sys.path:
    sys.path.insert(0, _PRODUCT_PKGS)

from jcc_core.secret_store import SecretStore              # noqa: E402
from jcc_core.provider_registry import ProviderRegistry     # noqa: E402

DEFAULT_STORE = r"D:\jev\runtime\jcc-v1.3\providers"
PROVIDER_ID = "minimax"
# max_tokens 硬上限：费用记账必须与实际 token 预算同阶，防止超大预算绕过预算闸门。
MAX_TOKENS_HARD_CAP = 4096
# ProviderRegistry.live_call() 历史固定预算；$0.01 为当时单次成本估计，作为线性缩放基准。
_COST_BASELINE_TOKENS = 512

# AI 只能提出假设，不得触碰的冻结对象（明确列出，供审计）
FROZEN_TOUCHLIST = [
    "gates/pipeline.py::GATE_RULES",
    "vendor/backtest_engine.py",
    "engine/engine.py::ENGINE_SHA256_EXPECTED",
    "strategies 参数网格 PREREGISTERED",
]

HYPOTHESIS_SCHEMA = {
    "type": "research_hypothesis_only",
    "allowed_fields": ["one_liner", "mechanism", "entry_idea", "exit_idea",
                       "failure_mode", "param_ranges_suggestion", "symbol", "interval"],
    "forbidden_fields": ["code", "python", "threshold_change", "gate_override",
                         "order", "trade_signal", "position_size", "api_call"],
    "note": "AI 输出仅为假设文字；参数建议须经人工预注册后才进入网格；AI 不改任何门禁。",
}


def _store_path():
    return os.environ.get("JCC_PROVIDER_CREDENTIALS", DEFAULT_STORE)


def _redacted_credential(store):
    return store.describe(PROVIDER_ID)


def credential_status():
    """零成本：返回脱敏凭据状态，不发钱、不联网。"""
    store = SecretStore(_store_path())
    cred = _redacted_credential(store)
    return {
        "provider": PROVIDER_ID,
        "credential": cred,
        "store_path": _store_path(),
        "store_exists": os.path.isfile(_store_path()),
        "read_only_reference": True,
        "no_plaintext_emitted": True,
    }


def build_registry():
    """构造统一 ProviderRegistry（不触发任何调用）。"""
    store = SecretStore(_store_path())
    return ProviderRegistry(store), store


SYSTEM_PROMPT = (
    "你是 JEV Research Factory 的研究假设生成器。\n"
    "只输出一个 JSON 对象，字段仅限：one_liner, mechanism, entry_idea, exit_idea, "
    "failure_mode, param_ranges_suggestion, symbol, interval。\n"
    "严禁输出任何代码、交易指令、下单信号、仓位、门槛修改或门禁改判。\n"
    "你的假设将交给独立的 Python 引擎和统计门验证，你无权判定通过。\n"
    "研究对象：加密货币现货 4h K 线；只做多；成本单边 0.15%。\n"
)


def _strip_reasoning(text):
    """剥掉 reasoning 模型的 <think>...</think> 块，只保留最终答复。

    MiniMax-M3 曾在 512 token 预算内把全部 token 消耗在 <think> 里，正文被
    截断成空串（实证：reports/ai_hypothesis_e2e.json，text_len=0，
    tokens_out=512）。解析前显式剥离，避免"请求成功但正文为空"被当成有效产物。
    """
    raw = text or ""
    while "<think>" in raw:
        start = raw.find("<think>")
        end = raw.find("</think>", start)
        if end < 0:
            # 未闭合的推理块：其后全部视为推理，正文为空。
            raw = raw[:start]
        else:
            raw = raw[:start] + raw[end + len("</think>"):]
    return raw.strip()


def _parse_hypothesis(text):
    """从模型回复里提取 JSON（容错：先剥 <think>，再剥 ```json 围栏与前后文字）。"""
    raw = _strip_reasoning(text)
    if raw.startswith("```"):
        raw = raw.strip("`")
        if raw.lower().startswith("json"):
            raw = raw[4:].strip()
    start, end = raw.find("{"), raw.rfind("}")
    if start < 0 or end <= start:
        return {"parse_ok": False, "raw_len": len(text or ""),
                "answer_len": len(raw), "reasoning_stripped": raw != (text or "").strip()}
    try:
        obj = json.loads(raw[start:end + 1])
    except ValueError as exc:
        return {"parse_ok": False, "error": "JSON_DECODE", "detail": str(exc)[:120],
                "answer_len": len(raw)}
    allowed = set(HYPOTHESIS_SCHEMA["allowed_fields"])
    forbidden = set(HYPOTHESIS_SCHEMA["forbidden_fields"])
    clean = {k: v for k, v in obj.items() if k in allowed}
    leaked = sorted(set(obj.keys()) & forbidden)
    return {"parse_ok": True, "hypothesis": clean, "forbidden_fields_leaked": leaked,
            "schema": "research_hypothesis_only", "answer_len": len(raw)}


def _live_call_with_budget(reg, pid, prompt, max_tokens):
    """与 ProviderRegistry.live_call() 等价，但把 max_tokens 交给调用方。

    为什么不改 jcc_core：本模块冻结边界要求 ProviderRegistry 与历史真实成功
    版本字节一致。这里只用 Registry 的公开 get() 构造同一个 provider，再把
    max_tokens 传给同一个 generate()，返回结构逐字段对齐 live_call()，下游
    无需任何改动，也没有自造 HTTP 客户端。
    """
    p = reg.get(pid)
    if p is None:
        return {"provider": pid, "ok": False, "error": "未配置该 Provider"}
    if not p.has_credential():
        return {"provider": pid, "ok": False, "error": "未配置 API Key"}
    r = p.generate(prompt, max_tokens=max_tokens)
    return {
        "provider": pid,
        "ok": True,
        "model": r.model,
        "latency_ms": r.latency_ms,
        "request_id": r.request_id,
        "usage": r.usage.as_dict(),
        "text_len": len(r.text),
        "text": r.text,
    }


def hypothesize(market_context, budget_guard, enable_real_call=False,
                max_tokens=2048, real_cost_per_call_usd=0.01):
    """
    提出研究假设。默认零调用：enable_real_call=False 或未获预算授权 -> 返回 BLOCKED。

    budget_guard: supervisor.state.BudgetGuard 实例；必须先 allow() 通过才调用。
    返回 dict，含 ai_real_calls/usage/cost/request_id（脱敏），无明文密钥。

    [缺陷修复] max_tokens 先 clamp 到 [1, MAX_TOKENS_HARD_CAP]，费用估计随有效
    token 预算线性缩放，调用方无法用超大预算让真实费用超出记账、绕过预算闸门。
    """
    requested_max_tokens = max_tokens
    effective_max_tokens = max(1, min(int(max_tokens), MAX_TOKENS_HARD_CAP))
    # 以 live_call 历史固定 512 tokens / $0.01 为基准线性缩放，确保 est 随预算单调增。
    est = real_cost_per_call_usd * (effective_max_tokens / float(_COST_BASELINE_TOKENS))
    out = {
        "provider": PROVIDER_ID,
        "model": "MiniMax-M3",
        "ai_real_calls": 0,
        "ai_real_cost_usd": 0.0,
        "status": None,
        "frozen_touchlist": FROZEN_TOUCHLIST,
        "requested_max_tokens": requested_max_tokens,
        "max_tokens_used": effective_max_tokens,
        "est_cost_usd": est,
    }
    if effective_max_tokens != requested_max_tokens:
        out["max_tokens_clamped"] = True
    if not enable_real_call:
        out["status"] = "BLOCKED_REAL_CALL_NOT_ENABLED"
        return out

    cred = credential_status()["credential"]
    if not cred.get("configured"):
        out["status"] = "BLOCKED_CREDENTIAL_NOT_CONFIGURED"
        return out

    if not budget_guard.allow(provider=PROVIDER_ID, model=out["model"],
                              effort="hypothesis", est_cost=est):
        out["status"] = "BLOCKED_BY_BUDGET_GUARD"
        return out

    reg, store = build_registry()
    prompt = SYSTEM_PROMPT + "\n\n市场上下文（仅摘要，由 Python 生成）：\n" + \
        json.dumps(market_context, ensure_ascii=False)[:1500] + \
        "\n\n请输出研究假设 JSON："
    try:
        result = _live_call_with_budget(reg, PROVIDER_ID, prompt, effective_max_tokens)
    except Exception as exc:
        out["status"] = "REAL_CALL_ERROR"
        out["error"] = type(exc).__name__ + ": " + str(exc)[:200]
        return out

    if not result.get("ok"):
        out["status"] = "REAL_CALL_FAILED"
        out["error"] = str(result.get("error", ""))[:200]
        return out

    usage = result.get("usage", {}) or {}
    tin = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    tout = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    # [LOW polish] 记账口径与 allow 对齐：consume 记缩放后的 est，而非固定
    # real_cost_per_call_usd，避免账本低估（allow 用 0.08、consume 记 0.01 的不一致）。
    # 该值仍是估算（非计量），按 WU-0003 纪律显式标注 cost_basis=ESTIMATED。
    rec = budget_guard.consume(
        provider=PROVIDER_ID, model=result.get("model", out["model"]),
        effort="hypothesis", tokens_in=tin, tokens_out=tout,
        real_cost_usd=est, request_id=result.get("request_id"),
    )
    parsed = _parse_hypothesis(result.get("text", ""))
    # Fail closed：请求 200 但"可见正文"为空，绝不能记为 REAL_CALL_OK。
    # 必须用剥掉 <think> 之后的 answer_len，不能用 raw text_len——
    # 后者在"全部 token 都耗在推理块、答复为空"时仍然 > 0，正是 2026-11-18
    # 事故被误判的边界。离线验证 verify_ai_researcher_offline.py 锁死此约束。
    body_ok = (parsed.get("answer_len") or 0) > 0
    out.update({
        "status": "REAL_CALL_OK" if body_ok else "REAL_CALL_EMPTY_BODY",
        "body_ok": body_ok,
        "hypothesis_ready": bool(body_ok and parsed.get("parse_ok")
                                 and not parsed.get("forbidden_fields_leaked")),
        "max_tokens_used": effective_max_tokens,
        "ai_real_calls": 1,
        # 字段名 ai_real_cost_usd 为历史兼容保留；其值现与 allow/consume 同口径（缩放 est）。
        # 按 WU-0003，成本是估算非计量，显式标注，禁止下游当成计量值聚合。
        "ai_real_cost_usd": est,
        "cost_basis": "ESTIMATED_NOT_METERED",
        "usage": {"tokens_in": tin, "tokens_out": tout},
        "request_id": result.get("request_id"),
        "latency_ms": result.get("latency_ms"),
        "text_len": result.get("text_len"),
        "parsed": parsed,
        "budget_record": {k: rec[k] for k in ("tokens_in", "tokens_out", "request_id", "status")},
        "credential_last4": cred.get("last4"),
        "no_plaintext_emitted": True,
    })
    return out


if __name__ == "__main__":
    # 默认只打印脱敏状态，零调用、零花费
    print(json.dumps(credential_status(), ensure_ascii=False, indent=2))
