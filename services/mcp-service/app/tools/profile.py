import json

from app.clients.http import http_client
from app.config import AUTH_SERVICE_URL


async def get_user_profile_impl(user_id: str) -> str:
    if not user_id:
        return json.dumps({"error": "missing user context"})
    r = await http_client.get(
        f"{AUTH_SERVICE_URL}/api/profile",
        headers={"X-User-ID": user_id},
        timeout=5.0,
    )
    if r.status_code == 200:
        return json.dumps(r.json(), ensure_ascii=False)
    return json.dumps({"error": f"auth-service returned {r.status_code}"})


async def update_user_goals_impl(
    user_id: str,
    weight_kg: float | None = None,
    height_cm: float | None = None,
    age: int | None = None,
    activity_level: str | None = None,
    goal_deficit_kcal: int | None = None,
) -> str:
    if not user_id:
        return json.dumps({"ok": False, "error": "missing user context"})
    patch: dict = {}
    if weight_kg is not None:
        patch["weight_kg"] = round(float(weight_kg), 1)
    if height_cm is not None:
        patch["height_cm"] = round(float(height_cm), 1)
    if age is not None:
        patch["age"] = int(age)
    if activity_level in ("sedentary", "light", "moderate", "active", "very_active"):
        patch["activity_level"] = activity_level
    if goal_deficit_kcal is not None:
        patch["goal_deficit_kcal"] = int(goal_deficit_kcal)
    if not patch:
        return json.dumps({"ok": False, "error": "Нет параметров для обновления"}, ensure_ascii=False)

    r = await http_client.put(
        f"{AUTH_SERVICE_URL}/api/profile",
        json=patch,
        headers={"X-User-ID": user_id},
        timeout=6.0,
    )
    if r.status_code == 200:
        updated = r.json()
        return json.dumps(
            {
                "ok": True,
                "bmr": updated.get("bmr"),
                "tdee": updated.get("tdee"),
                "daily_target_kcal": updated.get("daily_target_kcal"),
            },
            ensure_ascii=False,
        )
    return json.dumps({"ok": False, "error": r.text[:200]}, ensure_ascii=False)
