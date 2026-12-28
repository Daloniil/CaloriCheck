import json
from app.client import DIARY_SERVICE_URL, http_client


async def get_diary_day_impl(date: str, user_id: str) -> str:
    """Fetch a compact list of the user's existing foods and workouts (with exact UUID `id`) for YYYY-MM-DD."""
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
    return json.dumps({"date": date, "foods": foods, "workouts": workouts}, ensure_ascii=False)
