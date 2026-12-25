import asyncio
import logging
import os
import time
import uuid
import httpx
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.agent import run_nutrition_agent
from app.stt import transcribe_audio_bytes

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("caloricheck.ai")
DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082")

app = FastAPI(title="CaloriCheck AI Orchestrator")

# In-memory job store (TTL cleanup after 1 hour)
_jobs: dict[str, dict] = {}


class ParseTextRequest(BaseModel):
    text: str
    timezone: str = "Europe/Kyiv"
    weight_kg: float = 75.0


def _cleanup_old_jobs() -> None:
    cutoff = time.time() - 3600
    stale = [jid for jid, j in _jobs.items() if j.get("created_ts", 0) < cutoff]
    for jid in stale:
        _jobs.pop(jid, None)


def _build_summary(parsed: dict) -> str:
    parts: list[str] = []
    for m in parsed.get("meals", []):
        items = m.get("items") or []
        if not items:
            continue
        kcal = round(sum(float(it.get("kcal", 0) or 0) for it in items))
        parts.append(f"{m.get('title') or 'Приём пищи'} ({kcal} ккал)")
    for w in parsed.get("workouts", []):
        parts.append(f"{w.get('title') or 'Тренировка'} (−{round(float(w.get('burned_kcal', 0) or 0))} ккал)")
    for u in parsed.get("meal_updates", []):
        parts.append(f"Обновлено: {u.get('title', 'запись')}")
    for u in parsed.get("workout_updates", []):
        parts.append(f"Обновлено: {u.get('title', 'тренировка')}")
    for d in parsed.get("meal_deletes", []):
        parts.append(f"Удалено: {d.get('title', 'запись')}")
    for d in parsed.get("workout_deletes", []):
        parts.append(f"Удалено: {d.get('title', 'тренировка')}")
    return " · ".join(parts)


async def _apply_to_diary_and_notify(parsed: dict, user_id: str) -> dict:
    if not user_id:
        logger.warning("No X-User-ID provided; skipping diary persistence")
        parsed["applied"] = False
        return parsed

    headers = {"X-User-ID": user_id}
    applied_count = 0
    entry_date = parsed.get("entry_date", "")
    transcript = parsed.get("transcript", "")

    async with httpx.AsyncClient(timeout=10.0) as client:
        for meal in parsed.get("meals", []):
            items = meal.get("items") or []
            if not items:
                continue
            r = await client.post(
                f"{DIARY_SERVICE_URL}/api/diary/meals",
                headers=headers,
                json={
                    "entry_date": entry_date,
                    "meal_type": meal.get("meal_type") or "meal",
                    "title": meal.get("title") or "",
                    "items": items,
                    "raw_transcript": transcript,
                },
            )
            if r.status_code in (200, 201):
                applied_count += 1
                logger.info("Saved meal for user=%s date=%s title=%s", user_id, entry_date, meal.get("title"))
            else:
                logger.error("Failed to create meal: %s %s", r.status_code, r.text)

        for wk in parsed.get("workouts", []):
            r = await client.post(
                f"{DIARY_SERVICE_URL}/api/diary/workouts",
                headers=headers,
                json={
                    "entry_date": entry_date,
                    "title": wk.get("title") or "Тренировка",
                    "category": wk.get("category") or "general",
                    "duration_min": int(wk.get("duration_min") or 30),
                    "burned_kcal": float(wk.get("burned_kcal") or 0),
                    "metadata": wk.get("metadata") or {},
                    "raw_transcript": transcript,
                },
            )
            if r.status_code in (200, 201):
                applied_count += 1
                logger.info("Saved workout for user=%s date=%s title=%s", user_id, entry_date, wk.get("title"))
            else:
                logger.error("Failed to create workout: %s %s", r.status_code, r.text)

        for upd in parsed.get("meal_updates", []):
            mid = upd.get("id")
            if not mid:
                continue
            r = await client.patch(
                f"{DIARY_SERVICE_URL}/api/diary/meals/{mid}",
                headers=headers,
                json={
                    "meal_type": upd.get("meal_type") or "meal",
                    "title": upd.get("title") or "",
                    "items": upd.get("items") or [],
                },
            )
            if r.status_code == 200:
                applied_count += 1

        for d in parsed.get("meal_deletes", []):
            mid = d.get("id")
            if mid:
                r = await client.delete(f"{DIARY_SERVICE_URL}/api/diary/meals/{mid}", headers=headers)
                if r.status_code == 200:
                    applied_count += 1

        for wupd in parsed.get("workout_updates", []):
            wid = wupd.get("id")
            if not wid:
                continue
            r = await client.patch(
                f"{DIARY_SERVICE_URL}/api/diary/workouts/{wid}",
                headers=headers,
                json={
                    "title": wupd.get("title") or "Тренировка",
                    "category": wupd.get("category") or "general",
                    "duration_min": int(wupd.get("duration_min") or 30),
                    "burned_kcal": float(wupd.get("burned_kcal") or 0),
                    "metadata": wupd.get("metadata") or {},
                },
            )
            if r.status_code == 200:
                applied_count += 1

        for wd in parsed.get("workout_deletes", []):
            wid = wd.get("id")
            if wid:
                r = await client.delete(f"{DIARY_SERVICE_URL}/api/diary/workouts/{wid}", headers=headers)
                if r.status_code == 200:
                    applied_count += 1

        summary = _build_summary(parsed)
        parsed["applied"] = applied_count > 0
        parsed["summary"] = summary

        try:
            if applied_count > 0:
                await client.post(
                    f"{DIARY_SERVICE_URL}/api/diary/push/notify",
                    headers=headers,
                    json={
                        "title": "CaloriCheck · Готово",
                        "body": summary or "Запись добавлена в дневник",
                        "url": "/",
                        "tag": "caloricheck-voice",
                    },
                )
            else:
                await client.post(
                    f"{DIARY_SERVICE_URL}/api/diary/push/notify",
                    headers=headers,
                    json={
                        "title": "CaloriCheck · Нужно уточнение",
                        "body": parsed.get("assistant_note") or "Не удалось распознать продукты.",
                        "url": "/",
                        "tag": "caloricheck-voice",
                    },
                )
        except Exception as exc:
            logger.warning("Push notify failed: %s", exc)

    return parsed


async def _run_voice_job(
    job_id: str,
    audio_bytes: bytes,
    ext: str,
    timezone: str,
    weight_kg: float,
    user_id: str,
) -> None:
    try:
        logger.info("Job %s started (user=%s, bytes=%d, ext=%s)", job_id, user_id, len(audio_bytes), ext)
        transcript = await asyncio.to_thread(transcribe_audio_bytes, audio_bytes, ext)
        logger.info("Job %s transcript: %r", job_id, transcript)

        if not transcript:
            _jobs[job_id].update(
                status="clarify",
                detail="Речь не распознана. Попробуй сказать чуть громче и ближе к микрофону.",
            )
            return

        parsed = await run_nutrition_agent(
            text=transcript,
            timezone=timezone,
            weight_kg=weight_kg,
            user_id=user_id,
        )
        result = await _apply_to_diary_and_notify(parsed, user_id)
        logger.info(
            "Job %s finished: applied=%s summary=%r",
            job_id,
            result.get("applied"),
            result.get("summary"),
        )

        if result.get("applied"):
            _jobs[job_id].update(
                status="done",
                entry_date=result.get("entry_date"),
                summary=result.get("summary") or "Дневник обновлён",
                transcript=transcript,
                result=result,
            )
        else:
            _jobs[job_id].update(
                status="clarify",
                entry_date=result.get("entry_date"),
                detail=result.get("assistant_note") or f"Распознано: «{transcript}» — уточни продукты.",
                transcript=transcript,
                result=result,
            )
    except Exception as exc:
        logger.exception("Job %s failed", job_id)
        _jobs[job_id].update(
            status="error",
            detail=f"Ошибка на сервере: {exc}",
        )


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "ai-orchestrator",
        "llm_model": os.getenv("LLM_MODEL", "qwen3.5-35b-a3b"),
        "llm_base_url": os.getenv("LLM_BASE_URL", "http://host.docker.internal:1234/v1"),
    }


@app.post("/api/ai/parse-text")
async def parse_text(
    req: ParseTextRequest,
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="text is required")
    try:
        parsed = await run_nutrition_agent(
            text=req.text.strip(),
            timezone=req.timezone,
            weight_kg=req.weight_kg,
            user_id=x_user_id,
        )
        return await _apply_to_diary_and_notify(parsed, x_user_id)
    except Exception as e:
        logger.exception("parse-text failed")
        raise HTTPException(status_code=502, detail=f"AI orchestration failed: {e}")


@app.post("/api/ai/parse-voice")
async def parse_voice(
    audio: UploadFile = File(...),
    timezone: str = Form("Europe/Kyiv"),
    weight_kg: float = Form(75.0),
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="empty audio file")

    ext = ".webm"
    if audio.filename and "." in audio.filename:
        ext = "." + audio.filename.rsplit(".", 1)[-1].lower()

    _cleanup_old_jobs()
    job_id = str(uuid.uuid4())
    _jobs[job_id] = {
        "job_id": job_id,
        "user_id": x_user_id,
        "status": "processing",
        "created_ts": time.time(),
    }

    asyncio.create_task(_run_voice_job(job_id, data, ext, timezone, weight_kg, x_user_id))
    return JSONResponse(status_code=202, content={"job_id": job_id, "status": "processing"})


@app.get("/api/ai/jobs/{job_id}")
async def get_job_status(
    job_id: str,
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    job = _jobs.get(job_id)
    if not job or (job.get("user_id") and x_user_id and job["user_id"] != x_user_id):
        raise HTTPException(status_code=404, detail="job not found")
    return {k: v for k, v in job.items() if k not in ("user_id", "created_ts")}
