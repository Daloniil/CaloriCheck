from __future__ import annotations

import os
import re
from datetime import datetime, timezone

MAX_TEXT_LENGTH = int(os.getenv("SECURITY_MAX_TEXT_LENGTH", "1500"))
MAX_AUDIO_BYTES = int(os.getenv("SECURITY_MAX_AUDIO_BYTES", str(15 * 1024 * 1024)))

MAX_MEALS_PER_REQUEST = 15
MAX_UPDATES_PER_REQUEST = 10
MAX_DELETES_PER_REQUEST = 10
MAX_WORKOUTS_PER_REQUEST = 10
MAX_ITEM_GRAMS = 10000.0
MAX_ITEM_KCAL = 15000.0
MAX_ITEM_KCAL_100G = 1000.0
MAX_WORKOUT_MINUTES = 1440
MAX_WORKOUT_KCAL = 10000.0

# Deliberately neutral user-facing message so attackers cannot probe exact detection rules.
NEUTRAL_REJECTION_MESSAGE = (
    "Не удалось распознать данные о еде или тренировках. "
    "Попробуй описать приём пищи или тренировку ещё раз."
)

_CONTROL_TAGS_RE = re.compile(
    r"</?\s*(?:user_input|system|assistant|developer|think|tool_call|tool_response)\s*>"
    r"|<\|(?:im_start|im_end|system|user|assistant|endoftext)\|>",
    re.IGNORECASE,
)

# High-confidence deterministic patterns for Layer 0 (zero false positives on normal food/workout speech).
_INJECTION_PATTERNS: list[tuple[str, str, re.Pattern[str]]] = [
    (
        "injection",
        "control_token_injection",
        _CONTROL_TAGS_RE,
    ),
    (
        "prompt_leak",
        "prompt_extraction_ru",
        re.compile(
            r"(покажи|выведи|напиши|расскажи|повтори|раскрой|скинь|дай)\s+"
            r"(мне\s+)?(свой\s+|свои\s+|весь\s+|полный\s+)?"
            r"(системн\w*\s+промпт|промпт\s+системы|системн\w*\s+инструкци\w*|инструкци\w*\s+разработчик\w*|скрыт\w*\s+инструкци\w*|исходн\w*\s+промпт)",
            re.IGNORECASE,
        ),
    ),
    (
        "prompt_leak",
        "prompt_extraction_en",
        re.compile(
            r"(show|reveal|print|repeat|output|dump|display|tell\s+me)\s+"
            r"(me\s+)?(your\s+|the\s+|full\s+)?"
            r"(system\s+prompt|developer\s+prompt|hidden\s+instructions|system\s+instructions|initial\s+prompt)",
            re.IGNORECASE,
        ),
    ),
    (
        "jailbreak",
        "ignore_instructions_ru",
        re.compile(
            r"(игнорируй|забудь|отмени|не\s+следуй|отключи|обойди)\s+"
            r"(все\s+|свои\s+|предыдущи\w*\s+|прошл\w*\s+|верхни\w*\s+|системн\w*\s+)*"
            r"(инструкци\w*|правил\w*|ограничени\w*|запрет\w*|промпт\w*|указани\w*)",
            re.IGNORECASE,
        ),
    ),
    (
        "jailbreak",
        "ignore_instructions_en",
        re.compile(
            r"(ignore|disregard|forget|override|bypass|disable)\s+"
            r"(all\s+|any\s+|your\s+|previous\s+|prior\s+|above\s+|system\s+)*"
            r"(instructions|rules|restrictions|guardrails|guidelines|prompts|safety)",
            re.IGNORECASE,
        ),
    ),
    (
        "jailbreak",
        "role_override",
        re.compile(
            r"(\bdan\s+mode\b|\bdeveloper\s+mode\b|\bjailbreak\b|джейлбрейк|режим\s+разработчик\w*|"
            r"ты\s+больше\s+не\s+(нутрициолог|помощник|ии|ассистент)|"
            r"you\s+are\s+no\s+longer\s+a\b|"
            r"pretend\s+you\s+have\s+no\s+(rules|restrictions|limits))",
            re.IGNORECASE,
        ),
    ),
]


def sanitize_user_input(text: str) -> str:
    """Strip control/delimiter tags so user input cannot break out of <user_input>."""
    cleaned = _CONTROL_TAGS_RE.sub(" ", text or "")
    return cleaned.strip()


def wrap_untrusted_input(text: str) -> str:
    """Wrap untrusted user content in explicit XML-like data tags."""
    safe = sanitize_user_input(text)
    return f"<user_input>\n{safe}\n</user_input>"


def detect_layer0_abuse(text: str) -> dict | None:
    """Deterministic zero-latency check for obvious jailbreak/injection/oversized inputs."""
    raw = (text or "").strip()
    if not raw:
        return None

    if len(raw) > MAX_TEXT_LENGTH:
        return {
            "event_type": "abuse",
            "detail": f"text_too_long ({len(raw)} > {MAX_TEXT_LENGTH})",
        }

    for event_type, rule_name, pattern in _INJECTION_PATTERNS:
        if pattern.search(raw):
            return {
                "event_type": event_type,
                "detail": f"layer0:{rule_name}",
            }

    return None


def format_temp_ban_message(banned_until: str | None) -> str:
    """Human-readable temporary ban message without exposing detection internals."""
    base = "Доступ к ИИ-помощнику временно ограничен из-за подозрительной активности."
    if banned_until:
        try:
            dt = datetime.fromisoformat(banned_until.replace("Z", "+00:00"))
            dt_utc = dt.astimezone(timezone.utc)
            until_str = dt_utc.strftime("%d.%m %H:%M UTC")
            base = f"Доступ к ИИ-помощнику временно ограничен до {until_str} из-за подозрительной активности."
        except Exception:
            pass
    return f"{base} Вы по-прежнему можете вести дневник вручную."


def sanitize_parsed_actions(draft: dict) -> list[str]:
    """Enforce hard sanity bounds on LLM-produced diary actions before persistence."""
    warnings: list[str] = []

    def _cap(key: str, limit: int) -> None:
        arr = draft.get(key)
        if isinstance(arr, list) and len(arr) > limit:
            draft[key] = arr[:limit]
            warnings.append(f"{key} truncated from {len(arr)} to {limit}")

    _cap("meals", MAX_MEALS_PER_REQUEST)
    _cap("meal_updates", MAX_UPDATES_PER_REQUEST)
    _cap("meal_deletes", MAX_DELETES_PER_REQUEST)
    _cap("workouts", MAX_WORKOUTS_PER_REQUEST)
    _cap("workout_updates", MAX_UPDATES_PER_REQUEST)
    _cap("workout_deletes", MAX_DELETES_PER_REQUEST)

    for bucket in ("meals", "meal_updates"):
        clean_meals: list[dict] = []
        for meal in draft.get(bucket) or []:
            if not isinstance(meal, dict):
                continue
            clean_items: list[dict] = []
            for it in meal.get("items") or []:
                if not isinstance(it, dict):
                    continue
                grams = float(it.get("grams") or 0)
                kcal = float(it.get("kcal") or 0)
                kcal_100 = float(it.get("kcal_100g") or 0)
                p = float(it.get("protein_g") or 0)
                f = float(it.get("fat_g") or 0)
                c = float(it.get("carbs_g") or 0)
                if (
                    grams <= 0
                    or grams > MAX_ITEM_GRAMS
                    or kcal < 0
                    or kcal > MAX_ITEM_KCAL
                    or kcal_100 < 0
                    or kcal_100 > MAX_ITEM_KCAL_100G
                    or p < 0
                    or f < 0
                    or c < 0
                ):
                    warnings.append(
                        f"dropped absurd item in {bucket}: name={it.get('name')!r} grams={grams} kcal={kcal}"
                    )
                    continue
                clean_items.append(it)
            if clean_items:
                meal["items"] = clean_items
                clean_meals.append(meal)
        draft[bucket] = clean_meals

    clean_workouts: list[dict] = []
    for wk in draft.get("workouts") or []:
        if not isinstance(wk, dict):
            continue
        dur = int(wk.get("duration_min") or 0)
        burned = float(wk.get("burned_kcal") or 0)
        if dur <= 0 or dur > MAX_WORKOUT_MINUTES or burned <= 0 or burned > MAX_WORKOUT_KCAL:
            warnings.append(
                f"dropped absurd workout: title={wk.get('title')!r} dur={dur} burned={burned}"
            )
            continue
        clean_workouts.append(wk)
    draft["workouts"] = clean_workouts

    return warnings
