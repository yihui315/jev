# -*- coding: utf-8 -*-
"""
R2 Research Supervisor：SQLite 持久化状态机 (research_factory)
===============================================================
- 任务唯一 ID + 状态机 + checkpoint + 幂等（同 exp_id 不重复计）。
- append-only 实验日志 evidence.jsonl。
- 预算护栏：AI 调用次数/费用上限（当前无凭证 -> 0 调用，护栏仍实现）。
- 断点恢复：从最后成功 checkpoint 继续，不重跑已完成 gate。
- 无实盘权限：本模块不引用任何交易 API。

状态：IDEA_CREATED->CODE_GENERATED->STATIC_REVIEW->GATE_1->GATE_2->GATE_3->GATE_4
      ->QA_REVIEW->PAPER_CANDIDATE | REJECTED | QUARANTINED
"""
import os
import json
import sqlite3
import hashlib
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
_RF = os.path.dirname(HERE)
LEDGER = os.path.join(_RF, "ledger")
DB = os.path.join(LEDGER, "experiments.sqlite")
EVID = os.path.join(LEDGER, "evidence.jsonl")

ALLOWED = ["IDEA_CREATED", "CODE_GENERATED", "STATIC_REVIEW", "GATE_1_RUNNING",
           "GATE_2_RUNNING", "GATE_3_RUNNING", "GATE_4_RUNNING", "QA_REVIEW",
           "PAPER_CANDIDATE", "REJECTED", "QUARANTINED"]


def _utc():
    return datetime.now(timezone.utc).isoformat()


def init():
    os.makedirs(LEDGER, exist_ok=True)
    con = sqlite3.connect(DB)
    con.execute("""CREATE TABLE IF NOT EXISTS experiments(
        exp_id TEXT PRIMARY KEY, state TEXT NOT NULL, payload TEXT NOT NULL,
        created_utc TEXT NOT NULL, updated_utc TEXT NOT NULL, attempts INTEGER DEFAULT 0)""")
    con.execute("""CREATE TABLE IF NOT EXISTS checkpoints(
        exp_id TEXT, gate TEXT, result_sha256 TEXT, payload TEXT NOT NULL,
        created_utc TEXT NOT NULL, PRIMARY KEY(exp_id, gate))""")
    con.commit(); con.close()


def _ev(event):
    rec = dict(event); rec.setdefault("utc", _utc())
    with open(EVID, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def exp_id_of(strategy, params, bars_sha):
    raw = json.dumps({"s": strategy, "p": params, "b": bars_sha},
                     sort_keys=True, separators=(",", ":"))
    return "exp_" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def upsert_exp(exp_id, state, payload):
    if state not in ALLOWED:
        raise ValueError(f"BAD_STATE {state}")
    con = sqlite3.connect(DB)
    con.execute("""INSERT INTO experiments(exp_id,state,payload,created_utc,updated_utc,attempts)
        VALUES(?,?,?,?,?,0) ON CONFLICT(exp_id) DO UPDATE SET
        state=excluded.state,payload=excluded.payload,updated_utc=excluded.updated_utc""",
        (exp_id, state, json.dumps(payload, ensure_ascii=False), _utc(), _utc()))
    con.commit(); con.close()
    _ev({"event": "STATE", "exp_id": exp_id, "state": state})


def get_exp(exp_id):
    con = sqlite3.connect(DB)
    row = con.execute("SELECT state,payload,updated_utc,attempts FROM experiments WHERE exp_id=?",
                      (exp_id,)).fetchone()
    con.close()
    if not row:
        return None
    return {"state": row[0], "payload": json.loads(row[1]),
            "updated_utc": row[2], "attempts": row[3]}


def save_checkpoint(exp_id, gate, result):
    payload = json.dumps(result, ensure_ascii=False, sort_keys=True)
    sha = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    con = sqlite3.connect(DB)
    con.execute("""INSERT INTO checkpoints(exp_id,gate,result_sha256,payload,created_utc)
        VALUES(?,?,?,?,?) ON CONFLICT(exp_id,gate) DO UPDATE SET
        result_sha256=excluded.result_sha256,payload=excluded.payload,created_utc=excluded.created_utc""",
        (exp_id, gate, sha, payload, _utc()))
    con.commit(); con.close()
    _ev({"event": "CHECKPOINT", "exp_id": exp_id, "gate": gate, "sha256": sha})
    return sha


def load_checkpoint(exp_id, gate):
    con = sqlite3.connect(DB)
    row = con.execute("SELECT payload,result_sha256 FROM checkpoints WHERE exp_id=? AND gate=?",
                      (exp_id, gate)).fetchone()
    con.close()
    if not row:
        return None
    return {"result": json.loads(row[0]), "sha256": row[1]}


def is_done(exp_id, gate):
    """幂等：该 gate 是否已有 checkpoint。"""
    return load_checkpoint(exp_id, gate) is not None


class BudgetGuard:
    def __init__(self, max_ai_calls=0, max_cost_usd=0.0):
        self.max_ai_calls = int(max_ai_calls)
        self.max_cost_usd = float(max_cost_usd)
        self.calls = 0; self.cost = 0.0
        self.records = []

    def allow(self, provider=None, model=None, effort=None, est_cost=0.0):
        ok = (self.calls < self.max_ai_calls and
              self.cost + est_cost <= self.max_cost_usd)
        self.records.append({"utc": _utc(), "provider": provider, "model": model,
                             "effort": effort, "est_cost_usd": est_cost, "allowed": ok})
        if not ok:
            _ev({"event": "BUDGET_BLOCK", "reason": "limit reached",
                 "calls": self.calls, "cost": self.cost})
        return ok

    def consume(self, provider, model, effort, tokens_in=0, tokens_out=0, real_cost_usd=0.0, request_id=None):
        """真实调用后记录（无凭证时不会调用）。必须记 model/effort/token/费用/请求ID。"""
        self.calls += 1; self.cost += float(real_cost_usd)
        rec = {"utc": _utc(), "provider": provider, "model": model, "effort": effort,
               "tokens_in": tokens_in, "tokens_out": tokens_out,
               "real_cost_usd": float(real_cost_usd), "request_id": request_id,
               "status": "REAL_CALL_RECORDED"}
        self.records.append(rec); _ev({"event": "AI_CALL", **rec})
        return rec

    def summary(self):
        # 措辞必须精确：max_calls=0 只表示"本次运行未授权真实调用"，
        # 不等于"没有凭证"。凭据可已配置但按策略/成本约束保持未启用。
        return {"max_ai_calls": self.max_ai_calls, "max_cost_usd": self.max_cost_usd,
                "calls": self.calls, "cost_usd": self.cost,
                "note": ("REAL_CALLS_NOT_ENABLED_FOR_THIS_RUN (0 calls; credential presence is separate)"
                         if self.max_ai_calls == 0 else "")}
