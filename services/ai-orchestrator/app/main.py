import asyncio
import json
import logging
import os
import time
import uuid
import httpx
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel

from app.agent import run_nutrition_agent
from app.pipeline import validate_transcript_layer1, verify_final_response_layer3
from app.stt import transcribe_audio_bytes
from app.telemetry import TraceRecorder, emit_log

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("caloricheck.ai")
DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082")
LLM_MODEL = os.getenv("LLM_MODEL", "qwen3.5-35b-a3b")

app = FastAPI(title="CaloriCheck AI Orchestrator")

# Shared keep-alive HTTP client for diary-service RPCs + concurrency guards for local CPU/GPU
_diary_client = httpx.AsyncClient(
    timeout=10.0,
    limits=httpx.Limits(max_connections=100, max_keepalive_connections=30, keepalive_expiry=60.0),
)
_stt_semaphore = asyncio.Semaphore(2)
_llm_semaphore = asyncio.Semaphore(3)

# In-memory job cache (mirrored to Postgres `ai_jobs` via diary-service for restart survival)
_jobs: dict[str, dict] = {}
_job_events: dict[str, asyncio.Event] = {}


def _notify_and_persist_job(job_id: str) -> None:
    ev = _job_events.get(job_id)
    if ev:
        ev.set()
    job = _jobs.get(job_id)
    if not job:
        return
    payload = {k: v for k, v in job.items() if k != "created_ts"}

    async def _push():
        try:
            await _diary_client.put(f"{DIARY_SERVICE_URL}/internal/jobs", json=payload, timeout=2.5)
        except Exception:
            pass

    try:
        asyncio.create_task(_push())
    except RuntimeError:
        pass


async def _load_job_with_fallback(job_id: str, x_user_id: str) -> dict | None:
    job = _jobs.get(job_id)
    if job:
        if not x_user_id or job.get("user_id") != x_user_id:
            return None
        return {k: v for k, v in job.items() if k not in ("user_id", "created_ts")}
    # Restart survival: load persisted job from Postgres via diary-service
    try:
        r = await _diary_client.get(f"{DIARY_SERVICE_URL}/internal/jobs/{job_id}", timeout=3.0)
        if r.status_code == 200:
            rec = r.json()
            if not x_user_id or rec.get("user_id") != x_user_id:
                return None
            return {k: v for k, v in rec.items() if k != "user_id"}
    except Exception:
        pass
    return None


class ParseTextRequest(BaseModel):
    text: str
    timezone: str = "Europe/Kyiv"
    weight_kg: float = 75.0


def _cleanup_old_jobs() -> None:
    cutoff = time.time() - 3600
    stale = [jid for jid, j in _jobs.items() if j.get("created_ts", 0) < cutoff]
    for jid in stale:
        _jobs.pop(jid, None)
        _job_events.pop(jid, None)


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
        title = d.get("title", "запись") if isinstance(d, dict) else "запись"
        parts.append(f"Удалено: {title}")
    for d in parsed.get("workout_deletes", []):
        title = d.get("title", "тренировка") if isinstance(d, dict) else "тренировка"
        parts.append(f"Удалено: {title}")
    return " · ".join(parts)


async def _apply_to_diary_and_notify(
    parsed: dict,
    user_id: str,
    trace: TraceRecorder | None = None,
) -> dict:
    if not user_id:
        logger.warning("No X-User-ID provided; skipping diary persistence")
        parsed["applied"] = False
        return parsed

    headers = {"X-User-ID": user_id}
    applied_count = 0
    actions_log: list[dict] = []
    entry_date = parsed.get("entry_date", "")
    transcript = parsed.get("transcript", "")
    t_apply = time.monotonic()

    client = _diary_client
    tasks = []

    async def _do_create_meal(meal: dict):
        m_date = str(meal.get("entry_date") or entry_date)
        r = await client.post(
            f"{DIARY_SERVICE_URL}/api/diary/meals",
            headers=headers,
            json={
                "entry_date": m_date,
                "meal_type": meal.get("meal_type") or "meal",
                "title": meal.get("title") or "",
                "items": meal.get("items") or [],
                "raw_transcript": transcript,
            },
        )
        ok = r.status_code in (200, 201)
        if not ok:
            logger.error("Failed to create meal: %s %s", r.status_code, r.text)
        return ok, {"action": "create_meal", "date": m_date, "title": meal.get("title"), "status": r.status_code}

    async def _do_create_workout(wk: dict):
        w_date = str(wk.get("entry_date") or entry_date)
        r = await client.post(
            f"{DIARY_SERVICE_URL}/api/diary/workouts",
            headers=headers,
            json={
                "entry_date": w_date,
                "title": wk.get("title") or "Тренировка",
                "category": wk.get("category") or "general",
                "duration_min": int(wk.get("duration_min") or 30),
                "burned_kcal": float(wk.get("burned_kcal") or 0),
                "metadata": wk.get("metadata") or {},
                "raw_transcript": transcript,
            },
        )
        ok = r.status_code in (200, 201)
        if not ok:
            logger.error("Failed to create workout: %s %s", r.status_code, r.text)
        return ok, {"action": "create_workout", "date": w_date, "title": wk.get("title"), "status": r.status_code}

    async def _do_update_meal(upd: dict):
        mid = upd.get("id")
        r = await client.patch(
            f"{DIARY_SERVICE_URL}/api/diary/meals/{mid}",
            headers=headers,
            json={
                "meal_type": upd.get("meal_type") or "meal",
                "title": upd.get("title") or "",
                "items": upd.get("items") or [],
            },
        )
        return r.status_code == 200, {"action": "update_meal", "id": mid, "status": r.status_code}

    async def _do_delete_meal(mid: str):
        r = await client.delete(f"{DIARY_SERVICE_URL}/api/diary/meals/{mid}", headers=headers)
        if r.status_code == 404:
            r = await client.delete(f"{DIARY_SERVICE_URL}/api/diary/workouts/{mid}", headers=headers)
            return r.status_code == 200, {"action": "delete_workout_fallback", "id": mid, "status": r.status_code}
        return r.status_code == 200, {"action": "delete_meal", "id": mid, "status": r.status_code}

    async def _do_update_workout(wupd: dict):
        wid = wupd.get("id")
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
        return r.status_code == 200, {"action": "update_workout", "id": wid, "status": r.status_code}

    async def _do_delete_workout(wid: str):
        r = await client.delete(f"{DIARY_SERVICE_URL}/api/diary/workouts/{wid}", headers=headers)
        return r.status_code == 200, {"action": "delete_workout", "id": wid, "status": r.status_code}

    for meal in parsed.get("meals", []):
        if meal.get("items"):
            tasks.append(_do_create_meal(meal))
    for wk in parsed.get("workouts", []):
        tasks.append(_do_create_workout(wk))
    for upd in parsed.get("meal_updates", []):
        if upd.get("id"):
            tasks.append(_do_update_meal(upd))
    for d in parsed.get("meal_deletes", []):
        mid = d.get("id") if isinstance(d, dict) else (d if isinstance(d, str) else "")
        if mid:
            tasks.append(_do_delete_meal(mid))
    for wupd in parsed.get("workout_updates", []):
        if wupd.get("id"):
            tasks.append(_do_update_workout(wupd))
    for wd in parsed.get("workout_deletes", []):
        wid = wd.get("id") if isinstance(wd, dict) else (wd if isinstance(wd, str) else "")
        if wid:
            tasks.append(_do_delete_workout(wid))

    if tasks:
        results = await asyncio.gather(*tasks, return_exceptions=True)
        for item in results:
            if isinstance(item, Exception):
                logger.error("Diary write RPC failed: %s", item)
                continue
            ok, meta = item
            actions_log.append(meta)
            if ok:
                applied_count += 1

    summary = _build_summary(parsed)
    parsed["applied"] = applied_count > 0
    parsed["summary"] = summary

    if trace:
        await trace.add_step(
            "diary_apply",
            "Запись в дневник (diary-service)",
            status="ok" if applied_count > 0 else "warn",
            duration_ms=int((time.monotonic() - t_apply) * 1000),
            input_payload={"entry_date": entry_date, "operations": len(actions_log)},
            output_payload={"applied_count": applied_count, "summary": summary, "actions": actions_log},
        )

    t_push = time.monotonic()
    try:
        push_payload = (
            {
                "title": "CaloriCheck · Готово",
                "body": summary or "Запись добавлена в дневник",
                "url": "/",
                "tag": "caloricheck-voice",
            }
            if applied_count > 0
            else {
                "title": "CaloriCheck · Нужно уточнение",
                "body": parsed.get("assistant_note") or "Не удалось распознать продукты.",
                "url": "/",
                "tag": "caloricheck-voice",
            }
        )
        pr = await client.post(
            f"{DIARY_SERVICE_URL}/api/diary/push/notify",
            headers=headers,
            json=push_payload,
        )
        if trace:
            await trace.add_step(
                "web_push",
                "Отправка Web Push",
                status="ok" if pr.status_code < 400 else "error",
                duration_ms=int((time.monotonic() - t_push) * 1000),
                input_payload=push_payload,
                output_payload={"http_status": pr.status_code},
            )
    except Exception as exc:
        logger.warning("Push notify failed: %s", exc)
        if trace:
            await trace.add_step(
                "web_push",
                "Отправка Web Push",
                status="error",
                duration_ms=int((time.monotonic() - t_push) * 1000),
                error_text=str(exc),
            )

    return parsed


def _set_job_progress(
    job_id: str,
    progress: int,
    stage_label: str,
    step_current: int,
    step_total: int = 6,
    next_cap: int | None = None,
) -> None:
    job = _jobs.get(job_id)
    if not job:
        return
    prev = int(job.get("progress") or 0)
    clamped = max(prev, min(100, int(progress)))
    job.update(
        progress=clamped,
        next_cap=next_cap if next_cap is not None else min(99, clamped + 8),
        stage_label=stage_label,
        step_current=step_current,
        step_total=step_total,
    )
    _notify_and_persist_job(job_id)


async def _run_voice_job(
    job_id: str,
    audio_bytes: bytes,
    ext: str,
    timezone: str,
    weight_kg: float,
    user_id: str,
    username: str,
) -> None:
    trace = TraceRecorder(job_id=job_id, user_id=user_id, username=username, model=LLM_MODEL)
    await trace.start()
    await trace.add_step(
        "audio_received",
        "Получено голосовое сообщение",
        input_payload={"bytes": len(audio_bytes), "format": ext, "timezone": timezone, "weight_kg": weight_kg},
    )

    try:
        logger.info("Job %s started (user=%s, bytes=%d, ext=%s)", job_id, user_id, len(audio_bytes), ext)
        _set_job_progress(job_id, 14, "Распознаю речь…", 2, 6, next_cap=24)
        t_stt = time.monotonic()
        async with _stt_semaphore:
            transcript = await asyncio.to_thread(transcribe_audio_bytes, audio_bytes, ext)
        stt_ms = int((time.monotonic() - t_stt) * 1000)
        logger.info("Job %s transcript: %r", job_id, transcript)

        await trace.add_step(
            "stt_whisper",
            "Расшифровка речи (faster-whisper)",
            status="ok" if transcript else "warn",
            duration_ms=stt_ms,
            input_payload={"model": os.getenv("WHISPER_MODEL", "small"), "bytes": len(audio_bytes)},
            output_payload={"transcript": transcript},
        )
        if transcript:
            await trace.update_transcript(transcript)

        if not transcript:
            msg = "Речь не распознана. Попробуй сказать чуть громче и ближе к микрофону."
            _jobs[job_id].update(status="clarify", detail=msg, progress=100)
            _notify_and_persist_job(job_id)
            await trace.finish("clarify", result_summary={"detail": msg})
            await emit_log("warn", "Empty Whisper transcript", path="/api/ai/parse-voice", user_id=user_id, trace_id=trace.trace_id)
            return

        # Layer 1: Validate & normalize Whisper transcript
        _set_job_progress(job_id, 26, "Уточняю текст…", 3, 6, next_cap=40)
        l1 = await validate_transcript_layer1(transcript, trace=trace)
        if not l1.get("is_valid", True):
            msg = l1.get("reason") or f"Не удалось понять запрос: «{transcript}»"
            _jobs[job_id].update(status="clarify", detail=msg, transcript=transcript, progress=100)
            _notify_and_persist_job(job_id)
            await trace.finish("clarify", transcript=transcript, result_summary={"detail": msg})
            await emit_log("warn", f"Layer 1 rejected transcript: {msg}", path="/api/ai/parse-voice", user_id=user_id, trace_id=trace.trace_id)
            return

        normalized_text = l1.get("normalized_text") or transcript
        if normalized_text != transcript:
            await trace.update_transcript(normalized_text)

        # Layer 2: Main LangGraph + MCP nutrition/workout agent (guarded by concurrency semaphore)
        _set_job_progress(job_id, 42, "Ищу продукты и КБЖУ…", 4, 6, next_cap=78)
        async with _llm_semaphore:
            draft = await run_nutrition_agent(
                text=normalized_text,
                timezone=timezone,
                weight_kg=weight_kg,
                user_id=user_id,
                trace=trace,
                on_progress=lambda pct, lbl: _set_job_progress(job_id, pct, lbl, 4, 6, next_cap=79),
            )

            # Layer 3: Final verification & auto-correction before persistence
            _set_job_progress(job_id, 81, "Проверяю расчёты…", 5, 6, next_cap=93)
            parsed = await verify_final_response_layer3(
                normalized_text=normalized_text,
                raw_transcript=transcript,
                draft=draft,
                trace=trace,
            )

        _set_job_progress(job_id, 95, "Сохраняю в дневник…", 6, 6, next_cap=99)
        result = await _apply_to_diary_and_notify(parsed, user_id, trace=trace)
        logger.info(
            "Job %s finished: applied=%s summary=%r",
            job_id,
            result.get("applied"),
            result.get("summary"),
        )

        if result.get("applied"):
            _jobs[job_id].update(
                status="done",
                progress=100,
                stage_label="Готово",
                step_current=6,
                step_total=6,
                entry_date=result.get("entry_date"),
                entry_dates=result.get("entry_dates") or ([result["entry_date"]] if result.get("entry_date") else []),
                summary=result.get("summary") or "Дневник обновлён",
                transcript=transcript,
                result=result,
            )
            _notify_and_persist_job(job_id)
            await trace.finish(
                "done",
                transcript=transcript,
                result_summary={"entry_date": result.get("entry_date"), "summary": result.get("summary")},
            )
            await emit_log(
                "info",
                f"Voice job done: {result.get('summary')}",
                method="POST",
                path="/api/ai/parse-voice",
                status_code=200,
                user_id=user_id,
                trace_id=trace.trace_id,
            )
        else:
            detail = result.get("assistant_note") or f"Распознано: «{transcript}» — уточни продукты."
            _jobs[job_id].update(
                status="clarify",
                progress=100,
                entry_date=result.get("entry_date"),
                detail=detail,
                transcript=transcript,
                result=result,
            )
            _notify_and_persist_job(job_id)
            await trace.finish("clarify", transcript=transcript, result_summary={"detail": detail})
            await emit_log("warn", f"Voice job needs clarification: {detail}", path="/api/ai/parse-voice", user_id=user_id, trace_id=trace.trace_id)
    except Exception as exc:
        logger.exception("Job %s failed", job_id)
        _jobs[job_id].update(status="error", progress=100, detail=f"Ошибка на сервере: {exc}")
        _notify_and_persist_job(job_id)
        await trace.finish("error", error_text=str(exc))
        await emit_log("error", f"Voice job failed: {exc}", path="/api/ai/parse-voice", status_code=500, user_id=user_id, trace_id=trace.trace_id)


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "ai-orchestrator",
        "llm_model": LLM_MODEL,
        "llm_base_url": os.getenv("LLM_BASE_URL", "http://host.docker.internal:1234/v1"),
    }


@app.post("/api/ai/parse-text")
async def parse_text(
    req: ParseTextRequest,
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="text is required")
    job_id = str(uuid.uuid4())
    trace = TraceRecorder(
        job_id=job_id,
        user_id=x_user_id,
        username=x_username,
        model=LLM_MODEL,
        transcript=req.text.strip(),
    )
    await trace.start()
    try:
        raw_text = req.text.strip()
        l1 = await validate_transcript_layer1(raw_text, trace=trace)
        if not l1.get("is_valid", True):
            msg = l1.get("reason") or "Запрос не содержит данных о еде или тренировках."
            await trace.finish("clarify", transcript=raw_text, result_summary={"detail": msg})
            return {"applied": False, "transcript": raw_text, "assistant_note": msg}

        normalized_text = l1.get("normalized_text") or raw_text
        if normalized_text != raw_text:
            await trace.update_transcript(normalized_text)

        draft = await run_nutrition_agent(
            text=normalized_text,
            timezone=req.timezone,
            weight_kg=req.weight_kg,
            user_id=x_user_id,
            trace=trace,
        )
        parsed = await verify_final_response_layer3(
            normalized_text=normalized_text,
            raw_transcript=raw_text,
            draft=draft,
            trace=trace,
        )
        res = await _apply_to_diary_and_notify(parsed, x_user_id, trace=trace)
        await trace.finish(
            "done" if res.get("applied") else "clarify",
            transcript=normalized_text,
            result_summary={"entry_date": res.get("entry_date"), "summary": res.get("summary")},
        )
        return res
    except Exception as e:
        logger.exception("parse-text failed")
        await trace.finish("error", error_text=str(e))
        await emit_log("error", f"parse-text failed: {e}", method="POST", path="/api/ai/parse-text", status_code=502, user_id=x_user_id, trace_id=trace.trace_id)
        raise HTTPException(status_code=502, detail=f"AI orchestration failed: {e}")


@app.post("/api/ai/parse-voice")
async def parse_voice(
    audio: UploadFile = File(...),
    timezone: str = Form("Europe/Kyiv"),
    weight_kg: float = Form(75.0),
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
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
        "progress": 8,
        "next_cap": 16,
        "stage_label": "Загружаю аудио…",
        "step_current": 1,
        "step_total": 6,
        "created_ts": time.time(),
    }
    _job_events[job_id] = asyncio.Event()
    _notify_and_persist_job(job_id)

    asyncio.create_task(_run_voice_job(job_id, data, ext, timezone, weight_kg, x_user_id, x_username))
    return JSONResponse(
        status_code=202,
        content={
            "job_id": job_id,
            "status": "processing",
            "progress": 8,
            "next_cap": 16,
            "stage_label": "Загружаю аудио…",
            "step_current": 1,
            "step_total": 6,
        },
    )


@app.get("/api/ai/jobs/{job_id}")
async def get_job_status(
    job_id: str,
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    data = await _load_job_with_fallback(job_id, x_user_id)
    if not data:
        raise HTTPException(status_code=404, detail="job not found")
    return data


@app.get("/api/ai/jobs/{job_id}/stream")
async def stream_job_progress(
    job_id: str,
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    initial = await _load_job_with_fallback(job_id, x_user_id)
    if not initial:
        raise HTTPException(status_code=404, detail="job not found")

    async def event_gen():
        yield f"data: {json.dumps(initial, ensure_ascii=False)}\n\n"
        if initial.get("status") != "processing":
            return

        ev = _job_events.get(job_id)
        deadline = time.monotonic() + 180.0
        while time.monotonic() < deadline:
            if ev is not None:
                ev.clear()
                try:
                    await asyncio.wait_for(ev.wait(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
            else:
                await asyncio.sleep(1.5)

            snap = await _load_job_with_fallback(job_id, x_user_id)
            if not snap:
                return
            yield f"data: {json.dumps(snap, ensure_ascii=False)}\n\n"
            if snap.get("status") != "processing":
                return

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
