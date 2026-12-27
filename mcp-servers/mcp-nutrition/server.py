import asyncio
import os
from typing import Any
import httpx
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("mcp-nutrition")

OFF_USER_AGENT = os.getenv("OFF_USER_AGENT", "CaloriCheck/1.0 (local-selfhosted)")
USDA_API_KEY = os.getenv("USDA_API_KEY", "DEMO_KEY")
DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082")


def _safe_float(val: Any) -> float:
    try:
        return round(float(val), 2)
    except (TypeError, ValueError):
        return 0.0


async def _search_local_cache(client: httpx.AsyncClient, query: str) -> list[dict]:
    try:
        r = await client.get(f"{DIARY_SERVICE_URL}/api/foods/search", params={"q": query}, timeout=2.5)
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


async def _cache_food_item(client: httpx.AsyncClient, item: dict, raw: dict) -> None:
    try:
        payload = {
            "source": item["source"],
            "external_id": str(item["external_id"]),
            "name": item["name"],
            "brand": item.get("brand", ""),
            "kcal_per_100g": item["kcal_per_100g"],
            "protein_100g": item["protein_100g"],
            "fat_100g": item["fat_100g"],
            "carbs_100g": item["carbs_100g"],
            "raw_payload": raw,
        }
        await client.post(f"{DIARY_SERVICE_URL}/api/foods/cache", json=payload, timeout=2.5)
    except Exception:
        pass


async def _search_open_food_facts(client: httpx.AsyncClient, query: str) -> list[tuple[dict, dict]]:
    results: list[tuple[dict, dict]] = []
    try:
        r = await client.get(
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
            # Filter out completely unrelated OFF fallback items (e.g. "Fromage Blanc Nature" for cider)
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


async def _search_usda(client: httpx.AsyncClient, query: str) -> list[tuple[dict, dict]]:
    results: list[tuple[dict, dict]] = []
    try:
        r = await client.get(
            "https://api.nal.usda.gov/fdc/v1/foods/search",
            params={
                "query": query,
                "api_key": USDA_API_KEY,
                "pageSize": 5,
            },
            timeout=3.0,
        )
        if r.status_code != 200:
            return results
        for f in r.json().get("foods", []):
            nutrients = {n.get("nutrientName", "").lower(): _safe_float(n.get("value")) for n in f.get("foodNutrients", [])}
            kcal = nutrients.get("energy", 0.0)
            if kcal <= 0:
                for k, v in nutrients.items():
                    if "energy" in k and v > 0:
                        kcal = v
                        break
            if kcal <= 0:
                continue
            item = {
                "source": "usda",
                "external_id": str(f.get("fdcId", "")),
                "name": (f.get("description") or "").strip(),
                "brand": (f.get("brandName") or f.get("brandOwner") or "").strip(),
                "kcal_per_100g": kcal,
                "protein_100g": nutrients.get("protein", 0.0),
                "fat_100g": nutrients.get("total lipid (fat)", 0.0),
                "carbs_100g": nutrients.get("carbohydrate, by difference", 0.0),
            }
            results.append((item, f))
    except Exception:
        pass
    return results


@mcp.tool()
async def search_food_nutrition(query: str, english_query: str = "") -> dict:
    """Search real food products and nutrition per 100g in local cache, Open Food Facts API v2, and USDA FoodData Central.
    Call ONCE per ingredient. Pass `query` in Russian and `english_query` in English."""
    async with httpx.AsyncClient() as client:
        usda_q = english_query.strip() if english_query.strip() else query
        cached_ru, cached_en = await asyncio.gather(
            _search_local_cache(client, query),
            _search_local_cache(client, usda_q) if usda_q.lower() != query.lower() else asyncio.sleep(0, result=[]),
        )
        seen: set[str] = set()
        cached: list[dict] = []
        for it in (cached_ru + (cached_en or [])):
            key = f"{it['source']}:{it['external_id']}"
            if key not in seen:
                seen.add(key)
                cached.append(it)
        if len(cached) >= 2:
            return {"query": query, "results": cached[:5]}

        off_res, usda_res = await asyncio.gather(
            _search_open_food_facts(client, query),
            _search_usda(client, usda_q),
        )

        combined: list[dict] = list(cached)
        to_cache = off_res[:3] + usda_res[:3]
        for item, _ in to_cache:
            combined.append(item)

        if to_cache:
            await asyncio.gather(*(_cache_food_item(client, item, raw) for item, raw in to_cache))

        if not combined:
            return {
                "query": query,
                "results": [],
                "note": "Совпадений во внешней базе нет. НЕ делай повторных поисков — используй стандартные справочные КБЖУ на 100 г с source='custom'.",
            }
        return {"query": query, "results": combined[:6]}


@mcp.tool()
def calculate_portion(
    kcal_per_100g: float,
    protein_100g: float,
    fat_100g: float,
    carbs_100g: float,
    grams: float,
) -> dict:
    """Accurately compute calories and macros for a given portion weight in grams."""
    factor = max(grams, 0.0) / 100.0
    return {
        "grams": round(grams, 1),
        "kcal": round(kcal_per_100g * factor, 1),
        "protein_g": round(protein_100g * factor, 1),
        "fat_g": round(fat_100g * factor, 1),
        "carbs_g": round(carbs_100g * factor, 1),
    }


if __name__ == "__main__":
    mcp.run()
