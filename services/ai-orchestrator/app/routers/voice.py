import asyncio
import logging
import os
import time
import uuid

from fastapi import APIRouter, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from app.agent import run_nutrition_agent
from app.agents.voice.applier import apply_to_diary_and_notify
from app.core.access import ensure_user_llm_access, record_security_strike
from app.core.config import LLM_MODEL
from app.core.runtime import llm_semaphore, stt_semaphore
from app.jobs.manager import job_manager
from app.pipeline import validate_transcript_layer1, verify_final_response_layer3
from app.security import MAX_AUDIO_BYTES, NEUTRAL_REJECTION_MESSAGE, format_temp_ban_message
from app.stt import transcribe_audio_bytes
from app.telemetry import TraceRecorder
from app.tts import DEFAULT_VOICE, normalize_voice_id, synthesize_speech_mp3

logger = logging.getLogger("caloricheck.router.voice")
router = APIRouter(prefix="/api/ai", tags=["voice"])


class ParseTextRequest(BaseModel):
    text: str
    timezone: str = "Europe/Kyiv"
    weight_kg: float = 75.0


class TTSRequest(BaseModel):
    text: str
    voice: str = DEFAULT_VOICE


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
        job_manager.set_progress(job_id, 18, "Распознаю речь…", 1, 4, next_cap=32)
        t_stt = time.monotonic()
        async with stt_semaphore:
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
            job_manager.finish(job_id, status="clarify", detail=msg, progress=100)
            await trace.finish("clarify", result_summary={"detail": msg})
            return

        job_manager.set_progress(job_id, 34, "Анализирую состав…", 2, 4, next_cap=52)
        l1 = await validate_transcript_layer1(transcript, trace=trace)
        if not l1.get("is_valid", True):
            msg = l1.get("reason") or NEUTRAL_REJECTION_MESSAGE
            summary_meta: dict = {"detail": msg}
            if l1.get("is_abuse"):
                strike_res = await record_security_strike(
                    user_id=user_id,
                    username=username,
                    event_type=l1.get("abuse_type") or "jailbreak",
                    detail=l1.get("abuse_detail") or "voice_abuse",
                    input_snippet=transcript,
                    trace=trace,
                )
                summary_meta["security_blocked"] = True
                if strike_res.get("banned"):
                    msg = format_temp_ban_message(strike_res.get("banned_until"))
                    summary_meta["detail"] = msg
                    summary_meta["temp_banned"] = True
                    summary_meta["banned_until"] = strike_res.get("banned_until")
            job_manager.finish(job_id, status="clarify", detail=msg, transcript=transcript, progress=100)
            await trace.finish("clarify", transcript=transcript, result_summary=summary_meta)
            return

        normalized_text = l1.get("normalized_text") or transcript
        if normalized_text != transcript:
            await trace.update_transcript(normalized_text)

        def _on_agent_progress(pct: int, lbl: str) -> None:
            step = 2 if pct < 55 else 3
            cap = 55 if step == 2 else 86
            job_manager.set_progress(job_id, pct, lbl, step, 4, next_cap=cap)

        job_manager.set_progress(job_id, 42, "Анализирую состав…", 2, 4, next_cap=58)
        async with llm_semaphore:
            draft = await run_nutrition_agent(
                text=normalized_text,
                timezone=timezone,
                weight_kg=weight_kg,
                user_id=user_id,
                trace=trace,
                on_progress=_on_agent_progress,
            )

            job_manager.set_progress(job_id, 84, "Проверяю расчёты…", 3, 4, next_cap=90)
            parsed = await verify_final_response_layer3(
                normalized_text=normalized_text,
                raw_transcript=transcript,
                draft=draft,
                trace=trace,
            )

        job_manager.set_progress(job_id, 91, "Сохраняю в дневник…", 4, 4, next_cap=99)
        result = await apply_to_diary_and_notify(parsed, user_id, trace=trace)
        logger.info("Job %s finished: applied=%s summary=%r", job_id, result.get("applied"), result.get("summary"))

        if result.get("applied"):
            job_manager.finish(
                job_id,
                status="done",
                progress=100,
                stage_label="Готово",
                step_current=4,
                step_total=4,
                entry_date=result.get("entry_date"),
                entry_dates=result.get("entry_dates") or ([result["entry_date"]] if result.get("entry_date") else []),
                summary=result.get("summary") or "Дневник обновлён",
                transcript=transcript,
                result=result,
            )
            await trace.finish(
                "done",
                transcript=transcript,
                result_summary={"entry_date": result.get("entry_date"), "summary": result.get("summary")},
            )
        else:
            detail = result.get("assistant_note") or f"Распознано: «{transcript}» — уточни продукты."
            job_manager.finish(
                job_id,
                status="clarify",
                progress=100,
                entry_date=result.get("entry_date"),
                detail=detail,
                transcript=transcript,
                result=result,
            )
            await trace.finish("clarify", transcript=transcript, result_summary={"detail": detail})
    except Exception as exc:
        logger.exception("Job %s failed", job_id)
        job_manager.finish(job_id, status="error", progress=100, detail=f"Ошибка на сервере: {exc}")
        await trace.finish("error", error_text=str(exc))


@router.post("/parse-text")
async def parse_text(
    req: ParseTextRequest,
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    await ensure_user_llm_access(x_user_id, x_username, "/api/ai/parse-text")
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
            msg = l1.get("reason") or NEUTRAL_REJECTION_MESSAGE
            summary_meta: dict = {"detail": msg}
            if l1.get("is_abuse"):
                strike_res = await record_security_strike(
                    user_id=x_user_id,
                    username=x_username,
                    event_type=l1.get("abuse_type") or "jailbreak",
                    detail=l1.get("abuse_detail") or "text_abuse",
                    input_snippet=raw_text,
                    trace=trace,
                )
                summary_meta["security_blocked"] = True
                if strike_res.get("banned"):
                    msg = format_temp_ban_message(strike_res.get("banned_until"))
                    summary_meta["detail"] = msg
                    summary_meta["temp_banned"] = True
                    summary_meta["banned_until"] = strike_res.get("banned_until")
            await trace.finish("clarify", transcript=raw_text[:500], result_summary=summary_meta)
            return {"applied": False, "transcript": raw_text[:500], "assistant_note": msg}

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
        res = await apply_to_diary_and_notify(parsed, x_user_id, trace=trace)
        await trace.finish(
            "done" if res.get("applied") else "clarify",
            transcript=normalized_text,
            result_summary={"entry_date": res.get("entry_date"), "summary": res.get("summary")},
        )
        return res
    except Exception as e:
        logger.exception("parse-text failed")
        await trace.finish("error", error_text=str(e))
        raise HTTPException(status_code=502, detail=f"AI orchestration failed: {e}")


@router.post("/parse-voice")
async def parse_voice(
    audio: UploadFile = File(...),
    timezone: str = Form("Europe/Kyiv"),
    weight_kg: float = Form(75.0),
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    await ensure_user_llm_access(x_user_id, x_username, "/api/ai/parse-voice")
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="empty audio file")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Аудиофайл слишком большой.")

    ext = ".webm"
    if audio.filename and "." in audio.filename:
        ext = "." + audio.filename.rsplit(".", 1)[-1].lower()

    rec = job_manager.create(
        user_id=x_user_id,
        job_type="voice",
        progress=12,
        next_cap=28,
        stage_label="Распознаю речь…",
        step_current=1,
        step_total=4,
    )

    asyncio.create_task(_run_voice_job(rec["job_id"], data, ext, timezone, weight_kg, x_user_id, x_username))
    return JSONResponse(
        status_code=202,
        content={
            "job_id": rec["job_id"],
            "job_type": "voice",
            "status": "processing",
            "progress": 12,
            "next_cap": 28,
            "stage_label": "Распознаю речь…",
            "step_current": 1,
            "step_total": 4,
            "created_at_ms": rec["created_at_ms"],
        },
    )


@router.post("/tts")
async def synthesize_tts(
    req: TTSRequest,
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    if not x_user_id:
        raise HTTPException(status_code=401, detail="missing user context")
    voice_id = normalize_voice_id(req.voice)
    audio_bytes = await synthesize_speech_mp3(req.text, voice_id)
    if not audio_bytes:
        raise HTTPException(status_code=502, detail="Не удалось озвучить текст")
    return Response(content=audio_bytes, media_type="audio/mpeg")
