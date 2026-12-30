import asyncio
import base64
import json
import logging
import time

from fastapi import APIRouter, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.agents.coach.engine import run_coach_turn, stream_coach_turn
from app.agents.coach.memory import (
    append_coach_message,
    fetch_coach_context,
    post_turn_housekeeping,
)
from app.core.access import ensure_user_llm_access
from app.core.runtime import llm_semaphore, stt_semaphore
from app.security import MAX_AUDIO_BYTES
from app.stt import transcribe_audio_bytes
from app.tts import DEFAULT_VOICE, normalize_voice_id, synthesize_speech_mp3

logger = logging.getLogger("caloricheck.router.coach")
router = APIRouter(prefix="/api/ai/coach", tags=["coach"])


def _sse_event(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


class CoachTextChatReq(BaseModel):
    conversation_id: str
    message: str
    timezone: str = "Europe/Kyiv"


@router.post("/voice")
async def coach_voice_turn(
    audio: UploadFile = File(...),
    timezone: str = Form("Europe/Kyiv"),
    voice: str = Form(DEFAULT_VOICE),
    history: str = Form("[]"),
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    await ensure_user_llm_access(x_user_id, x_username, "/api/ai/coach/voice", require_pro=True)
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="empty audio file")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Аудиофайл слишком большой.")

    ext = ".webm"
    if audio.filename and "." in audio.filename:
        ext = "." + audio.filename.rsplit(".", 1)[-1].lower()
    voice_id = normalize_voice_id(voice)

    try:
        parsed_history = json.loads(history)
        if not isinstance(parsed_history, list):
            parsed_history = []
    except Exception:
        parsed_history = []

    async with stt_semaphore:
        transcript = await asyncio.to_thread(transcribe_audio_bytes, data, ext)

    transcript = (transcript or "").strip()
    if not transcript:
        fallback_reply = "Я тебя не расслышал. Попробуй сказать ещё раз чуть поближе к микрофону."
        mp3 = await synthesize_speech_mp3(fallback_reply, voice_id)
        return {
            "transcript": "",
            "reply": fallback_reply,
            "voice": voice_id,
            "audio_base64": base64.b64encode(mp3).decode("ascii") if mp3 else None,
            "audio_mime": "audio/mpeg",
            "actions": [],
            "mutated_dates": [],
            "profile_updated": False,
            "report_created": False,
        }

    async with llm_semaphore:
        coach_res = await run_coach_turn(
            user_message=transcript,
            user_id=x_user_id,
            timezone=timezone,
            history=parsed_history,
        )

    reply_text = coach_res["reply"]
    mp3 = await synthesize_speech_mp3(reply_text, voice_id)

    return {
        "transcript": transcript,
        "reply": reply_text,
        "voice": voice_id,
        "audio_base64": base64.b64encode(mp3).decode("ascii") if mp3 else None,
        "audio_mime": "audio/mpeg",
        "actions": coach_res.get("actions", []),
        "mutated_dates": coach_res.get("mutated_dates", []),
        "profile_updated": bool(coach_res.get("profile_updated", False)),
        "report_created": bool(coach_res.get("report_created", False)),
    }


@router.post("/chat/text")
async def coach_chat_text(
    req: CoachTextChatReq,
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    await ensure_user_llm_access(x_user_id, x_username, "/api/ai/coach/chat/text", require_pro=True)
    user_text = req.message.strip()
    if not user_text:
        raise HTTPException(status_code=400, detail="Пустое сообщение")

    ctx = await fetch_coach_context(req.conversation_id, x_user_id)
    history = ctx.get("messages") or []
    rolling_summary = ctx.get("rolling_summary") or ""
    cur_title = ctx.get("title") or ""
    total_messages = int(ctx.get("total_messages") or 0)

    user_msg = await append_coach_message(
        req.conversation_id,
        {
            "user_id": x_user_id,
            "role": "user",
            "input_mode": "text",
            "output_mode": "text",
            "content": user_text,
        },
    )

    async def event_stream():
        t0 = time.monotonic()
        if user_msg:
            yield _sse_event("user_message", user_msg)
        final_res: dict = {}
        try:
            async with llm_semaphore:
                async for ev in stream_coach_turn(
                    user_message=user_text,
                    user_id=x_user_id,
                    timezone=req.timezone,
                    history=history,
                    rolling_summary=rolling_summary,
                    output_mode="text",
                ):
                    if ev["type"] == "token":
                        yield _sse_event("token", {"delta": ev["delta"]})
                    elif ev["type"] == "status":
                        yield _sse_event("status", {"label": ev["label"]})
                    elif ev["type"] == "result":
                        final_res = ev
        except Exception as exc:
            logger.exception("coach text stream error: %s", exc)
            yield _sse_event("error", {"error": "Не удалось получить ответ от Коуча"})
            return

        reply_text = final_res.get("reply", "")
        actions = final_res.get("actions", [])
        asst_msg = await append_coach_message(
            req.conversation_id,
            {
                "user_id": x_user_id,
                "role": "assistant",
                "input_mode": "text",
                "output_mode": "text",
                "content": reply_text,
                "actions": actions,
            },
        )
        total_ms = int((time.monotonic() - t0) * 1000)
        logger.info("coach[text] user=%s llm_ttft=%dms total=%dms", x_username or x_user_id, final_res.get("llm_ttft_ms", 0), total_ms)
        asyncio.create_task(
            post_turn_housekeeping(
                req.conversation_id, cur_title, rolling_summary, total_messages + 2, history, user_text, reply_text
            )
        )
        yield _sse_event(
            "done",
            {
                "message": asst_msg,
                "reply": reply_text,
                "actions": actions,
                "mutated_dates": final_res.get("mutated_dates", []),
                "profile_updated": bool(final_res.get("profile_updated", False)),
                "report_created": bool(final_res.get("report_created", False)),
                "timings": {"llm_ttft_ms": final_res.get("llm_ttft_ms", 0), "total_ms": total_ms},
            },
        )

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


@router.post("/chat/voice-note")
async def coach_chat_voice_note(
    audio: UploadFile = File(...),
    conversation_id: str = Form(...),
    timezone: str = Form("Europe/Kyiv"),
    duration_ms: int = Form(0),
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    await ensure_user_llm_access(x_user_id, x_username, "/api/ai/coach/chat/voice-note", require_pro=True)
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="Пустой аудиофайл")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Аудиофайл слишком большой.")

    ctx = await fetch_coach_context(conversation_id, x_user_id)
    history = ctx.get("messages") or []
    rolling_summary = ctx.get("rolling_summary") or ""
    cur_title = ctx.get("title") or ""
    total_messages = int(ctx.get("total_messages") or 0)

    ext = ".webm"
    if audio.filename and "." in audio.filename:
        ext = "." + audio.filename.rsplit(".", 1)[-1].lower()
    mime = audio.content_type or ("audio/mp4" if ext in (".mp4", ".m4a") else "audio/webm")

    t0 = time.monotonic()
    async with stt_semaphore:
        transcript = await asyncio.to_thread(transcribe_audio_bytes, data, ext)
    stt_ms = int((time.monotonic() - t0) * 1000)
    transcript = (transcript or "").strip()

    user_msg = await append_coach_message(
        conversation_id,
        {
            "user_id": x_user_id,
            "role": "user",
            "input_mode": "voice_note",
            "output_mode": "text",
            "content": transcript or "[неразборчивое голосовое сообщение]",
            "audio_base64": base64.b64encode(data).decode("ascii"),
            "audio_mime": mime,
            "duration_ms": max(0, int(duration_ms)),
        },
    )

    async def event_stream():
        if user_msg:
            yield _sse_event("user_message", user_msg)

        if not transcript:
            fallback = "Не удалось расслышать голосовое сообщение. Попробуй записать ещё раз чуть чётче."
            asst_msg = await append_coach_message(
                conversation_id,
                {"user_id": x_user_id, "role": "assistant", "input_mode": "voice_note", "output_mode": "text", "content": fallback},
            )
            yield _sse_event("token", {"delta": fallback})
            yield _sse_event("done", {"message": asst_msg, "reply": fallback, "actions": [], "mutated_dates": [], "profile_updated": False, "report_created": False})
            return

        final_res: dict = {}
        try:
            async with llm_semaphore:
                async for ev in stream_coach_turn(
                    user_message=transcript,
                    user_id=x_user_id,
                    timezone=timezone,
                    history=history,
                    rolling_summary=rolling_summary,
                    output_mode="text",
                ):
                    if ev["type"] == "token":
                        yield _sse_event("token", {"delta": ev["delta"]})
                    elif ev["type"] == "status":
                        yield _sse_event("status", {"label": ev["label"]})
                    elif ev["type"] == "result":
                        final_res = ev
        except Exception as exc:
            logger.exception("coach voice-note stream error: %s", exc)
            yield _sse_event("error", {"error": "Не удалось получить ответ от Коуча"})
            return

        reply_text = final_res.get("reply", "")
        actions = final_res.get("actions", [])
        asst_msg = await append_coach_message(
            conversation_id,
            {"user_id": x_user_id, "role": "assistant", "input_mode": "voice_note", "output_mode": "text", "content": reply_text, "actions": actions},
        )
        total_ms = int((time.monotonic() - t0) * 1000)
        logger.info("coach[voice_note] user=%s stt=%dms llm_ttft=%dms total=%dms", x_username or x_user_id, stt_ms, final_res.get("llm_ttft_ms", 0), total_ms)
        asyncio.create_task(
            post_turn_housekeeping(
                conversation_id, cur_title, rolling_summary, total_messages + 2, history, transcript, reply_text
            )
        )
        yield _sse_event(
            "done",
            {
                "message": asst_msg,
                "reply": reply_text,
                "actions": actions,
                "mutated_dates": final_res.get("mutated_dates", []),
                "profile_updated": bool(final_res.get("profile_updated", False)),
                "report_created": bool(final_res.get("report_created", False)),
                "timings": {"stt_ms": stt_ms, "llm_ttft_ms": final_res.get("llm_ttft_ms", 0), "total_ms": total_ms},
            },
        )

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


@router.post("/chat/voice-live")
async def coach_chat_voice_live(
    audio: UploadFile = File(...),
    conversation_id: str = Form(...),
    timezone: str = Form("Europe/Kyiv"),
    voice: str = Form(DEFAULT_VOICE),
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    await ensure_user_llm_access(x_user_id, x_username, "/api/ai/coach/chat/voice-live", require_pro=True)
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="Пустой аудиофайл")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Аудиофайл слишком большой.")

    ctx = await fetch_coach_context(conversation_id, x_user_id)
    history = ctx.get("messages") or []
    rolling_summary = ctx.get("rolling_summary") or ""
    cur_title = ctx.get("title") or ""
    total_messages = int(ctx.get("total_messages") or 0)

    ext = ".webm"
    if audio.filename and "." in audio.filename:
        ext = "." + audio.filename.rsplit(".", 1)[-1].lower()
    voice_id = normalize_voice_id(voice)

    t0 = time.monotonic()
    async with stt_semaphore:
        transcript = await asyncio.to_thread(transcribe_audio_bytes, data, ext)
    stt_ms = int((time.monotonic() - t0) * 1000)
    transcript = (transcript or "").strip()

    async def event_stream():
        if not transcript:
            fallback = "Я тебя не расслышал. Попробуй сказать ещё раз чуть поближе к микрофону."
            mp3 = await synthesize_speech_mp3(fallback, voice_id)
            yield _sse_event("transcript", {"text": ""})
            yield _sse_event("token", {"delta": fallback})
            if mp3:
                yield _sse_event("audio_chunk", {"index": 0, "audio_base64": base64.b64encode(mp3).decode("ascii"), "audio_mime": "audio/mpeg"})
            yield _sse_event("done", {"reply": fallback, "actions": [], "mutated_dates": [], "profile_updated": False, "report_created": False})
            return

        yield _sse_event("transcript", {"text": transcript})
        user_msg = await append_coach_message(
            conversation_id,
            {"user_id": x_user_id, "role": "user", "input_mode": "voice_live", "output_mode": "voice_live", "content": transcript},
        )
        if user_msg:
            yield _sse_event("user_message", user_msg)

        tts_tasks: list[tuple[int, asyncio.Task]] = []
        tts_emitted_idx = 0
        tts_ttfa_ms: int | None = None
        final_res: dict = {}

        try:
            async with llm_semaphore:
                async for ev in stream_coach_turn(
                    user_message=transcript,
                    user_id=x_user_id,
                    timezone=timezone,
                    history=history,
                    rolling_summary=rolling_summary,
                    output_mode="voice_live",
                ):
                    if ev["type"] == "token":
                        yield _sse_event("token", {"delta": ev["delta"]})
                    elif ev["type"] == "status":
                        yield _sse_event("status", {"label": ev["label"]})
                    elif ev["type"] == "sentence":
                        idx = len(tts_tasks)
                        tts_tasks.append((idx, asyncio.create_task(synthesize_speech_mp3(ev["text"], voice_id))))
                    elif ev["type"] == "result":
                        final_res = ev

                    while tts_emitted_idx < len(tts_tasks) and tts_tasks[tts_emitted_idx][1].done():
                        idx, task = tts_tasks[tts_emitted_idx]
                        tts_emitted_idx += 1
                        mp3 = task.result()
                        if mp3:
                            if tts_ttfa_ms is None:
                                tts_ttfa_ms = int((time.monotonic() - t0) * 1000)
                            yield _sse_event("audio_chunk", {"index": idx, "audio_base64": base64.b64encode(mp3).decode("ascii"), "audio_mime": "audio/mpeg"})
        except Exception as exc:
            for _, t in tts_tasks:
                t.cancel()
            logger.exception("coach voice-live stream error: %s", exc)
            yield _sse_event("error", {"error": "Не удалось связаться с Коучем"})
            return

        while tts_emitted_idx < len(tts_tasks):
            idx, task = tts_tasks[tts_emitted_idx]
            tts_emitted_idx += 1
            try:
                mp3 = await task
            except Exception:
                mp3 = None
            if mp3:
                if tts_ttfa_ms is None:
                    tts_ttfa_ms = int((time.monotonic() - t0) * 1000)
                yield _sse_event("audio_chunk", {"index": idx, "audio_base64": base64.b64encode(mp3).decode("ascii"), "audio_mime": "audio/mpeg"})

        reply_text = final_res.get("reply", "")
        actions = final_res.get("actions", [])
        asst_msg = await append_coach_message(
            conversation_id,
            {"user_id": x_user_id, "role": "assistant", "input_mode": "voice_live", "output_mode": "voice_live", "content": reply_text, "actions": actions},
        )
        total_ms = int((time.monotonic() - t0) * 1000)
        logger.info("coach[voice_live] user=%s stt=%dms llm_ttft=%dms tts_ttfa=%dms total=%dms", x_username or x_user_id, stt_ms, final_res.get("llm_ttft_ms", 0), tts_ttfa_ms or 0, total_ms)
        asyncio.create_task(
            post_turn_housekeeping(
                conversation_id, cur_title, rolling_summary, total_messages + 2, history, transcript, reply_text
            )
        )
        yield _sse_event(
            "done",
            {
                "message": asst_msg,
                "reply": reply_text,
                "actions": actions,
                "mutated_dates": final_res.get("mutated_dates", []),
                "profile_updated": bool(final_res.get("profile_updated", False)),
                "report_created": bool(final_res.get("report_created", False)),
                "timings": {"stt_ms": stt_ms, "llm_ttft_ms": final_res.get("llm_ttft_ms", 0), "tts_ttfa_ms": tts_ttfa_ms or 0, "total_ms": total_ms},
            },
        )

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )
