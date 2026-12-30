import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from app.clients.http import http_client
from app.config import DIARY_SERVICE_URL


def _today_iso(timezone: str = "Europe/Kyiv") -> str:
    try:
        tz = ZoneInfo(timezone)
    except Exception:
        tz = ZoneInfo("Europe/Kyiv")
    return datetime.now(tz).strftime("%Y-%m-%d")


async def get_diary_day_impl(date: str, user_id: str) -> str:
    """Fetch a compact list of the user's existing foods, workouts, and summary (with exact UUID `id`) for YYYY-MM-DD."""
    if not user_id:
        return json.dumps({"error": "missing user context", "foods": [], "workouts": []})
    r = await http_client.get(
        f"{DIARY_SERVICE_URL}/api/diary/day",
        params={"date": date},
        headers={"X-User-ID": user_id},
        timeout=4.0,
    )
    if r.status_code != 200:
        return json.dumps({"error": f"diary-service returned {r.status_code}", "foods": [], "workouts": []})
    data = r.json()

    foods = []
    for m in data.get("meals", []):
        items = m.get("items") or []
        if len(items) == 1:
            it = items[0]
            foods.append(
                {
                    "id": m["id"],
                    "name": it.get("name") or m.get("title", ""),
                    "grams": round(float(it.get("grams") or 0), 1),
                    "kcal": round(float(it.get("kcal") or m.get("total_kcal") or 0), 1),
                    "p": round(float(m.get("protein_g") or 0), 1),
                    "f": round(float(m.get("fat_g") or 0), 1),
                    "c": round(float(m.get("carbs_g") or 0), 1),
                    "kcal_100g": round(float(it.get("kcal_100g") or 0), 1),
                    "p_100g": round(float(it.get("protein_100g") or 0), 1),
                    "f_100g": round(float(it.get("fat_100g") or 0), 1),
                    "c_100g": round(float(it.get("carbs_100g") or 0), 1),
                }
            )
        else:
            foods.append(
                {
                    "id": m["id"],
                    "title": m.get("title", ""),
                    "kcal": round(float(m.get("total_kcal") or 0), 1),
                    "p": round(float(m.get("protein_g") or 0), 1),
                    "f": round(float(m.get("fat_g") or 0), 1),
                    "c": round(float(m.get("carbs_g") or 0), 1),
                    "items": [
                        {
                            "name": it.get("name", ""),
                            "grams": round(float(it.get("grams") or 0), 1),
                            "kcal": round(float(it.get("kcal") or 0), 1),
                        }
                        for it in items
                    ],
                }
            )

    workouts = [
        {
            "id": w["id"],
            "title": w.get("title", ""),
            "duration_min": int(w.get("duration_min") or 0),
            "burned_kcal": round(float(w.get("burned_kcal") or 0), 1),
        }
        for w in data.get("workouts", [])
    ]
    return json.dumps(
        {
            "date": date,
            "summary": data.get("summary") or {},
            "foods": foods,
            "workouts": workouts,
        },
        ensure_ascii=False,
    )


async def get_history_summary_impl(days: int, user_id: str, timezone: str = "Europe/Kyiv") -> str:
    """Fetch calories, macros, and workouts summary for the last N days (1-30)."""
    if not user_id:
        return json.dumps({"error": "missing user context"})
    n = max(1, min(30, int(days)))
    today = _today_iso(timezone)
    end_dt = datetime.strptime(today, "%Y-%m-%d")
    start_dt = end_dt - timedelta(days=n - 1)
    try:
        r = await http_client.get(
            f"{DIARY_SERVICE_URL}/api/diary/history",
            params={"from": start_dt.strftime("%Y-%m-%d"), "to": today},
            headers={"X-User-ID": user_id},
            timeout=6.0,
        )
        if r.status_code == 200:
            return json.dumps(r.json(), ensure_ascii=False)
        return json.dumps({"error": f"diary-service returned {r.status_code}"})
    except Exception as exc:
        return json.dumps({"error": str(exc)}, ensure_ascii=False)


async def log_meal_impl(
    user_id: str,
    name: str,
    grams: float,
    kcal_100g: float,
    protein_100g: float,
    fat_100g: float,
    carbs_100g: float,
    entry_date: str = "",
    timezone: str = "Europe/Kyiv",
) -> str:
    if not user_id:
        return json.dumps({"ok": False, "error": "missing user context"})
    target_date = entry_date.strip()[:10] if entry_date and len(entry_date.strip()) >= 10 else _today_iso(timezone)
    factor = float(grams) / 100.0
    item = {
        "name": name.strip(),
        "grams": round(float(grams), 1),
        "kcal": round(float(kcal_100g) * factor, 1),
        "protein_g": round(float(protein_100g) * factor, 1),
        "fat_g": round(float(fat_100g) * factor, 1),
        "carbs_g": round(float(carbs_100g) * factor, 1),
        "kcal_100g": round(float(kcal_100g), 1),
        "protein_100g": round(float(protein_100g), 1),
        "fat_100g": round(float(fat_100g), 1),
        "carbs_100g": round(float(carbs_100g), 1),
        "source": "coach",
    }
    r = await http_client.post(
        f"{DIARY_SERVICE_URL}/api/diary/meals",
        headers={"X-User-ID": user_id},
        json={
            "entry_date": target_date,
            "meal_type": "meal",
            "title": name.strip(),
            "items": [item],
            "raw_transcript": f"[coach] {name.strip()}",
        },
        timeout=6.0,
    )
    if r.status_code in (200, 201):
        created = r.json()
        return json.dumps(
            {
                "ok": True,
                "id": created.get("id"),
                "date": target_date,
                "name": name.strip(),
                "grams": item["grams"],
                "kcal": item["kcal"],
            },
            ensure_ascii=False,
        )
    return json.dumps({"ok": False, "error": r.text[:200]}, ensure_ascii=False)


async def log_workout_impl(
    user_id: str,
    title: str,
    duration_min: int,
    burned_kcal: float,
    category: str = "general",
    entry_date: str = "",
    timezone: str = "Europe/Kyiv",
) -> str:
    if not user_id:
        return json.dumps({"ok": False, "error": "missing user context"})
    target_date = entry_date.strip()[:10] if entry_date and len(entry_date.strip()) >= 10 else _today_iso(timezone)
    r = await http_client.post(
        f"{DIARY_SERVICE_URL}/api/diary/workouts",
        headers={"X-User-ID": user_id},
        json={
            "entry_date": target_date,
            "title": title.strip(),
            "category": category or "general",
            "duration_min": int(duration_min),
            "burned_kcal": round(float(burned_kcal), 1),
            "metadata": {},
            "raw_transcript": f"[coach] {title.strip()}",
        },
        timeout=6.0,
    )
    if r.status_code in (200, 201):
        created = r.json()
        return json.dumps(
            {
                "ok": True,
                "id": created.get("id"),
                "date": target_date,
                "title": title.strip(),
                "burned_kcal": round(float(burned_kcal), 1),
            },
            ensure_ascii=False,
        )
    return json.dumps({"ok": False, "error": r.text[:200]}, ensure_ascii=False)


async def delete_diary_entry_impl(
    user_id: str,
    entry_id: str,
    entry_kind: str = "meal",
    title: str = "запись",
    entry_date: str = "",
    timezone: str = "Europe/Kyiv",
) -> str:
    if not user_id:
        return json.dumps({"ok": False, "error": "missing user context"})
    eid = entry_id.strip()
    target_date = entry_date.strip()[:10] if entry_date and len(entry_date.strip()) >= 10 else _today_iso(timezone)
    path = "workouts" if entry_kind == "workout" else "meals"
    r = await http_client.delete(
        f"{DIARY_SERVICE_URL}/api/diary/{path}/{eid}",
        headers={"X-User-ID": user_id},
        timeout=6.0,
    )
    if r.status_code == 404 and path == "meals":
        r = await http_client.delete(
            f"{DIARY_SERVICE_URL}/api/diary/workouts/{eid}",
            headers={"X-User-ID": user_id},
            timeout=6.0,
        )
    if r.status_code in (200, 204):
        return json.dumps({"ok": True, "date": target_date, "title": title}, ensure_ascii=False)
    return json.dumps({"ok": False, "status": r.status_code, "error": r.text[:200]}, ensure_ascii=False)
