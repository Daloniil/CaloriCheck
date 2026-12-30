import asyncio
import json
from typing import Any

from app.clients.http import http_client
from app.config import DIARY_SERVICE_URL, OFF_USER_AGENT, USDA_API_KEY


def _safe_float(val: Any) -> float:
    try:
        return round(float(val), 2)
    except (TypeError, ValueError):
        return 0.0


async def _search_local_cache(query: str) -> list[dict]:
    try:
        r = await http_client.get(f"{DIARY_SERVICE_URL}/api/foods/search", params={"q": query}, timeout=2.0)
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
        await http_client.post(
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
        r = await http_client.get(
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
        r = await http_client.get(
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


async def search_food_nutrition_impl(query: str, english_query: str = "") -> str:
    """Search real nutrition per 100g in local cache, Open Food Facts, and USDA in parallel."""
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
