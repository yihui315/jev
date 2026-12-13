# -*- coding: utf-8 -*-
"""QuantProof 配置：全部从环境变量读取，默认落在本商业工作树内。零新依赖。"""
import os
from pathlib import Path

# 商业工作树根（本文件 quantproof/config.py -> 上一级为工作树根）
ROOT = Path(__file__).resolve().parents[1]
RF = ROOT / "apps" / "command_center_3d" / "research_factory"

# 服务端口：选 4810，避开所有已占用/受保护的 JCC 端口（4758/4778/4779/4780/4781/4791/4792）
API_PORT = int(os.environ.get("QUANTPROOF_PORT", "4810"))
API_HOST = os.environ.get("QUANTPROOF_HOST", "127.0.0.1")

# 数据/输出目录
DATA_DIR = ROOT / "quantproof" / "data"
UPLOAD_DIR = ROOT / "quantproof" / "uploads"
REPORT_DIR = ROOT / "quantproof" / "reports_out"
DB_PATH = ROOT / "quantproof" / "quantproof.sqlite3"
TEMPLATE_DIR = Path(__file__).resolve().parent / "templates"

# PDF 引擎：本机 Chrome headless（已实测存在），零新 Python 依赖
CHROME_CANDIDATES = [
    os.environ.get("QUANTPROOF_CHROME", ""),
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]

# 商业红线：默认不接真实交易、不做真实付款
REAL_MONEY = False
REAL_EXCHANGE_ORDERS = False

# 演示数据来源（真实历史数据副本，非合成）
DEMO_BARS = RF / "data" / "BTCUSDT_4h.json"
DEMO_FNG = RF / "data" / "fng_daily.json"

# 定价（试运营，执行令第五节）
PRICES_USD = {"starter": 99, "professional": 299, "monitoring_monthly": 99}

UNKNOWN = "UNKNOWN"
DISCLAIMER = "本报告仅为历史数据的确定性验证结果，不构成投资建议，未来收益为 UNKNOWN。"

for _d in (UPLOAD_DIR, REPORT_DIR):
    _d.mkdir(parents=True, exist_ok=True)
