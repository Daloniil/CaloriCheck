import json
import logging
import os
import time
import uuid
from typing import Any

import httpx

logger = logging.getLogger("caloricheck.telemetry")
DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082").rstrip("/")

# Shared keep-alive HTTP client for zero-handshake telemetry RPCs
_telemetry_client: httpx.AsyncClient | None = None


def _get_client() -> httpx.AsyncClient:
    global _telemetry_client
    if _telemetry_client is None or _telemetry_client.is_closed:
        _telemetry_client = httpx.AsyncClient(
            timeout=2.5,
            limits=httpx.Limits(max_connections=64, max_keepalive_connections=20, keepalive_expiry=60.0),
        )
    return _telemetry_client


def _safe_json(value: Any, max_chars: int = 12000) -> Any:
    """Ensure payload is JSON-serializable and bounded in size."""
    try:
        raw = json.dumps(value, ensure_ascii=False, default=str)
        if len(raw) > max_chars:
            return {"_truncated": True, "preview": raw[:max_chars]}
        return json.loads(raw)
    except Exception:
        return {"raw": str(value)[:max_chars]}


async def emit_log(
    level: str,
    message: str,
    *,
    method: str = "",
    path: str = "",
    status_code: int = 0,
    duration_ms: int = 0,
    user_id: str = "",
    trace_id: str = "",
    metadata: dict[str, Any] | None = None,
) -> None:
    payload = {
        "service": "ai-orchestrator",
        "level": level,
        "message": message,
        "method": method,
        "path": path,
        "status_code": status_code,
        "duration_ms": duration_ms,
        "user_id": user_id,
        "trace_id": trace_id,
        "metadata": _safe_json(metadata or {}),
    }
    try:
        await _get_client().post(f"{DIARY_SERVICE_URL}/internal/logs", json=payload)
    except Exception as exc:
        logger.debug("emit_log skipped: %s", exc)


class TraceRecorder:
    """Best-effort step-by-step recorder using pooled keep-alive HTTP connections."""

    def __init__(
        self,
        job_id: str,
        user_id: str,
        username: str,
        model: str,
        transcript: str = "",
    ) -> None:
        self.trace_id = str(uuid.uuid4())
        self.job_id = job_id
        self.user_id = user_id
        self.username = username
        self.model = model
        self.transcript = transcript
        self._step_order = 0
        self._started_monotonic = time.monotonic()

    async def start(self) -> None:
        payload = {
            "id": self.trace_id,
            "job_id": self.job_id,
            "user_id": self.user_id,
            "username": self.username,
            "status": "processing",
            "transcript": self.transcript,
            "model": self.model,
        }
        try:
            await _get_client().post(f"{DIARY_SERVICE_URL}/internal/traces", json=payload)
        except Exception as exc:
            logger.debug("trace.start skipped: %s", exc)

    async def add_step(
        self,
        step_type: str,
        name: str,
        *,
        status: str = "ok",
        duration_ms: int = 0,
        input_payload: Any = None,
        output_payload: Any = None,
        error_text: str = "",
    ) -> None:
        self._step_order += 1
        payload = {
            "step_order": self._step_order,
            "step_type": step_type,
            "name": name,
            "status": status,
            "duration_ms": max(0, int(duration_ms)),
            "input_payload": _safe_json(input_payload if input_payload is not None else {}),
            "output_payload": _safe_json(output_payload if output_payload is not None else {}),
            "error_text": error_text[:2000] if error_text else "",
        }
        try:
            await _get_client().post(
                f"{DIARY_SERVICE_URL}/internal/traces/{self.trace_id}/steps",
                json=payload,
            )
        except Exception as exc:
            logger.debug("trace.add_step skipped: %s", exc)

    async def update_transcript(self, transcript: str) -> None:
        self.transcript = transcript
        try:
            await _get_client().patch(
                f"{DIARY_SERVICE_URL}/internal/traces/{self.trace_id}",
                json={"transcript": transcript},
            )
        except Exception as exc:
            logger.debug("trace.update_transcript skipped: %s", exc)

    async def finish(
        self,
        status: str,
        *,
        transcript: str = "",
        result_summary: Any = None,
        error_text: str = "",
    ) -> None:
        total_ms = int((time.monotonic() - self._started_monotonic) * 1000)
        payload = {
            "status": status,
            "transcript": transcript or self.transcript,
            "total_duration_ms": total_ms,
            "error_text": error_text[:2000] if error_text else "",
            "result_summary": _safe_json(result_summary if result_summary is not None else {}),
        }
        try:
            await _get_client().patch(
                f"{DIARY_SERVICE_URL}/internal/traces/{self.trace_id}",
                json=payload,
            )
        except Exception as exc:
            logger.debug("trace.finish skipped: %s", exc)
