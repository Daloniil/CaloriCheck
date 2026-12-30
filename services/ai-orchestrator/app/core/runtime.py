import asyncio
import re
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx

# Shared keep-alive HTTP client for diary-service / auth-service RPCs
diary_client = httpx.AsyncClient(
    timeout=10.0,
    limits=httpx.Limits(max_connections=100, max_keepalive_connections=30, keepalive_expiry=60.0),
)

# Concurrency guards for local CPU/GPU inference
stt_semaphore = asyncio.Semaphore(2)
llm_semaphore = asyncio.Semaphore(3)


def strip_think(text: str) -> str:
    return re.sub(r"<think>.*?</think>", "", str(text or ""), flags=re.DOTALL).strip()


def content_to_str(content: Any) -> str:
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "") if isinstance(part, dict) else str(part)
            for part in content
        )
    return str(content or "")


def today_in_tz(timezone: str) -> tuple[str, str, str]:
    try:
        tz = ZoneInfo(timezone)
    except Exception:
        tz = ZoneInfo("Europe/Kyiv")
    now = datetime.now(tz)
    return (
        now.strftime("%Y-%m-%d"),
        (now - timedelta(days=1)).strftime("%Y-%m-%d"),
        now.strftime("%H:%M"),
    )
