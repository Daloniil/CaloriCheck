import os
import httpx
from mcp.server.fastmcp import FastMCP

mcp = FastMCP("mcp-diary")

DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082")
USER_ID = os.getenv("CALORICHECK_USER_ID", "")


@mcp.tool()
async def get_diary_day(date: str) -> dict:
    """Fetch the user's existing meal entries and workout entries (including their exact UUID `id` and `items`) for a specific date YYYY-MM-DD.
    ALWAYS call this before editing or deleting any meal, product, or workout!"""
    if not USER_ID:
        return {"error": "missing user context", "meals": [], "workouts": []}

    async with httpx.AsyncClient() as client:
        r = await client.get(
            f"{DIARY_SERVICE_URL}/api/diary/day",
            params={"date": date},
            headers={"X-User-ID": USER_ID},
            timeout=5.0,
        )
        if r.status_code != 200:
            return {"error": f"diary-service returned {r.status_code}", "meals": [], "workouts": []}
        return r.json()


if __name__ == "__main__":
    mcp.run()
