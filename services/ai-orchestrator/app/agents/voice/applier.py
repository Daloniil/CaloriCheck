import asyncio
import logging
import time

from app.core.config import DIARY_SERVICE_URL
from app.core.runtime import diary_client
from app.telemetry import TraceRecorder

logger = logging.getLogger("caloricheck.voice.applier")


def build_summary(parsed: dict) -> str:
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


async def apply_to_diary_and_notify(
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

    tasks = []

    async def _do_create_meal(meal: dict):
        m_date = str(meal.get("entry_date") or entry_date)
        r = await diary_client.post(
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
        r = await diary_client.post(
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
        r = await diary_client.patch(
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
        r = await diary_client.delete(f"{DIARY_SERVICE_URL}/api/diary/meals/{mid}", headers=headers)
        if r.status_code == 404:
            r = await diary_client.delete(f"{DIARY_SERVICE_URL}/api/diary/workouts/{mid}", headers=headers)
            return r.status_code == 200, {"action": "delete_workout_fallback", "id": mid, "status": r.status_code}
        return r.status_code == 200, {"action": "delete_meal", "id": mid, "status": r.status_code}

    async def _do_update_workout(wupd: dict):
        wid = wupd.get("id")
        r = await diary_client.patch(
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
        r = await diary_client.delete(f"{DIARY_SERVICE_URL}/api/diary/workouts/{wid}", headers=headers)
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

    summary = build_summary(parsed)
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
        pr = await diary_client.post(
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
