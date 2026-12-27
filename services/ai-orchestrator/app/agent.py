import json
import logging
import os
import re
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Annotated, Callable, TypedDict

from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_mcp_adapters.client import MultiServerMCPClient
from langchain_openai import ChatOpenAI
from langgraph.graph import END, StateGraph
from langgraph.graph.message import add_messages

from app.telemetry import TraceRecorder

logger = logging.getLogger("caloricheck.agent")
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


def _content_to_str(content) -> str:
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "") if isinstance(part, dict) else str(part)
            for part in content
        )
    return str(content or "")


async def run_nutrition_agent(
    text: str,
    timezone: str = "Europe/Kyiv",
    weight_kg: float = 75.0,
    user_id: str = "",
    trace: TraceRecorder | None = None,
    on_progress: Callable[[int, str], None] | None = None,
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
        tools_by_name = {t.name: t for t in tools}

        llm = ChatOpenAI(
            base_url=llm_base_url,
            api_key=llm_api_key,
            model=llm_model,
            temperature=0.1,
            timeout=180,
        ).bind_tools(tools)

        llm_turn = 0
        food_lookups = 0

        async def agent_node(state: AgentState):
            nonlocal llm_turn
            llm_turn += 1
            if on_progress:
                pct = min(74, 44 + (llm_turn - 1) * 8)
                lbl = "Анализирую запрос…" if llm_turn == 1 else "Обрабатываю данные…"
                on_progress(pct, lbl)
            t0 = time.monotonic()
            resp = await llm.ainvoke(state["messages"])
            dur_ms = int((time.monotonic() - t0) * 1000)

            if trace:
                tool_calls = getattr(resp, "tool_calls", None) or []
                content_str = _content_to_str(resp.content)
                await trace.add_step(
                    "llm_call",
                    f"LLM шаг #{llm_turn} ({llm_model})",
                    duration_ms=dur_ms,
                    input_payload={
                        "message_count": len(state["messages"]),
                        "model": llm_model,
                    },
                    output_payload={
                        "tool_calls": [
                            {"name": tc.get("name"), "args": tc.get("args")}
                            for tc in tool_calls
                        ],
                        "content_preview": content_str[:1500] if content_str else "",
                    },
                )
            return {"messages": [resp]}

        async def instrumented_tools_node(state: AgentState):
            last = state["messages"][-1]
            tool_calls = getattr(last, "tool_calls", None) or []
            out_messages: list[BaseMessage] = []

            for tc in tool_calls:
                name = tc.get("name", "unknown")
                args = tc.get("args", {})
                tc_id = tc.get("id", "")
                if on_progress:
                    if name in ("resolve_relative_date", "get_current_datetime"):
                        on_progress(46, "Определяю дату…")
                    elif name == "get_diary_day":
                        on_progress(50, "Читаю записи дня…")
                    elif name == "search_food_nutrition":
                        nonlocal food_lookups
                        food_lookups += 1
                        on_progress(min(68, 52 + food_lookups * 5), "Ищу калорийность…")
                    elif name == "calculate_portion":
                        on_progress(72, "Считаю порции и БЖУ…")
                    elif name == "estimate_workout_calories":
                        on_progress(66, "Считаю тренировку…")
                tool = tools_by_name.get(name)
                t0 = time.monotonic()
                if not tool:
                    err_msg = f"Unknown tool: {name}"
                    out_messages.append(ToolMessage(content=err_msg, tool_call_id=tc_id, name=name))
                    if trace:
                        await trace.add_step(
                            "tool_call",
                            f"MCP: {name}",
                            status="error",
                            duration_ms=0,
                            input_payload=args,
                            error_text=err_msg,
                        )
                    continue

                try:
                    raw_out = await tool.ainvoke(args)
                    dur_ms = int((time.monotonic() - t0) * 1000)
                    out_str = _content_to_str(raw_out)
                    out_messages.append(ToolMessage(content=out_str, tool_call_id=tc_id, name=name))
                    if trace:
                        try:
                            parsed_out = json.loads(out_str)
                        except Exception:
                            parsed_out = {"result": out_str[:3000]}
                        await trace.add_step(
                            "tool_call",
                            f"MCP: {name}",
                            status="ok",
                            duration_ms=dur_ms,
                            input_payload=args,
                            output_payload=parsed_out,
                        )
                except Exception as exc:
                    dur_ms = int((time.monotonic() - t0) * 1000)
                    err_str = f"Tool error: {exc}"
                    out_messages.append(ToolMessage(content=err_str, tool_call_id=tc_id, name=name))
                    if trace:
                        await trace.add_step(
                            "tool_call",
                            f"MCP: {name}",
                            status="error",
                            duration_ms=dur_ms,
                            input_payload=args,
                            error_text=err_str,
                        )
            return {"messages": out_messages}

        def should_continue(state: AgentState):
            last = state["messages"][-1]
            if getattr(last, "tool_calls", None):
                return "tools"
            return END

        graph = StateGraph(AgentState)
        graph.add_node("agent", agent_node)
        graph.add_node("tools", instrumented_tools_node)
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

        final_content = _content_to_str(result["messages"][-1].content)

        try:
            parsed = _extract_json(final_content)
            if on_progress:
                on_progress(78, "Формирую запись…")
            if trace:
                await trace.add_step(
                    "llm_parse",
                    "Структурированный ответ LLM",
                    status="ok",
                    output_payload=parsed,
                )
        except Exception as exc:
            logger.warning("JSON extraction failed (%s). Raw output: %s", exc, final_content[:500])
            if trace:
                await trace.add_step(
                    "llm_parse",
                    "Ошибка разбора JSON ответа",
                    status="error",
                    output_payload={"raw_output": final_content[:2000]},
                    error_text=str(exc),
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
                "raw_model_output": final_content,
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
