import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Annotated, TypedDict

from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage
from langchain_mcp_adapters.client import MultiServerMCPClient
from langchain_openai import ChatOpenAI
from langgraph.graph import END, StateGraph
from langgraph.graph.message import add_messages
from langgraph.prebuilt import ToolNode

MCP_ROOT = Path(__file__).resolve().parents[1] / "mcp-servers"

SYSTEM_PROMPT = """Ты — умный ИИ-нутрициолог и фитнес-ассистент приложения CaloriCheck.
Пользователь голосом может:
- ДОБАВЛЯТЬ еду и тренировки за любой день («сегодня», «вчера», «позавчера» и т.д.)
- РЕДАКТИРОВАТЬ существующие продукты, приёмы пищи или тренировки («измени вес гречки за вчера на 250 г», «замени курицу на индейку», «поменяй время бега на 50 минут»)
- УДАЛЯТЬ существующие продукты, приёмы пищи или тренировки («удали банан за сегодня», «убери вчерашнюю тренировку»)

Твоя задача:
1. ОБЯЗАТЕЛЬНО вызови `resolve_relative_date` (или `get_current_datetime`), чтобы точно определить дату `entry_date` (YYYY-MM-DD) в часовом поясе пользователя.
2. ТОЛЬКО если пользователь просит ИЗМЕНИТЬ, ЗАМЕНИТЬ или УДАЛИТЬ существующую запись:
   - Вызови `get_diary_day(date=entry_date)`, чтобы увидеть реальные записи пользователя и их точные `id`.
   - Если удаляется конкретный продукт внутри приёма пищи, в котором есть и другие продукты — верни `meal_updates` с оставшимися `items`. Если удаляется весь приём пищи — добавь его `id` в `meal_deletes`.
   - Если меняется вес или продукт — пересчитай КБЖУ и верни обновлённый список `items` в `meal_updates` с точным `id`.
   - Если меняется или удаляется тренировка — используй `workout_updates` или `workout_deletes` с точным `id`.
3. Если пользователь ДОБАВЛЯЕТ новую еду или тренировку (НЕ вызывай `get_diary_day`!):
   - Для каждого продукта вызови `search_food_nutrition(query=..., english_query=...)` МАКСИМУМ 1 РАЗ. Если база вернула пустой список — НЕ повторяй поиск с синонимами, сразу используй стандартные справочные КБЖУ (`source: "custom"`).
   - Вызови `calculate_portion` (или аккуратно посчитай по формуле `значение_на_100г * граммы / 100`).
   - Для тренировки вызови `estimate_workout_calories`.
4. ЯЗЫК НАЗВАНИЙ (ОБЯЗАТЕЛЬНО):
   - ВСЕ поля `title` и `items[].name` ВСЕГДА пиши красиво и естественно на РУССКОМ языке (с заглавной буквы, без КАПСЛОКА).
   - Если внешняя база (например USDA) вернула английское название вроде `"CUCUMBER, WITH PEEL, RAW"` или `"CHEESE, CHEDDAR"` — ОБЯЗАТЕЛЬНО переведи его на русский (`"Огурец свежий"`, `"Сыр чеддер"`, `"Помидоры свежие"`). Никаких английских названий в `items[].name` и `title`!
5. Верни ТОЛЬКО валидный JSON строго следующей структуры (пустые массивы оставляй `[]`):
{
  "entry_date": "YYYY-MM-DD",
  "date_label": "Сегодня, 25 дек",
  "meals": [
    {
      "meal_type": "breakfast | lunch | dinner | snack | meal",
      "title": "Краткое название приёма пищи",
      "items": [
        {
          "name": "Реальное название продукта",
          "brand": "",
          "source": "openfoodfacts | usda | custom",
          "grams": 150,
          "kcal": 247.5,
          "protein_g": 46.5,
          "fat_g": 5.4,
          "carbs_g": 0.0,
          "kcal_100g": 165.0,
          "protein_100g": 31.0,
          "fat_100g": 3.6,
          "carbs_100g": 0.0
        }
      ]
    }
  ],
  "workouts": [
    {
      "title": "Бег",
      "category": "cardio | strength | hiit | sport | mobility | general",
      "duration_min": 40,
      "burned_kcal": 410.0,
      "metadata": {"met": 8.5, "intensity": "moderate"}
    }
  ],
  "meal_updates": [
    {
      "id": "UUID-существующей-записи",
      "meal_type": "lunch",
      "title": "Обновлённое название",
      "change_summary": "Вес гречки изменён со 150 г на 250 г",
      "items": []
    }
  ],
  "meal_deletes": [
    {
      "id": "UUID-существующей-записи",
      "title": "Название удаляемого приёма пищи"
    }
  ],
  "workout_updates": [
    {
      "id": "UUID-существующей-тренировки",
      "title": "Бег",
      "category": "cardio",
      "duration_min": 50,
      "burned_kcal": 512.0,
      "metadata": {"met": 8.5, "intensity": "moderate"},
      "change_summary": "Длительность изменена на 50 мин"
    }
  ],
  "workout_deletes": [
    {
      "id": "UUID-существующей-тренировки",
      "title": "Бег"
    }
  ],
  "assistant_note": "Краткий комментарий на русском (1 предложение)"
}
"""


class AgentState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]


def _extract_json(text: str) -> dict:
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, flags=re.DOTALL)
    if fence:
        cleaned = fence.group(1)
    else:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end != -1 and end > start:
            cleaned = cleaned[start : end + 1]
    return json.loads(cleaned)


async def run_nutrition_agent(
    text: str,
    timezone: str = "Europe/Kyiv",
    weight_kg: float = 75.0,
    user_id: str = "",
) -> dict:
    llm_base_url = os.getenv("LLM_BASE_URL", "http://host.docker.internal:1234/v1")
    llm_api_key = os.getenv("LLM_API_KEY", "lm-studio")
    llm_model = os.getenv("LLM_MODEL", "qwen3.5-35b-a3b")

    mcp_config = {
        "datetime": {
            "command": sys.executable,
            "args": [str(MCP_ROOT / "mcp-datetime" / "server.py")],
            "transport": "stdio",
        },
        "nutrition": {
            "command": sys.executable,
            "args": [str(MCP_ROOT / "mcp-nutrition" / "server.py")],
            "transport": "stdio",
            "env": {**os.environ},
        },
        "workout": {
            "command": sys.executable,
            "args": [str(MCP_ROOT / "mcp-workout" / "server.py")],
            "transport": "stdio",
        },
        "diary": {
            "command": sys.executable,
            "args": [str(MCP_ROOT / "mcp-diary" / "server.py")],
            "transport": "stdio",
            "env": {
                **os.environ,
                "CALORICHECK_USER_ID": user_id,
            },
        },
    }

    async with MultiServerMCPClient(mcp_config) as client:
        tools = client.get_tools()

        llm = ChatOpenAI(
            base_url=llm_base_url,
            api_key=llm_api_key,
            model=llm_model,
            temperature=0.1,
            timeout=180,
        ).bind_tools(tools)

        async def agent_node(state: AgentState):
            resp = await llm.ainvoke(state["messages"])
            return {"messages": [resp]}

        def should_continue(state: AgentState):
            last = state["messages"][-1]
            if getattr(last, "tool_calls", None):
                return "tools"
            return END

        graph = StateGraph(AgentState)
        graph.add_node("agent", agent_node)
        graph.add_node("tools", ToolNode(tools))
        graph.set_entry_point("agent")
        graph.add_conditional_edges("agent", should_continue, {"tools": "tools", END: END})
        graph.add_edge("tools", "agent")
        app = graph.compile()

        user_prompt = (
            f"Часовой пояс пользователя: {timezone}\n"
            f"Вес пользователя: {weight_kg} кг\n"
            f"Запрос пользователя: {text}"
        )

        result = await app.ainvoke(
            {
                "messages": [
                    SystemMessage(content=SYSTEM_PROMPT),
                    HumanMessage(content=user_prompt),
                ]
            },
            config={"recursion_limit": 35},
        )

        final_content = result["messages"][-1].content
        if isinstance(final_content, list):
            final_content = "\n".join(
                part.get("text", "") if isinstance(part, dict) else str(part)
                for part in final_content
            )

        try:
            parsed = _extract_json(str(final_content))
        except Exception as exc:
            import logging
            logging.getLogger("caloricheck.agent").warning(
                "JSON extraction failed (%s). Raw output: %s", exc, str(final_content)[:500]
            )
            parsed = {
                "entry_date": datetime.now().strftime("%Y-%m-%d"),
                "date_label": "Сегодня",
                "meals": [],
                "workouts": [],
                "meal_updates": [],
                "meal_deletes": [],
                "workout_updates": [],
                "workout_deletes": [],
                "assistant_note": "Не удалось структурировать ответ модели. Попробуй переформулировать.",
                "raw_model_output": str(final_content),
            }

        parsed.setdefault("meals", [])
        parsed.setdefault("workouts", [])
        parsed.setdefault("meal_updates", [])
        parsed.setdefault("meal_deletes", [])
        parsed.setdefault("workout_updates", [])
        parsed.setdefault("workout_deletes", [])
        parsed.setdefault("entry_date", datetime.now().strftime("%Y-%m-%d"))
        parsed.setdefault("date_label", parsed["entry_date"])
        parsed.setdefault("assistant_note", "")
        parsed["transcript"] = text
        return parsed
