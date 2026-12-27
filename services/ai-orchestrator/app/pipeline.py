import json
import logging
import os
import re
import time
from typing import Any

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI

from app.telemetry import TraceRecorder

logger = logging.getLogger("caloricheck.pipeline")

LAYER1_PROMPT = """Ты — Слой 1 (валидатор и корректор распознавания речи Whisper) в приложении CaloriCheck.
Пользователь надиктовал голосовое сообщение о еде или тренировке. Whisper мог допустить ошибки:
- исказить названия блюд/продуктов («курка» -> «курица», «биг мак» -> «бигмак», «кола зеро» -> «кола зиро», «прот» -> «протеин», «греча» -> «гречка»)
- слитно или странно записать граммовки («двести грамм» -> «200 г», «полкило» -> «500 г», «полторы сотни» -> «150 г»)
- оставить слова-паразиты («ну», «типа», «короче», «эээ»)
- записать случайный шум или обрывок речи без смысла

Твоя задача:
1. Определи, содержит ли текст осмысленный запрос о еде, напитках, тренировках или редактировании/удалении записей в дневнике.
2. Если да — аккуратно исправь ошибки распознавания речи, приведи граммовки и время к понятному виду, НЕ выдумывая продуктов, которых не было в речи.
3. Верни ТОЛЬКО валидный JSON строго следующей структуры:
{
  "is_valid": true,
  "intent": "add | edit | delete | mixed | unclear",
  "normalized_text": "Чёткий исправленный текст на русском для основного ИИ-агента",
  "corrections": ["список коротких пояснений, что исправлено (или пустой массив)"],
  "reason": "Если is_valid=false — короткое вежливое объяснение пользователю на русском, иначе пустая строка"
}
"""

LAYER3_PROMPT = """Ты — Слой 3 (финальный аудитор качества) в приложении CaloriCheck.
Перед тобой:
1) Исходный нормализованный запрос пользователя.
2) Предварительный JSON-ответ основного ИИ-агента, который сейчас будет записан в базу данных.
3) Результаты автоматических математических проверок.

Проверь ответ по 5 критериям:
1. ПОЛНОТА: все ли продукты/тренировки из запроса пользователя учтены? Нет ли выдуманных позиций?
2. РЕАЛИСТИЧНОСТЬ КБЖУ: адекватны ли калории и БЖУ для указанных граммовок? (Например, 100 г огурцов ~15 ккал, 100 г куриной грудки ~165 ккал / 31 г белка, кола зиро ~0-5 ккал). Проверь, что kcal ≈ 4*protein_g + 9*fat_g + 4*carbs_g (допускается отклонение до 20% из-за клетчатки/алкоголя/округления).
3. ЯЗЫК: все `title` и `items[].name` ДОЛЖНЫ быть на красивом естественном РУССКОМ языке (без английских слов и без КАПСЛОКА).
4. ЦЕЛОСТНОСТЬ ПОЛЕЙ: корректный `entry_date` (YYYY-MM-DD), неотрицательные числа, непустые `items` в каждом приёме пищи.
5. СООТВЕТСТВИЕ ОПЕРАЦИИ: если пользователь просил добавить — данные в `meals`/`workouts`; если изменить/удалить — в `*_updates`/`*_deletes`.

Если всё корректно — верни `"approved": true, "issues": [], "corrected": null`.
Если нашёл ошибки (например, английское название, нереалистичные калории, арифметическая ошибка или пропущенный продукт) — перечисли их в `issues` и верни ПОЛНЫЙ исправленный JSON в поле `corrected` (с сохранением всех полей: `entry_date`, `date_label`, `meals`, `workouts`, `meal_updates`, `meal_deletes`, `workout_updates`, `workout_deletes`, `assistant_note`).

Верни ТОЛЬКО валидный JSON формата:
{
  "approved": true,
  "issues": [],
  "corrected": null
}
"""

_ASCII_WORD_RE = re.compile(r"[A-Za-z]{4,}")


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


def _get_llm() -> ChatOpenAI:
    return ChatOpenAI(
        base_url=os.getenv("LLM_BASE_URL", "http://host.docker.internal:1234/v1"),
        api_key=os.getenv("LLM_API_KEY", "lm-studio"),
        model=os.getenv("LLM_MODEL", "qwen3.5-35b-a3b"),
        temperature=0.0,
        timeout=90,
    )


async def validate_transcript_layer1(
    raw_transcript: str,
    trace: TraceRecorder | None = None,
) -> dict:
    """Layer 1: Validate and normalize raw Whisper transcript before the main agent runs."""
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

    llm = _get_llm()
    try:
        resp = await llm.ainvoke(
            [
                SystemMessage(content=LAYER1_PROMPT),
                HumanMessage(content=f"Сырой текст от Whisper:\n{text}"),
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


def _run_math_sanity_checks(draft: dict) -> list[str]:
    """Deterministic checks on macros, portion math, and Russian naming before LLM audit."""
    flags: list[str] = []

    for m_idx, meal in enumerate(draft.get("meals", [])):
        title = str(meal.get("title") or "")
        if _ASCII_WORD_RE.search(title):
            flags.append(f"meal[{m_idx}].title содержит латиницу: '{title}'")
        for i_idx, item in enumerate(meal.get("items") or []):
            name = str(item.get("name") or "")
            if _ASCII_WORD_RE.search(name):
                flags.append(f"meal[{m_idx}].items[{i_idx}].name содержит латиницу: '{name}'")
            if name.isupper() and len(name) >= 4:
                flags.append(f"meal[{m_idx}].items[{i_idx}].name в КАПСЛОКЕ: '{name}'")

            grams = float(item.get("grams") or 0)
            kcal = float(item.get("kcal") or 0)
            p = float(item.get("protein_g") or 0)
            f = float(item.get("fat_g") or 0)
            c = float(item.get("carbs_g") or 0)

            if grams <= 0:
                flags.append(f"'{name}': некорректный вес ({grams} г)")
            if kcal < 0 or p < 0 or f < 0 or c < 0:
                flags.append(f"'{name}': отрицательные КБЖУ")

            # Check kcal vs 100g reference if provided
            kcal_100 = float(item.get("kcal_100g") or 0)
            if kcal_100 > 0 and grams > 0:
                expected_kcal = kcal_100 * grams / 100.0
                if abs(expected_kcal - kcal) > max(15.0, expected_kcal * 0.15):
                    flags.append(
                        f"'{name}': kcal={kcal:.1f}, но {kcal_100:.1f}/100г * {grams:.0f}г = {expected_kcal:.1f}"
                    )

            # Atwater sanity check (4P + 9F + 4C)
            atwater = 4.0 * p + 9.0 * f + 4.0 * c
            if kcal > 30 and abs(atwater - kcal) > max(35.0, kcal * 0.30):
                flags.append(
                    f"'{name}': расхождение kcal ({kcal:.1f}) и БЖУ по Атуотеру ({atwater:.1f})"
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
    """Layer 3: Deterministic sanity checks + LLM verification/correction before DB persistence."""
    t0 = time.monotonic()
    math_flags = _run_math_sanity_checks(draft)

    # Compact copy for the auditor prompt (exclude huge raw_model_output if any)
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

    llm = _get_llm()
    try:
        user_msg = (
            f"Нормализованный запрос пользователя: {normalized_text}\n"
            f"Исходный текст Whisper: {raw_transcript}\n"
            f"Автоматические проверки (замечания): {json.dumps(math_flags, ensure_ascii=False)}\n"
            f"Предварительный JSON-ответ агента:\n{json.dumps(audit_payload, ensure_ascii=False, indent=2)}"
        )
        resp = await llm.ainvoke(
            [
                SystemMessage(content=LAYER3_PROMPT),
                HumanMessage(content=user_msg),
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
            merged["transcript"] = raw_transcript
            final_result = merged
            corrected_applied = True

        if trace:
            await trace.add_step(
                "final_verify",
                "Слой 3 · Финальная проверка ответа",
                status="ok" if (approved and not corrected_applied) else "warn",
                duration_ms=dur_ms,
                input_payload={"math_flags": math_flags, "draft_summary": {
                    "meals": len(draft.get("meals", [])),
                    "workouts": len(draft.get("workouts", [])),
                    "updates": len(draft.get("meal_updates", [])) + len(draft.get("workout_updates", [])),
                    "deletes": len(draft.get("meal_deletes", [])) + len(draft.get("workout_deletes", [])),
                }},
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
