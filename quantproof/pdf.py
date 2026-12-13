# -*- coding: utf-8 -*-
"""PDF 生成：Chrome/Edge headless 打印 HTML → PDF，零新 Python 依赖。"""
import subprocess
import tempfile
from pathlib import Path

from . import config


def chrome_path() -> str | None:
    for c in config.CHROME_CANDIDATES:
        if c and Path(c).exists():
            return c
    return None


def html_to_pdf(html: str, out_path: Path) -> dict:
    chrome = chrome_path()
    if not chrome:
        return {"ok": False, "status": "BLOCKED", "reason": "NO_CHROME", "pdf_path": None}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", suffix=".html", encoding="utf-8", delete=False) as tf:
        tf.write(html)
        html_file = tf.name
    cmd = [
        chrome,
        "--headless=new", "--disable-gpu", "--no-sandbox",
        "--no-pdf-header-footer",
        f"--print-to-pdf={str(out_path)}",
        Path(html_file).as_uri(),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        ok = out_path.exists() and out_path.stat().st_size > 0
        return {
            "ok": ok,
            "status": "OK" if ok else "FAILED",
            "pdf_path": str(out_path) if ok else None,
            "size_bytes": out_path.stat().st_size if ok else 0,
            "returncode": proc.returncode,
            "stderr_tail": (proc.stderr or "")[-400:],
        }
    except Exception as e:
        return {"ok": False, "status": "FAILED", "reason": "PDF_ERROR", "detail": str(e)[:400],
                "pdf_path": None}
    finally:
        try:
            Path(html_file).unlink(missing_ok=True)
        except Exception:
            pass
