import contextlib

from mcp.server.fastmcp import Context, FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route

from app.client import http_client
from app.datetime_tools import resolve_relative_date_impl
from app.diary_tools import get_diary_day_impl
from app.nutrition_tools import search_food_nutrition_impl
from app.workout_tools import estimate_workout_calories_impl

mcp = FastMCP(
    name="caloricheck-mcp-service",
    stateless_http=True,
    json_response=True,
    transport_security=TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=["mcp-service:*", "localhost:*", "127.0.0.1:*"],
    ),
)


@mcp.tool()
async def resolve_relative_date(phrase: str, timezone: str = "Europe/Kyiv") -> str:
    """Resolve a complex Russian relative date phrase (e.g. '3 дня назад', 'в прошлую пятницу') to YYYY-MM-DD."""
    return await resolve_relative_date_impl(phrase=phrase, timezone=timezone)


@mcp.tool()
async def search_food_nutrition(query: str, english_query: str = "") -> str:
    """Search real nutrition per 100g in local cache, Open Food Facts, and USDA in parallel. Call at most once per product."""
    return await search_food_nutrition_impl(query=query, english_query=english_query)


@mcp.tool()
async def estimate_workout_calories(
    activity: str,
    duration_min: int,
    weight_kg: float = 75.0,
    intensity: str = "moderate",
) -> str:
    """Estimate calories burned for a workout using MET formulas."""
    return await estimate_workout_calories_impl(
        activity=activity,
        duration_min=duration_min,
        weight_kg=weight_kg,
        intensity=intensity,
    )


@mcp.tool()
async def get_diary_day(date: str, ctx: Context) -> str:
    """Fetch a compact list of the user's existing foods and workouts (with exact UUID `id`) for YYYY-MM-DD."""
    user_id = ""
    try:
        req = ctx.request_context.request
        if req is not None:
            user_id = req.headers.get("x-user-id", "").strip()
    except Exception:
        user_id = ""
    return await get_diary_day_impl(date=date, user_id=user_id)


async def health(_request):
    return JSONResponse({"status": "ok", "service": "mcp-service"})


@contextlib.asynccontextmanager
async def lifespan(_app: Starlette):
    async with mcp.session_manager.run():
        yield
    await http_client.aclose()


# FastMCP mounts its streamable HTTP route at `/mcp` inside streamable_http_app()
app = Starlette(
    routes=[
        Route("/health", health, methods=["GET"]),
        Mount("/", app=mcp.streamable_http_app()),
    ],
    lifespan=lifespan,
)
