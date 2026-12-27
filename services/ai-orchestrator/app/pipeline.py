import json
import logging
import os
import re
import time
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI

from app.telemetry import TraceRecorder

logger = logging.getLogger("caloricheck.pipeline")

LAYER1_PROMPT = """Ты — Слой 1 (быстрый корректор распознавания речи Whisper) в CaloriCheck.
Исправь ошибки распознавания речи Whisper, удали слова-паразиты («ну», «короче», «смотри», «типа», «как его», «вроде бы всё») и приведи граммовки к числам.
Типичные фонетические ошибки Whisper:
- «курку» -> «курицу», «греча» -> «гречка», «приветки» -> «креветки», «полторы сотни» -> «150 г», «сотку» -> «100 г»
- «там ям / том ям» -> «суп Том Ям», «рамён» -> «рамен», «листья в норе / листья норе» -> «листья нори»
- «самрсбе / сам разби / самерсби» -> «сидр Somersby (330 мл)», «рыбул / редбул» -> «энергетик Red Bull (250 мл)»
- «пробу тылку» -> «про бутылку», «прот» -> «протеин»
НЕ выдумывай продуктов, которых не было в речи, и НЕ удаляй слова из названий блюд (например, «там ям» — это «Том Ям», а не «ям»).

Верни ТОЛЬКО валидный JSON:
{
  "is_valid": true,
  "intent": "add | edit | delete | mixed | unclear",
  "normalized_text": "Чёткий исправленный текст на русском",
  "corrections": ["короткое пояснение правки"],
  "reason": ""
}
"""

LAYER3_PROMPT = """Ты — Слой 3 (быстрый финальный аудитор JSON) в CaloriCheck.
Проверь предварительный JSON-ответ перед записью в БД:
1. Все ли продукты/тренировки из запроса учтены?
2. Реалистичны ли КБЖУ для указанных порций? (Для алкогольных напитков — вина, сидра, пива и т.д. — калории выше суммы БЖУ за счёт этанола, это норма.)
3. Все ли `title` и `items[].name` написаны на естественном русском языке (без КАПСЛОКА и без сырых английских названий из USDA вроде "CHICKEN BREAST")? При этом названия брендов на латинице внутри русского названия (например, «Сидр Somersby», «Энергетик Red Bull», «Кола Zero») РАЗРЕШЕНЫ — НЕ считай их ошибкой!
4. Заполнены ли `entry_date` (YYYY-MM-DD) и неотрицательные числа?

Если всё хорошо — верни {"approved": true, "issues": [], "corrected": null}.
Если есть реальные ошибки — укажи их в "issues" и верни исправленный объект в "corrected".
Верни ТОЛЬКО валидный JSON.
"""

_ASCII_WORD_RE = re.compile(r"[A-Za-z]{4,}")
_CYRILLIC_RE = re.compile(r"[А-Яа-яЁё]")
_ALCOHOL_RE = re.compile(
    r"(вин[оае]|сидр|пив[оа]|водк|виски|джин|ром\b|шампан|просек|коктейл|лик[её]р|аперол|текил|коньяк|бренди|вермут|мартини)",
    re.IGNORECASE,
)
_NO_THINK_PREFILL = AIMessage(content="<think>\n\n</think>\n")


def _extract_json(text: str) -> dict:
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, flags=re.DOTALL)
    if fence:
        cleaned = fence.group(1)
    else:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end != -1 and end > start:
            cleaned = cleaned[start : end + 1]
    return json.loads(cleaned)


def _content_to_str(content: Any) -> str:
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "") if isinstance(part, dict) else str(part)
            for part in content
        )
    return str(content or "")


def _get_fast_llm(max_tokens: int = 2048) -> ChatOpenAI:
    return ChatOpenAI(
        base_url=os.getenv("LLM_BASE_URL", "http://host.docker.internal:1234/v1"),
        api_key=os.getenv("LLM_API_KEY", "lm-studio"),
        model=os.getenv("LLM_MODEL", "qwen3.5-35b-a3b"),
        temperature=0.0,
        timeout=45,
        max_retries=0,
        max_tokens=max_tokens,
    )


async def validate_transcript_layer1(
    raw_transcript: str,
    trace: TraceRecorder | None = None,
) -> dict:
    """Layer 1: Fast non-thinking validation & normalization of Whisper transcript."""
    text = (raw_transcript or "").strip()
    t0 = time.monotonic()

    if len(text) < 2:
        res = {
            "is_valid": False,
            "intent": "unclear",
            "normalized_text": "",
            "corrections": [],
            "reason": "Речь не распознана. Попробуй сказать чуть громче и ближе к микрофону.",
        }
        if trace:
            await trace.add_step(
                "transcript_validate",
                "Слой 1 · Валидация транскрипта",
                status="warn",
                duration_ms=0,
                input_payload={"raw_transcript": text},
                output_payload=res,
            )
        return res

    llm = _get_fast_llm(max_tokens=900)
    try:
        resp = await llm.ainvoke(
            [
                SystemMessage(content=LAYER1_PROMPT),
                HumanMessage(content=f"Сырой текст от Whisper:\n{text}"),
                _NO_THINK_PREFILL,
            ]
        )
        dur_ms = int((time.monotonic() - t0) * 1000)
        parsed = _extract_json(_content_to_str(resp.content))

        is_valid = bool(parsed.get("is_valid", True))
        normalized = str(parsed.get("normalized_text") or text).strip()
        corrections = parsed.get("corrections") if isinstance(parsed.get("corrections"), list) else []
        intent = str(parsed.get("intent") or "add")
        reason = str(parsed.get("reason") or "")

        out = {
            "is_valid": is_valid,
            "intent": intent,
            "normalized_text": normalized,
            "corrections": corrections,
            "reason": reason,
        }
        if trace:
            await trace.add_step(
                "transcript_validate",
                "Слой 1 · Валидация транскрипта",
                status="ok" if is_valid else "warn",
                duration_ms=dur_ms,
                input_payload={"raw_transcript": text},
                output_payload=out,
            )
        return out
    except Exception as exc:
        dur_ms = int((time.monotonic() - t0) * 1000)
        logger.warning("Layer 1 validation fallback due to error: %s", exc)
        fallback = {
            "is_valid": True,
            "intent": "add",
            "normalized_text": text,
            "corrections": [],
            "reason": "",
        }
        if trace:
            await trace.add_step(
                "transcript_validate",
                "Слой 1 · Валидация транскрипта (fallback)",
                status="warn",
                duration_ms=dur_ms,
                input_payload={"raw_transcript": text},
                output_payload=fallback,
                error_text=str(exc),
            )
        return fallback


def normalize_and_check_math(draft: dict) -> list[str]:
    """Deterministic portion recalculation + sanity checks before LLM audit."""
    flags: list[str] = []

    for m_idx, meal in enumerate(draft.get("meals", [])):
        title = str(meal.get("title") or "")
        if _ASCII_WORD_RE.search(title) and not _CYRILLIC_RE.search(title):
            flags.append(f"meal[{m_idx}].title не переведён на русский: '{title}'")
        for i_idx, item in enumerate(meal.get("items") or []):
            name = str(item.get("name") or "")
            # Allow Latin brand names inside Russian titles (e.g. "Сидр Somersby", "Энергетик Red Bull"),
            # flag only untranslated English-only entries (e.g. "CHICKEN BREAST")
            if _ASCII_WORD_RE.search(name) and not _CYRILLIC_RE.search(name):
                flags.append(f"meal[{m_idx}].items[{i_idx}].name не переведён на русский: '{name}'")
            if name.isupper() and len(name) >= 4:
                flags.append(f"meal[{m_idx}].items[{i_idx}].name в КАПСЛОКЕ: '{name}'")

            grams = float(item.get("grams") or 0)
            kcal_100 = float(item.get("kcal_100g") or 0)
            p_100 = float(item.get("protein_100g") or 0)
            f_100 = float(item.get("fat_100g") or 0)
            c_100 = float(item.get("carbs_100g") or 0)

            # Deterministically compute exact portion values from per-100g when available
            if grams > 0 and kcal_100 > 0:
                factor = grams / 100.0
                item["kcal"] = round(kcal_100 * factor, 1)
                if p_100 > 0 or float(item.get("protein_g") or 0) == 0:
                    item["protein_g"] = round(p_100 * factor, 1)
                if f_100 > 0 or float(item.get("fat_g") or 0) == 0:
                    item["fat_g"] = round(f_100 * factor, 1)
                if c_100 > 0 or float(item.get("carbs_g") or 0) == 0:
                    item["carbs_g"] = round(c_100 * factor, 1)

            kcal = float(item.get("kcal") or 0)
            p = float(item.get("protein_g") or 0)
            f = float(item.get("fat_g") or 0)
            c = float(item.get("carbs_g") or 0)

            if grams <= 0:
                flags.append(f"'{name}': некорректный вес ({grams} г)")
            if kcal < 0 or p < 0 or f < 0 or c < 0:
                flags.append(f"'{name}': отрицательные КБЖУ")

            atwater = 4.0 * p + 9.0 * f + 4.0 * c
            is_alcohol = bool(_ALCOHOL_RE.search(name))
            if not is_alcohol and kcal > 40 and abs(atwater - kcal) > max(45.0, kcal * 0.35):
                flags.append(
                    f"'{name}': расхождение kcal ({kcal:.1f}) и БЖУ ({atwater:.1f})"
                )

    for w_idx, wk in enumerate(draft.get("workouts", [])):
        if float(wk.get("burned_kcal") or 0) <= 0:
            flags.append(f"workout[{w_idx}]: burned_kcal <= 0")
        if int(wk.get("duration_min") or 0) <= 0:
            flags.append(f"workout[{w_idx}]: duration_min <= 0")

    return flags


async def verify_final_response_layer3(
    normalized_text: str,
    raw_transcript: str,
    draft: dict,
    trace: TraceRecorder | None = None,
) -> dict:
    """Layer 3: Deterministic portion math + fast non-thinking LLM audit before DB persistence."""
    t0 = time.monotonic()
    math_flags = normalize_and_check_math(draft)

    audit_payload = {
        k: draft.get(k)
        for k in (
            "entry_date",
            "date_label",
            "meals",
            "workouts",
            "meal_updates",
            "meal_deletes",
            "workout_updates",
            "workout_deletes",
            "assistant_note",
        )
    }

    llm = _get_fast_llm(max_tokens=3072)
    try:
        user_msg = (
            f"Запрос пользователя: {normalized_text}\n"
            f"Авто-проверки: {json.dumps(math_flags, ensure_ascii=False)}\n"
            f"JSON-ответ:\n{json.dumps(audit_payload, ensure_ascii=False)}"
        )
        resp = await llm.ainvoke(
            [
                SystemMessage(content=LAYER3_PROMPT),
                HumanMessage(content=user_msg),
                _NO_THINK_PREFILL,
            ]
        )
        dur_ms = int((time.monotonic() - t0) * 1000)
        verdict = _extract_json(_content_to_str(resp.content))

        approved = bool(verdict.get("approved", True))
        issues = verdict.get("issues") if isinstance(verdict.get("issues"), list) else []
        corrected = verdict.get("corrected") if isinstance(verdict.get("corrected"), dict) else None

        final_result = draft
        corrected_applied = False
        if corrected:
            merged = dict(draft)
            for key in (
                "entry_date",
                "date_label",
                "meals",
                "workouts",
                "meal_updates",
                "meal_deletes",
                "workout_updates",
                "workout_deletes",
                "assistant_note",
            ):
                if key in corrected and corrected[key] is not None:
                    merged[key] = corrected[key]
            normalize_and_check_math(merged)
            merged["transcript"] = raw_transcript
            final_result = merged
            corrected_applied = True

        if trace:
            await trace.add_step(
                "final_verify",
                "Слой 3 · Финальная проверка ответа",
                status="ok" if (approved and not corrected_applied) else "warn",
                duration_ms=dur_ms,
                input_payload={
                    "math_flags": math_flags,
                    "draft_summary": {
                        "meals": len(draft.get("meals", [])),
                        "workouts": len(draft.get("workouts", [])),
                        "updates": len(draft.get("meal_updates", [])) + len(draft.get("workout_updates", [])),
                        "deletes": len(draft.get("meal_deletes", [])) + len(draft.get("workout_deletes", [])),
                    },
                },
                output_payload={
                    "approved": approved,
                    "corrected_applied": corrected_applied,
                    "issues": issues,
                    "corrected": corrected if corrected_applied else None,
                },
            )
        return final_result
    except Exception as exc:
        dur_ms = int((time.monotonic() - t0) * 1000)
        logger.warning("Layer 3 verification fallback due to error: %s", exc)
        if trace:
            await trace.add_step(
                "final_verify",
                "Слой 3 · Финальная проверка (fallback)",
                status="warn",
                duration_ms=dur_ms,
                input_payload={"math_flags": math_flags},
                output_payload={"approved": True, "corrected_applied": False},
                error_text=str(exc),
            )
        return draft
