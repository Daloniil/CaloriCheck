import logging
import re

from fastapi import HTTPException
from langchain_core.messages import HumanMessage, SystemMessage

from app.core.config import DIARY_SERVICE_URL
from app.core.llm import make_coach_llm
from app.core.runtime import content_to_str, diary_client, strip_think

logger = logging.getLogger("caloricheck.coach.memory")


async def fetch_coach_context(conv_id: str, user_id: str) -> dict:
    r = await diary_client.get(
        f"{DIARY_SERVICE_URL}/internal/coach/conversations/{conv_id}/context",
        params={"user_id": user_id},
        timeout=5.0,
    )
    if r.status_code == 404:
        raise HTTPException(status_code=404, detail="Чат не найден")
    if r.status_code != 200:
        raise HTTPException(status_code=502, detail="Не удалось загрузить историю чата")
    return r.json()


async def append_coach_message(conv_id: str, payload: dict) -> dict | None:
    try:
        r = await diary_client.post(
            f"{DIARY_SERVICE_URL}/internal/coach/conversations/{conv_id}/messages",
            json=payload,
            timeout=8.0,
        )
        if r.status_code in (200, 201):
            return r.json()
    except Exception as exc:
        logger.warning("append coach message failed: %s", exc)
    return None


async def generate_conversation_title(user_msg: str, assistant_reply: str) -> str:
    clean_user = re.sub(r"\s+", " ", (user_msg or "").strip())
    fallback = (clean_user[:42] + "…") if len(clean_user) > 42 else (clean_user or "Диалог с Коучем")
    try:
        llm = make_coach_llm(disable_thinking=True, streaming=False)
        resp = await llm.ainvoke([
            SystemMessage(content="Придумай короткий осмысленный заголовок чата на русском языке (3–5 слов, без кавычек и точки в конце)."),
            HumanMessage(content=f"Пользователь: {clean_user[:220]}\nКоуч: {(assistant_reply or '')[:220]}"),
        ])
        title = strip_think(content_to_str(resp.content)).strip().strip('"\'«».')
        if 3 <= len(title) <= 80:
            return title
    except Exception:
        pass
    return fallback


async def build_rolling_summary(prev_summary: str, messages: list[dict]) -> str:
    transcript_lines = []
    for m in messages[-12:]:
        role = "Пользователь" if m.get("role") == "user" else "Коуч"
        c = str(m.get("content") or "").strip()
        if c:
            transcript_lines.append(f"{role}: {c[:240]}")
    if not transcript_lines:
        return prev_summary
    try:
        llm = make_coach_llm(disable_thinking=True, streaming=False)
        prompt = (
            f"Предыдущая выжимка:\n{prev_summary or 'нет'}\n\n"
            f"Новые реплики:\n" + "\n".join(transcript_lines) + "\n\n"
            "Обнови краткую выжимку диалога на русском языке (3–5 предложений): цели, предпочтения, ключевые факты."
        )
        resp = await llm.ainvoke([
            SystemMessage(content="Ты делаешь предельно краткую выжимку диалога для памяти коуча по питанию."),
            HumanMessage(content=prompt),
        ])
        summary = strip_think(content_to_str(resp.content)).strip()
        if summary:
            return summary[:1000]
    except Exception as exc:
        logger.warning("rolling_summary generation failed: %s", exc)
    return prev_summary


async def post_turn_housekeeping(
    conv_id: str,
    cur_title: str,
    prev_summary: str,
    total_messages: int,
    history: list[dict],
    user_text: str,
    assistant_reply: str,
) -> None:
    patch: dict = {}
    if cur_title in ("", "Новый чат") and total_messages <= 2:
        new_title = await generate_conversation_title(user_text, assistant_reply)
        if new_title:
            patch["title"] = new_title

    if total_messages >= 14 and total_messages % 6 == 0:
        new_summary = await build_rolling_summary(prev_summary, history)
        if new_summary and new_summary != prev_summary:
            patch["rolling_summary"] = new_summary

    if patch:
        try:
            await diary_client.patch(
                f"{DIARY_SERVICE_URL}/internal/coach/conversations/{conv_id}/meta",
                json=patch,
                timeout=5.0,
            )
        except Exception as exc:
            logger.warning("coach meta update failed: %s", exc)
