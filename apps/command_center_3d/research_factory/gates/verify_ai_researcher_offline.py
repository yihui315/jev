# -*- coding: utf-8 -*-
"""P0-4 AI 假设生成修复的离线验证：零付费调用、零网络。

验证三件事：
  1. reasoning 块（<think>...</think>）剥掉后仍能解析出假设 JSON；
  2. max_tokens 确实被传给 provider.generate()（原缺陷：hypothesize 收了参数却没传）；
  3. 请求成功但正文为空时 fail closed（REAL_CALL_EMPTY_BODY），不再冒充 REAL_CALL_OK；
  4. jcc_core/provider_registry.py 与 HEAD 的 git blob 逐字节一致（冻结边界未破）。

用法：python gates/verify_ai_researcher_offline.py
证据：reports/ai_fix_offline_verification.json
"""
import os
import sys
import json
import hashlib
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
RF = os.path.dirname(HERE)
if RF not in sys.path:
    sys.path.insert(0, RF)

import ai_researcher as A  # noqa: E402

RESULTS = []


def check(name, cond, detail=""):
    RESULTS.append({"name": name, "pass": bool(cond), "detail": detail})
    return bool(cond)


class _Usage:
    def as_dict(self):
        return {"prompt_tokens": 448, "completion_tokens": 512, "total_tokens": 960}


class _Resp:
    model = "MiniMax-M3"
    latency_ms = 1
    request_id = None
    usage = _Usage()

    def __init__(self, text):
        self.text = text


class _Provider:
    def __init__(self, text, has_credential=True):
        self.text = text
        self._has_credential = has_credential
        self.calls = []

    def has_credential(self):
        return self._has_credential

    def generate(self, prompt, max_tokens):
        self.calls.append({"prompt": prompt, "max_tokens": max_tokens})
        return _Resp(self.text)


class _Registry:
    def __init__(self, provider):
        self.provider = provider

    def get(self, pid):
        return self.provider


class _Budget:
    def __init__(self, allow=True):
        self.allow_flag = allow

    def allow(self, **kw):
        return self.allow_flag

    def consume(self, **kw):
        return {"tokens_in": 1, "tokens_out": 1, "request_id": None, "status": "STUB_RECORDED"}


def main():
    # 1. <think> 剥离
    think = "<think>用户想要一个趋势假设，我需要输出 JSON……</think>"
    payload = '{"one_liner":"趋势延续","mechanism":"动量","failure_mode":"震荡"}'
    check("strip_closed_think", A._strip_reasoning(think + payload) == payload,
          "闭合推理块被完整剥离")
    check("strip_unclosed_think", A._strip_reasoning("<think>只有推理" + payload) == "",
          "未闭合推理块：其后全部视为推理，正文为空")
    check("plain_json_unchanged", A._strip_reasoning(payload) == payload,
          "无推理块时不得改变正文")

    # 2. 剥离后解析 + 禁字段过滤
    parsed = A._parse_hypothesis(think + "```json\n" + payload + "\n```")
    check("parse_after_think", parsed.get("parse_ok") is True,
          "reasoning + 围栏 + JSON 应可解析；实际=" + json.dumps(parsed, ensure_ascii=False)[:160])
    dirty = A._parse_hypothesis(think + '{"one_liner":"x","code":"print(1)","order":"BUY"}')
    check("forbidden_filtered",
          dirty.get("forbidden_fields_leaked") == ["code", "order"]
          and "code" not in dirty.get("hypothesis", {})
          and "order" not in dirty.get("hypothesis", {}),
          "code/order 必须被检出并从假设中剔除；实际=" + json.dumps(dirty, ensure_ascii=False)[:200])

    # 3. max_tokens 真正透传
    provider = _Provider(think + payload)
    reg = _Registry(provider)
    out = A._live_call_with_budget(reg, "minimax", "prompt", 2048)
    check("max_tokens_passthrough",
          len(provider.calls) == 1 and provider.calls[0]["max_tokens"] == 2048,
          "实际 generate 参数=" + json.dumps(provider.calls))
    check("live_call_shape_compatible",
          set(["provider", "ok", "model", "latency_ms", "request_id",
               "usage", "text_len", "text"]).issubset(set(out.keys())),
          "返回结构须与 ProviderRegistry.live_call() 逐字段兼容")

    # 4. hypothesize 端到端（全 stub，零网络）
    saved_status, saved_build = A.credential_status, A.build_registry
    try:
        A.credential_status = lambda: {"credential": {"configured": True, "last4": "STUB"}}
        A.build_registry = lambda: (_Registry(_Provider(think + payload)), None)
        r = A.hypothesize({"symbol": "BTCUSDT"}, _Budget(),
                          enable_real_call=True, max_tokens=2048)
        check("hypothesis_ready_ok",
              r.get("status") == "REAL_CALL_OK" and r.get("hypothesis_ready") is True,
              "实际=" + json.dumps({k: r.get(k) for k in
                                    ("status", "body_ok", "hypothesis_ready", "max_tokens_used")}))

        A.build_registry = lambda: (_Registry(_Provider("<think>推理用尽，正文为空")), None)
        r_empty = A.hypothesize({"symbol": "BTCUSDT"}, _Budget(),
                                enable_real_call=True, max_tokens=512)
        check("empty_body_fail_closed",
              r_empty.get("status") == "REAL_CALL_EMPTY_BODY"
              and r_empty.get("body_ok") is False
              and r_empty.get("hypothesis_ready") is False,
              "空正文必须 fail closed；实际=" + json.dumps(
                  {k: r_empty.get(k) for k in ("status", "body_ok", "hypothesis_ready")}))

        A.build_registry = lambda: (_Registry(_Provider(payload)), None)
        r_blocked = A.hypothesize({"symbol": "BTCUSDT"}, _Budget(allow=False),
                                  enable_real_call=True, max_tokens=2048)
        check("budget_guard_blocks",
              r_blocked.get("status") == "BLOCKED_BY_BUDGET_GUARD"
              and r_blocked.get("ai_real_calls") == 0,
              "预算闸门拒绝时不得发生调用")
    finally:
        A.credential_status, A.build_registry = saved_status, saved_build

    # 5. 冻结边界：jcc_core 必须与 HEAD 逐字节一致
    repo = subprocess.check_output(["git", "-C", RF, "rev-parse", "--show-toplevel"],
                                   text=True).strip()
    rel = os.path.relpath(os.path.join(A._PRODUCT_PKGS, "jcc_core",
                                       "provider_registry.py"), repo).replace("\\", "/")
    work = open(os.path.join(repo, rel), "rb").read()
    head = subprocess.check_output(["git", "-C", repo, "show", "HEAD:" + rel])
    check("jcc_core_byte_identical", work == head,
          rel + " work=" + hashlib.sha256(work).hexdigest()[:16]
          + " head=" + hashlib.sha256(head).hexdigest()[:16])

    ok = sum(1 for x in RESULTS if x["pass"])
    verdict = "PASS_ALL" if ok == len(RESULTS) else "FAIL"
    evidence = {
        "schema": "jev-research-factory/ai-fix-offline/1",
        "purpose": "P0-4 fix proof with ZERO paid calls and ZERO network",
        "checks": RESULTS,
        "passed": ok,
        "total": len(RESULTS),
        "verdict": verdict,
        "honest_note": "本验证只证明修复逻辑正确；未重新发起真实付费调用，"
                       "不把离线通过冒充线上假设已产出。",
    }
    path = os.path.join(RF, "reports", "ai_fix_offline_verification.json")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(evidence, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(json.dumps({"verdict": verdict, "passed": ok, "total": len(RESULTS),
                      "evidence": path}, ensure_ascii=False))
    return 0 if verdict == "PASS_ALL" else 1


if __name__ == "__main__":
    sys.exit(main())
