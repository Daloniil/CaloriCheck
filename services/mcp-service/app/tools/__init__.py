from mcp.server.fastmcp import Context, FastMCP

from app.clients.http import extract_user_id
from app.tools.datetime_tools import resolve_relative_date_impl
from app.tools.diary import (
    delete_diary_entry_impl,
    get_diary_day_impl,
    get_history_summary_impl,
    log_meal_impl,
    log_workout_impl,
)
from app.tools.nutrition import search_food_nutrition_impl
from app.tools.profile import get_user_profile_impl, update_user_goals_impl
from app.tools.reports import get_period_analytics_impl, get_progress_reports_impl
from app.tools.workouts import estimate_workout_calories_impl


def register_all_tools(mcp: FastMCP) -> None:
    """Register all CaloriCheck domain MCP tools into the unified FastMCP server."""

    @mcp.tool()
    async def resolve_relative_date(phrase: str, timezone: str = "Europe/Kyiv") -> str:
        """Resolve a complex Russian relative date phrase (e.g. '3 дня назад', 'в прошлую пятницу') to YYYY-MM-DD."""
        return await resolve_relative_date_impl(phrase=phrase, timezone=timezone)

    @mcp.tool()
    async def search_food_nutrition(query: str, english_query: str = "") -> str:
        """Search real nutrition per 100g in local cache, Open Food Facts, and USDA in parallel. Always pass `english_query` in English (e.g. query='крылышки KFC', english_query='KFC chicken wings') for accurate USDA lookup. Call at most once per product."""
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
        """Fetch a compact list of the user's existing foods, workouts, and summary (with exact UUID `id`) for YYYY-MM-DD."""
        return await get_diary_day_impl(date=date, user_id=extract_user_id(ctx))

    @mcp.tool()
    async def get_history_summary(days: int = 7, timezone: str = "Europe/Kyiv", ctx: Context | None = None) -> str:
        """Получить сводку калорий, БЖУ и тренировок за последние N дней (от 1 до 30)."""
        return await get_history_summary_impl(days=days, user_id=extract_user_id(ctx), timezone=timezone)

    @mcp.tool()
    async def log_meal(
        name: str,
        grams: float,
        kcal_100g: float,
        protein_100g: float,
        fat_100g: float,
        carbs_100g: float,
        entry_date: str = "",
        timezone: str = "Europe/Kyiv",
        ctx: Context | None = None,
    ) -> str:
        """Записать съеденное блюдо или продукт в дневник пользователя."""
        return await log_meal_impl(
            user_id=extract_user_id(ctx),
            name=name,
            grams=grams,
            kcal_100g=kcal_100g,
            protein_100g=protein_100g,
            fat_100g=fat_100g,
            carbs_100g=carbs_100g,
            entry_date=entry_date,
            timezone=timezone,
        )

    @mcp.tool()
    async def log_workout(
        title: str,
        duration_min: int,
        burned_kcal: float,
        category: str = "general",
        entry_date: str = "",
        timezone: str = "Europe/Kyiv",
        ctx: Context | None = None,
    ) -> str:
        """Записать тренировку в дневник пользователя."""
        return await log_workout_impl(
            user_id=extract_user_id(ctx),
            title=title,
            duration_min=duration_min,
            burned_kcal=burned_kcal,
            category=category,
            entry_date=entry_date,
            timezone=timezone,
        )

    @mcp.tool()
    async def delete_diary_entry(
        entry_id: str,
        entry_kind: str = "meal",
        title: str = "запись",
        entry_date: str = "",
        timezone: str = "Europe/Kyiv",
        ctx: Context | None = None,
    ) -> str:
        """Удалить запись о еде (`entry_kind='meal'`) или тренировке (`entry_kind='workout'`) по её UUID."""
        return await delete_diary_entry_impl(
            user_id=extract_user_id(ctx),
            entry_id=entry_id,
            entry_kind=entry_kind,
            title=title,
            entry_date=entry_date,
            timezone=timezone,
        )

    @mcp.tool()
    async def get_user_profile(ctx: Context) -> str:
        """Получить текущий профиль и цели пользователя (вес, рост, возраст, BMR, TDEE, дневная норма)."""
        return await get_user_profile_impl(user_id=extract_user_id(ctx))

    @mcp.tool()
    async def update_user_goals(
        weight_kg: float | None = None,
        height_cm: float | None = None,
        age: int | None = None,
        activity_level: str | None = None,
        goal_deficit_kcal: int | None = None,
        ctx: Context | None = None,
    ) -> str:
        """Обновить цели/параметры пользователя: вес, рост, возраст, активность или целевой дефицит калорий."""
        return await update_user_goals_impl(
            user_id=extract_user_id(ctx),
            weight_kg=weight_kg,
            height_cm=height_cm,
            age=age,
            activity_level=activity_level,
            goal_deficit_kcal=goal_deficit_kcal,
        )

    @mcp.tool()
    async def get_progress_reports(limit: int = 3, ctx: Context | None = None) -> str:
        """Прочитать сохранённые полные AI-разборы питания и прогресса пользователя из журнала (от 1 до 10)."""
        return await get_progress_reports_impl(user_id=extract_user_id(ctx), limit=limit)

    @mcp.tool()
    async def get_period_analytics(
        period_days: int = 14,
        timezone: str = "Europe/Kyiv",
        ctx: Context | None = None,
    ) -> str:
        """Рассчитать точную аналитику питания, БЖУ, стабильности, будни vs выходные и тренировок за 7, 14 или 30 дней."""
        return await get_period_analytics_impl(
            user_id=extract_user_id(ctx),
            period_days=period_days,
            timezone=timezone,
        )
