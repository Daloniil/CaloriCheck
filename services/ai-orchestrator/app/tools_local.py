import asyncio
import json
import os
import re
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from langchain_core.tools import tool

DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082").rstrip("/")
OFF_USER_AGENT = os.getenv("OFF_USER_AGENT", "CaloriCheck/1.0 (local-selfhosted)")
USDA_API_KEY = os.getenv("USDA_API_KEY", "DEMO_KEY")

# Shared keep-alive HTTP client across all in-process tool invocations (zero subprocess overhead!)
_tools_client = httpx.AsyncClient(
    timeout=4.0,
    limits=httpx.Limits(max_connections=80, max_keepalive_connections=25, keepalive_expiry=60.0),
)

_MET_TABLE: list[tuple[str, str, float]] = [
    ("бег|пробежк|run|jog", "cardio", 8.8),
    ("ходьб|прогулк|шаг|walk", "cardio", 3.8),
    ("велосипед|велик|сайкл|cycl|bike", "cardio", 7.5),
    ("плаван|бассейн|swim", "cardio", 7.0),
    ("силов|зал|штанга|гантел|качал|тренажер|gym|weight|strength", "strength", 5.5),
    ("кроссфит|hiit|табата|интервал", "hiit", 9.5),
    ("бокс|борьб|единобор|mma|box", "sport", 8.5),
    ("футбол|баскетбол|теннис|волейбол|падел", "sport", 7.2),
    ("йога|растяжк|пилатес|стретчинг|yoga|pilates", "mobility", 3.0),
    ("лыж|сноуборд|коньк", "sport", 7.0),
    ("эллипс|дорожк|степпер|гребл", "cardio", 7.0),
]

_INTENSITY_MULT = {"low": 0.8, "light": 0.8, "moderate": 1.0, "medium": 1.0, "high": 1.25, "vigorous": 1.25}


def _safe_float(val: Any) -> float:
    try:
        return round(float(val), 2)
    except (TypeError, ValueError):
        return 0.0


async def _search_local_cache(query: str) -> list[dict]:
    try:
        r = await _tools_client.get(f"{DIARY_SERVICE_URL}/api/foods/search", params={"q": query}, timeout=2.0)
        if r.status_code == 200:
            items = r.json().get("items", [])
            return [
                {
                    "source": it.get("source", "cache"),
                    "external_id": it.get("external_id", ""),
                    "name": it.get("name", ""),
                    "brand": it.get("brand", ""),
                    "kcal_per_100g": _safe_float(it.get("kcal_per_100g")),
                    "protein_100g": _safe_float(it.get("protein_100g")),
                    "fat_100g": _safe_float(it.get("fat_100g")),
                    "carbs_100g": _safe_float(it.get("carbs_100g")),
                }
                for it in items
                if _safe_float(it.get("kcal_per_100g")) > 0
            ]
    except Exception:
        pass
    return []


async def _cache_food_item(item: dict, raw: dict) -> None:
    try:
        await _tools_client.post(
            f"{DIARY_SERVICE_URL}/api/foods/cache",
            json={
                "source": item["source"],
                "external_id": str(item["external_id"]),
                "name": item["name"],
                "brand": item.get("brand", ""),
                "kcal_per_100g": item["kcal_per_100g"],
                "protein_100g": item["protein_100g"],
                "fat_100g": item["fat_100g"],
                "carbs_100g": item["carbs_100g"],
                "raw_payload": raw,
            },
            timeout=2.0,
        )
    except Exception:
        pass


async def _search_open_food_facts(query: str) -> list[tuple[dict, dict]]:
    results: list[tuple[dict, dict]] = []
    try:
        r = await _tools_client.get(
            "https://world.openfoodfacts.org/api/v2/search",
            params={
                "search_terms": query,
                "fields": "code,product_name,product_name_ru,brands,nutriments",
                "page_size": 5,
            },
            headers={"User-Agent": OFF_USER_AGENT},
            timeout=3.0,
        )
        if r.status_code != 200:
            return results
        tokens = [t.lower() for t in query.split() if len(t) >= 3]
        for p in r.json().get("products", []):
            nutr = p.get("nutriments") or {}
            kcal = _safe_float(nutr.get("energy-kcal_100g") or nutr.get("energy-kcal"))
            if kcal <= 0:
                continue
            name = (p.get("product_name_ru") or p.get("product_name") or "").strip()
            brand = (p.get("brands") or "").strip()
            if not name:
                continue
            haystack = f"{name} {brand}".lower()
            if tokens and not any(tok[:4] in haystack for tok in tokens):
                continue
            item = {
                "source": "openfoodfacts",
                "external_id": str(p.get("code") or name.lower()),
                "name": name,
                "brand": brand,
                "kcal_per_100g": kcal,
                "protein_100g": _safe_float(nutr.get("proteins_100g")),
                "fat_100g": _safe_float(nutr.get("fat_100g")),
                "carbs_100g": _safe_float(nutr.get("carbohydrates_100g")),
            }
            results.append((item, p))
    except Exception:
        pass
    return results


async def _search_usda(query: str) -> list[tuple[dict, dict]]:
    results: list[tuple[dict, dict]] = []
    try:
        r = await _tools_client.get(
            "https://api.nal.usda.gov/fdc/v1/foods/search",
            params={"query": query, "api_key": USDA_API_KEY, "pageSize": 5},
            timeout=3.0,
        )
        if r.status_code != 200:
            return results
        for f in r.json().get("foods", []):
            kcal = 0.0
            kj = 0.0
            protein = 0.0
            fat = 0.0
            carbs = 0.0
            for n in f.get("foodNutrients", []):
                nname = (n.get("nutrientName") or "").lower()
                unit = (n.get("unitName") or "").upper()
                val = _safe_float(n.get("value"))
                if "energy" in nname and val > 0:
                    if unit == "KCAL" and kcal <= 0:
                        kcal = val
                    elif unit == "KJ" and kj <= 0:
                        kj = val
                    elif unit == "" and kcal <= 0 and val <= 900:
                        kcal = val
                elif nname == "protein":
                    protein = val
                elif nname == "total lipid (fat)":
                    fat = val
                elif nname == "carbohydrate, by difference":
                    carbs = val
            if kcal <= 0 and kj > 0:
                kcal = round(kj / 4.184, 1)
            if kcal <= 0 or kcal > 900:
                continue
            item = {
                "source": "usda",
                "external_id": str(f.get("fdcId", "")),
                "name": (f.get("description") or "").strip(),
                "brand": (f.get("brandOwner") or f.get("brandName") or "").strip(),
                "kcal_per_100g": kcal,
                "protein_100g": protein,
                "fat_100g": fat,
                "carbs_100g": carbs,
            }
            results.append((item, f))
    except Exception:
        pass
    return results


def build_agent_tools(user_id: str) -> list:
    """Create lightweight in-process async tools bound to the user_id (zero subprocess spawning)."""

    @tool
    async def resolve_relative_date(phrase: str, timezone: str = "Europe/Kyiv") -> str:
        """Resolve a complex Russian relative date phrase (e.g. '3 дня назад', 'в прошлую пятницу') to YYYY-MM-DD."""
        try:
            tz = ZoneInfo(timezone)
        except Exception:
            tz = ZoneInfo("Europe/Kyiv")
        now = datetime.now(tz)
        low = phrase.lower().strip()
        delta = 0
        if "позавчера" in low:
            delta = -2
        elif "вчера" in low:
            delta = -1
        elif "завтра" in low:
            delta = 1
        else:
            m = re.search(r"(\d+)\s+дн", low)
            if m:
                delta = -int(m.group(1))
        target = now + timedelta(days=delta)
        return json.dumps({"entry_date": target.strftime("%Y-%m-%d"), "phrase": phrase}, ensure_ascii=False)

    @tool
    async def search_food_nutrition(query: str, english_query: str = "") -> str:
        """Search real nutrition per 100g in local cache, Open Food Facts, and USDA in parallel. Call at most once per product."""
        q = query.strip()
        en = (english_query or q).strip()

        cache_tasks = [_search_local_cache(q)]
        if en.lower() != q.lower():
            cache_tasks.append(_search_local_cache(en))
        cached_lists = await asyncio.gather(*cache_tasks)
        cached = [it for sub in cached_lists for it in sub]
        if cached:
            return json.dumps({"query": q, "results": cached[:4]}, ensure_ascii=False)

        off_res, usda_res = await asyncio.gather(
            _search_open_food_facts(q),
            _search_usda(en),
        )
        merged = (off_res[:3] + usda_res[:3])[:4]
        if merged:
            # Fire-and-forget cache write so it doesn't delay the LLM response
            for item, raw in merged[:2]:
                asyncio.create_task(_cache_food_item(item, raw))
            return json.dumps({"query": q, "results": [item for item, _ in merged]}, ensure_ascii=False)

        return json.dumps(
            {
                "query": q,
                "results": [],
                "note": "Совпадений нет — используй стандартные КБЖУ на 100 г (source='custom').",
            },
            ensure_ascii=False,
        )

    @tool
    async def estimate_workout_calories(
        activity: str,
        duration_min: int,
        weight_kg: float = 75.0,
        intensity: str = "moderate",
    ) -> str:
        """Estimate calories burned for a workout using MET formulas."""
        low = activity.lower()
        cat, met = "general", 5.0
        for pattern, c, m in _MET_TABLE:
            if re.search(pattern, low):
                cat, met = c, m
                break
        mult = _INTENSITY_MULT.get(intensity.lower(), 1.0)
        adj_met = round(met * mult, 2)
        burned = round(adj_met * 3.5 * float(weight_kg) / 200.0 * max(1, int(duration_min)), 1)
        return json.dumps(
            {
                "activity": activity,
                "category": cat,
                "duration_min": int(duration_min),
                "burned_kcal": burned,
                "met": adj_met,
            },
            ensure_ascii=False,
        )

    @tool
    async def get_diary_day(date: str) -> str:
        """Fetch a compact list of the user's existing foods and workouts (with exact UUID `id`) for YYYY-MM-DD."""
        if not user_id:
            return json.dumps({"error": "missing user context", "foods": [], "workouts": []})
        r = await _tools_client.get(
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

    return [resolve_relative_date, search_food_nutrition, estimate_workout_calories, get_diary_day]
