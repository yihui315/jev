# -*- coding: utf-8 -*-
"""QuantProof 安全模块：大小限制、内容校验、频率限制、鉴权、越权防护。

零新依赖（纯 stdlib）。所有安全策略 fail-closed：
  - 默认在 loopback（127.0.0.1）部署，鉴权可选但一旦设置即强制。
  - 恶意/超限输入一律 BLOCKED，绝不静默放行。

安全红线（执行令 T4）：
  1. 文件大小限制（content 长度 + bar 数上限）
  2. 文件格式及内容校验（严格 header + 拒绝 NaN/inf + 数值范围）
  3. 恶意文件防护（不落盘、拒绝异常结构）
  4. 请求频率限制（写接口滑动窗口限流）
  5. 用户鉴权（可选 API Token）
  6. 订单归属及越权访问防护
  7. 客户文件及报告隔离
  8. 数据保留及删除机制
  9. 异常日志及敏感信息保护
"""
import os
import re
import time
import hashlib
import hmac
import threading
from collections import defaultdict, deque
from pathlib import Path

# —— 限制常量（可经环境变量覆盖，便于测试）——
MAX_CONTENT_BYTES = int(os.environ.get("QUANTPROOF_MAX_CONTENT_BYTES", str(5 * 1024 * 1024)))   # 5MB
MAX_BARS = int(os.environ.get("QUANTPROOF_MAX_BARS", "100000"))                                 # 10 万根
MAX_FILENAME_LEN = int(os.environ.get("QUANTPROOF_MAX_FILENAME_LEN", "255"))
# 频率限制：每窗口内最多 N 次写操作
RATE_WINDOW_SEC = float(os.environ.get("QUANTPROOF_RATE_WINDOW_SEC", "60"))
RATE_MAX_WRITES = int(os.environ.get("QUANTPROOF_RATE_MAX_WRITES", "30"))

# 鉴权：可选 token。未设置 = 匿名（loopback 部署）；设置 = 写接口与敏感读接口强制校验。
API_TOKEN = os.environ.get("QUANTPROOF_API_TOKEN", "").strip()

# 写接口（需鉴权 + 限流）
WRITE_PATHS = ("/api/check", "/api/quickcheck", "/api/analyze", "/api/report", "/api/order")
# 敏感读接口（需鉴权，若开启）
SENSITIVE_READ_PATHS = ("/api/orders", "/api/reports", "/api/order")


class _RateLimiter:
    """进程内滑动窗口限流。单进程 uvicorn 场景足够；多进程需外置存储（生产另议）。"""

    def __init__(self, window_sec: float, max_writes: int):
        self.window_sec = window_sec
        self.max_writes = max_writes
        self._hits = defaultdict(deque)
        self._lock = threading.Lock()

    def _key(self, client_key: str, path: str) -> str:
        # 按「客户端 + 接口类别」限流，避免单客户端高频打单接口
        return f"{client_key}|{path}"

    def allow(self, client_key: str, path: str) -> bool:
        now = time.monotonic()
        key = self._key(client_key, path)
        with self._lock:
            dq = self._hits[key]
            while dq and now - dq[0] > self.window_sec:
                dq.popleft()
            if len(dq) >= self.max_writes:
                return False
            dq.append(now)
            return True


_limiter = _RateLimiter(RATE_WINDOW_SEC, RATE_MAX_WRITES)


def validate_content(content: str) -> tuple[bool, str]:
    """校验上传 CSV 内容：大小 + 结构。返回 (ok, reason)。"""
    if content is None:
        return False, "CSV_CONTENT_REQUIRED"
    if not isinstance(content, str):
        return False, "CSV_CONTENT_INVALID_TYPE"
    nbytes = len(content.encode("utf-8"))
    if nbytes == 0:
        return False, "CSV_CONTENT_REQUIRED"
    if nbytes > MAX_CONTENT_BYTES:
        return False, f"CSV_TOO_LARGE: {nbytes} bytes > {MAX_CONTENT_BYTES} limit"
    # 行数上限（防止超长单行 / 海量行）
    n_lines = content.count("\n") + 1
    if n_lines > MAX_BARS + 2:  # +2 容忍 header + 尾行
        return False, f"CSV_TOO_MANY_ROWS: {n_lines} > {MAX_BARS}"
    return True, "OK"


def validate_filename(filename: str) -> tuple[bool, str]:
    """校验文件名：长度 + 拒绝路径穿越字符。"""
    if not filename or not isinstance(filename, str):
        return False, "INVALID_FILENAME"
    name = filename.strip()
    if not name:
        return False, "INVALID_FILENAME"
    if len(name) > MAX_FILENAME_LEN:
        return False, "FILENAME_TOO_LONG"
    # 拒绝路径穿越 / 控制字符
    if re.search(r"[/\\\x00-\x1f]", name):
        return False, "FILENAME_PATH_TRAVERSAL"
    return True, "OK"


def validate_bars_finite(bars: list) -> tuple[bool, str]:
    """校验 bar 数值有限（拒绝 NaN/inf）且数量不超上限。"""
    if bars is None:
        return False, "BARS_EMPTY"
    if not isinstance(bars, list):
        return False, "BARS_INVALID_TYPE"
    if len(bars) > MAX_BARS:
        return False, f"BARS_TOO_MANY: {len(bars)} > {MAX_BARS}"
    import math
    for b in bars:
        if not isinstance(b, dict):
            return False, "BAR_INVALID_STRUCTURE"
        for k in ("o", "h", "l", "c", "v"):
            v = b.get(k)
            if v is None or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                return False, f"BAR_NON_FINITE_VALUE: {k}={v}"
    return True, "OK"


def auth_check(client_token: str | None) -> tuple[bool, str]:
    """鉴权：API_TOKEN 未设置 = 匿名通过；设置 = 必须匹配（恒定时间比较）。"""
    if not API_TOKEN:
        return True, "ANONYMOUS_ALLOWED"
    if not client_token:
        return False, "AUTH_REQUIRED"
    if not hmac.compare_digest(client_token.encode("utf-8"), API_TOKEN.encode("utf-8")):
        return False, "AUTH_INVALID_TOKEN"
    return True, "AUTHORIZED"


def rate_limit_check(client_key: str, path: str) -> tuple[bool, str]:
    """频率限制。"""
    if _limiter.allow(client_key, path):
        return True, "OK"
    return False, "RATE_LIMITED"


def redact_email(email: str) -> str:
    """脱敏 email：保留首字符 + @ 域，中间打码。"""
    if not email or "@" not in email:
        return "***"
    local, _, domain = email.partition("@")
    if len(local) <= 2:
        masked_local = local[0] + "*"
    else:
        masked_local = local[0] + "*" * (len(local) - 2) + local[-1]
    return f"{masked_local}@{domain}"


def redact_secrets(obj) -> object:
    """递归脱敏 dict/list 中的敏感字段（token/key/secret/password/email）。"""
    SENSITIVE_KEYS = ("token", "api_token", "api_key", "secret", "password", "authorization")
    if isinstance(obj, dict):
        return {k: ("***" if (isinstance(k, str) and k.lower() in SENSITIVE_KEYS) or (isinstance(k, str) and k.lower() in ("email", "customer_email")) else redact_secrets(v))
                for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact_secrets(v) for v in obj]
    return obj


def client_identity(request) -> str:
    """提取客户端身份 key（用于限流）。loopback 场景下用 client host，可选 token。"""
    host = getattr(request, "client", None)
    if host and getattr(host, "host", None):
        return str(host.host)
    return "anonymous"


def secure_order_id(order_id: str) -> bool:
    """校验 order_id / report_id 格式，拒绝注入（仅允许 QP-/RPT- 前缀 + hex）。"""
    if not order_id or not isinstance(order_id, str):
        return False
    return bool(re.fullmatch(r"(QP|RPT)-[0-9A-Fa-f]{12}", order_id))


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def export_security_status() -> dict:
    """导出安全配置状态（供 health 端点展示，不泄露 token 原文）。"""
    return {
        "auth_enabled": bool(API_TOKEN),
        "max_content_bytes": MAX_CONTENT_BYTES,
        "max_bars": MAX_BARS,
        "rate_window_sec": RATE_WINDOW_SEC,
        "rate_max_writes": RATE_MAX_WRITES,
        "token_hash": _hash_token(API_TOKEN) if API_TOKEN else None,
    }
