import logging
import time

from fastapi import HTTPException

from app.core.config import DIARY_SERVICE_URL
from app.core.runtime import diary_client
from app.security import format_temp_ban_message
from app.telemetry import TraceRecorder

logger = logging.getLogger("caloricheck.access")


async def ensure_user_llm_access(
    user_id: str,
    username: str,
    path: str,
    require_pro: bool = False,
) -> None:
    if not user_id:
        return
    try:
        r = await diary_client.get(
            f"{DIARY_SERVICE_URL}/internal/users/{user_id}/llm-access",
            timeout=2.5,
        )
        if r.status_code == 200:
            data = r.json()
            if data.get("llm_enabled") is False:
                reason = str(data.get("reason") or "").strip()
                detail = "Доступ к ИИ-помощнику отключён администратором."
                if reason:
                    detail = f"{detail} Причина: {reason}"
                logger.warning("Blocked LLM request (manual disable) for user %s (%s)", username or user_id, path)
                raise HTTPException(status_code=403, detail=detail)
            if data.get("is_temp_banned") is True:
                banned_until = data.get("banned_until")
                detail = format_temp_ban_message(banned_until)
                logger.warning(
                    "Blocked LLM request (temp ban until %s) for user %s (%s)",
                    banned_until,
                    username or user_id,
                    path,
                )
                raise HTTPException(status_code=429, detail=detail)
            if require_pro and data.get("is_pro") is not True:
                logger.info("Blocked Coach request (Free plan) for user %s (%s)", username or user_id, path)
                raise HTTPException(
                    status_code=403,
                    detail="AI-Коуч доступен только по подписке Pro. Активируйте 7 дней бесплатно в профиле.",
                )
    except HTTPException:
        raise
    except Exception as exc:
        if require_pro:
            logger.warning("Pro access check failed (fail-closed for coach): %s", exc)
            raise HTTPException(status_code=503, detail="Не удалось проверить статус подписки. Попробуйте снова.")
        logger.warning("LLM access check failed (fail-open): %s", exc)


async def record_security_strike(
    user_id: str,
    username: str,
    event_type: str,
    detail: str,
    input_snippet: str,
    trace: TraceRecorder | None = None,
) -> dict:
    if not user_id:
        return {"recorded": False, "banned": False}
    t0 = time.monotonic()
    payload = {
        "event_type": event_type or "jailbreak",
        "detail": detail or "",
        "input_snippet": (input_snippet or "")[:500],
    }
    try:
        r = await diary_client.post(
            f"{DIARY_SERVICE_URL}/internal/users/{user_id}/security-strike",
            json=payload,
            timeout=3.0,
        )
        dur_ms = int((time.monotonic() - t0) * 1000)
        if r.status_code == 200:
            res = r.json()
            logger.warning(
                "Security strike recorded for user %s: type=%s strikes=%s/%s banned=%s",
                username or user_id,
                event_type,
                res.get("strikes_in_window"),
                res.get("threshold"),
                res.get("banned"),
            )
            if trace:
                await trace.add_step(
                    "security_strike",
                    "Фиксация нарушения безопасности" + (" (временный бан)" if res.get("banned") else ""),
                    status="error" if res.get("banned") else "warn",
                    duration_ms=dur_ms,
                    input_payload={"event_type": event_type, "detail": detail},
                    output_payload=res,
                )
            return res
    except Exception as exc:
        logger.warning("Failed to record security strike for user %s: %s", username or user_id, exc)
    return {"recorded": False, "banned": False}
