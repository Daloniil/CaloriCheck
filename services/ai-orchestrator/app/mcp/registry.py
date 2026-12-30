import json
import logging
from typing import Literal

from langchain_mcp_adapters.client import MultiServerMCPClient

from app.core.config import INTERNAL_API_SECRET, MCP_SERVICE_URL
from app.core.runtime import content_to_str

logger = logging.getLogger("caloricheck.mcp")

AgentRole = Literal["voice_logger", "coach", "report_analytics"]

ROLE_TOOLSETS: dict[AgentRole, set[str]] = {
    "voice_logger": {
        "resolve_relative_date",
        "search_food_nutrition",
        "estimate_workout_calories",
        "get_diary_day",
    },
    "coach": {
        "resolve_relative_date",
        "search_food_nutrition",
        "estimate_workout_calories",
        "get_diary_day",
        "get_history_summary",
        "log_meal",
        "log_workout",
        "delete_diary_entry",
        "get_user_profile",
        "update_user_goals",
        "get_progress_reports",
    },
    "report_analytics": {
        "get_period_analytics",
    },
}


def _build_mcp_headers(user_id: str) -> dict[str, str]:
    headers: dict[str, str] = {}
    if user_id:
        headers["X-User-ID"] = user_id
    if INTERNAL_API_SECRET:
        headers["X-Internal-Secret"] = INTERNAL_API_SECRET
    return headers


async def load_tools_for_role(role: AgentRole, user_id: str) -> list:
    """Load only the MCP tools authorized for the given agent role from unified mcp-service."""
    client = MultiServerMCPClient(
        {
            "caloricheck": {
                "transport": "streamable_http",
                "url": MCP_SERVICE_URL,
                "headers": _build_mcp_headers(user_id),
            }
        }
    )
    all_tools = await client.get_tools()
    allowed = ROLE_TOOLSETS[role]
    return [t for t in all_tools if t.name in allowed]


async def call_mcp_tool_json(
    role: AgentRole,
    tool_name: str,
    args: dict,
    user_id: str,
) -> dict:
    """Programmatically invoke a single MCP tool and parse its JSON response."""
    tools = await load_tools_for_role(role, user_id)
    target = next((t for t in tools if t.name == tool_name), None)
    if target is None:
        raise RuntimeError(f"MCP tool '{tool_name}' not available for role '{role}'")
    raw = await target.ainvoke(args)
    text = content_to_str(raw)
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else {"data": parsed}
    except Exception:
        return {"raw": text}
