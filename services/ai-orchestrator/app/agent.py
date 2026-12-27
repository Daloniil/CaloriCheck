import asyncio
import json
import logging
import os
import re
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated, Callable, TypedDict
from zoneinfo import ZoneInfo

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_mcp_adapters.client import MultiServerMCPClient
from langchain_openai import ChatOpenAI
from langgraph.graph import END, StateGraph
from langgraph.graph.message import add_messages

from app.pipeline import normalize_and_check_math
from app.telemetry import TraceRecorder

logger = logging.getLogger("caloricheck.agent")
MCP_ROOT = Path(__file__).resolve().parents[1] / "mcp-servers"

SYSTEM_PROMPT = """Ты — быстрый ИИ-нутрициолог и фитнес-ассистент приложения CaloriCheck.
Пользователь может:
- ДОБАВЛЯТЬ еду и тренировки за любой день («сегодня», «вчера», «позавчера» и т.д.)
- РЕДАКТИРОВАТЬ или УДАЛЯТЬ существующие записи.

ПРАВИЛА СКОРОСТИ И ТОЧНОСТИ:
1. ДАТА: Точные даты «сегодня», «вчера», «позавчера» уже даны тебе в запросе пользователя! Вызывай `resolve_relative_date` ТОЛЬКО для сложных дат (например «в прошлый вторник» или «5 дней назад»). Для «сегодня/вчера/позавчера» НЕ вызывай тул даты.
2. РЕДАКТИРОВАНИЕ/УДАЛЕНИЕ:
   - Вызывай `get_diary_day(date=entry_date)` ТОЛЬКО если пользователь просит изменить, заменить или удалить существующую запись.
   - Если удаляется 1 продукт из приёма пищи, в котором есть другие продукты — верни этот приём пищи в `meal_updates` с его `id` и оставшимися `items`. Если удаляется единственный продукт или весь приём пищи — добавь его `id` в `meal_deletes`.
   - Если пользователь одновременно просит удалить/изменить старое И добавить новое — используй соответствующие поля (`meal_deletes`, `meal_updates`, `meals`) в одном JSON.
3. ПОИСК ПРОДУКТОВ (СТРОГО ЗА 1 БАТЧ):
   - Если в запросе несколько продуктов — вызови `search_food_nutrition(query=..., english_query=...)` ДЛЯ ВСЕХ продуктов СРАЗУ В ОДНОМ ШАГЕ (параллельно), МАКСИМУМ 1 РАЗ на продукт!
   - НИКОГДА не повторяй поиск с синонимами, если продукт не найден — сразу используй точные справочные КБЖУ (`source: "custom"`).
   - Для порции укажи `grams` и значения на 100 г (`kcal_100g`, `protein_100g`, `fat_100g`, `carbs_100g`), а также `kcal`, `protein_g`, `fat_g`, `carbs_g` (`значение_на_100г * grams / 100`).
   - Для тренировки вызови `estimate_workout_calories`.
4. ЯЗЫК НАЗВАНИЙ (ОБЯЗАТЕЛЬНО):
   - ВСЕ поля `title` и `items[].name` ВСЕГДА пиши красиво на РУССКОМ языке (с заглавной буквы, без КАПСЛОКА и без английских слов из USDA).
5. Верни ТОЛЬКО валидный JSON следующей структуры (пустые массивы оставляй `[]`):
{
  "entry_date": "YYYY-MM-DD",
  "date_label": "Сегодня, 27 дек",
  "meals": [
    {
      "meal_type": "breakfast | lunch | dinner | snack | meal",
      "title": "Краткое название приёма пищи",
      "items": [
        {
          "name": "Название продукта на русском",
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
  "meal_updates": [],
  "meal_deletes": [],
  "workout_updates": [],
  "workout_deletes": [],
  "assistant_note": "Краткий комментарий на русском (1 предложение)"
}
"""

_MONTHS_RU = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]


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


def _build_date_context(timezone: str) -> tuple[str, str]:
    try:
        tz = ZoneInfo(timezone)
    except Exception:
        tz = ZoneInfo("Europe/Kyiv")
    now = datetime.now(tz)
    today = now.strftime("%Y-%m-%d")
    yesterday = (now - timedelta(days=1)).strftime("%Y-%m-%d")
    day_before = (now - timedelta(days=2)).strftime("%Y-%m-%d")
    label = f"Сегодня, {now.day} {_MONTHS_RU[now.month - 1]}"
    ctx = (
        f"Текущее время: {now.strftime('%Y-%m-%d %H:%M')} ({timezone})\n"
        f"сегодня = {today} ({label}), вчера = {yesterday}, позавчера = {day_before}"
    )
    return today, ctx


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
    today_iso, date_ctx = _build_date_context(timezone)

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
        # Exclude calculate_portion so the LLM never wastes 30+ tool calls on simple arithmetic
        # (portion math is deterministically computed in Python in < 0.1ms).
        tools = [t for t in client.get_tools() if t.name != "calculate_portion"]
        tools_by_name = {t.name: t for t in tools}

        base_llm = ChatOpenAI(
            base_url=llm_base_url,
            api_key=llm_api_key,
            model=llm_model,
            temperature=0.1,
            timeout=55,
            max_retries=0,
        )
        llm = base_llm.bind_tools(tools)

        llm_turn = 0
        food_search_cache: dict[str, str] = {}
        food_search_count = 0
        MAX_FOOD_SEARCHES = 16

        async def agent_node(state: AgentState):
            nonlocal llm_turn
            llm_turn += 1
            if on_progress:
                pct = min(75, 44 + (llm_turn - 1) * 14)
                lbl = "Анализирую запрос…" if llm_turn == 1 else "Формирую итоговый расчёт…"
                on_progress(pct, lbl)
            t0 = time.monotonic()
            used_fallback = False
            try:
                resp = await llm.ainvoke(state["messages"])
            except Exception as exc:
                # If Qwen enters a long <think> loop and times out, immediately recover with a fast non-thinking final JSON call
                logger.warning("LLM turn #%d failed (%s); falling back to fast non-thinking JSON completion", llm_turn, exc)
                used_fallback = True
                fallback_msgs = list(state["messages"]) + [
                    HumanMessage(
                        content="Все нужные данные уже собраны. Не вызывай больше инструменты — сразу верни финальный валидный JSON по схеме."
                    ),
                    AIMessage(content="<think>\n\n</think>\n"),
                ]
                resp = await base_llm.ainvoke(fallback_msgs)
            dur_ms = int((time.monotonic() - t0) * 1000)

            if trace:
                tool_calls = getattr(resp, "tool_calls", None) or []
                content_str = _content_to_str(resp.content)
                await trace.add_step(
                    "llm_call",
                    f"LLM шаг #{llm_turn} ({llm_model})" + (" [fast-recovery]" if used_fallback else ""),
                    status="warn" if used_fallback else "ok",
                    duration_ms=dur_ms,
                    input_payload={
                        "message_count": len(state["messages"]),
                        "model": llm_model,
                        "used_fallback": used_fallback,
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

        async def _execute_single_tool(tc: dict) -> tuple[ToolMessage, dict]:
            nonlocal food_search_count
            name = tc.get("name", "unknown")
            args = tc.get("args", {})
            tc_id = tc.get("id", "")
            tool = tools_by_name.get(name)
            t0 = time.monotonic()

            if not tool:
                err_msg = f"Unknown tool: {name}"
                return (
                    ToolMessage(content=err_msg, tool_call_id=tc_id, name=name),
                    {"name": name, "args": args, "status": "error", "dur_ms": 0, "error": err_msg},
                )

            # Deduplicate & cap food nutrition lookups so the LLM cannot loop
            if name == "search_food_nutrition":
                cache_key = (
                    f"{str(args.get('query', '')).strip().lower()}|"
                    f"{str(args.get('english_query', '')).strip().lower()}"
                )
                if cache_key in food_search_cache:
                    cached_out = food_search_cache[cache_key]
                    return (
                        ToolMessage(content=cached_out, tool_call_id=tc_id, name=name),
                        {"name": name, "args": args, "status": "ok", "dur_ms": 0, "out": {"cached": True}},
                    )
                if food_search_count >= MAX_FOOD_SEARCHES:
                    limit_out = json.dumps(
                        {"items": [], "note": "Лимит поисков исчерпан, используй стандартные справочные КБЖУ (source: custom)."},
                        ensure_ascii=False,
                    )
                    return (
                        ToolMessage(content=limit_out, tool_call_id=tc_id, name=name),
                        {"name": name, "args": args, "status": "warn", "dur_ms": 0, "out": {"limit_reached": True}},
                    )
                food_search_count += 1

            try:
                raw_out = await tool.ainvoke(args)
                dur_ms = int((time.monotonic() - t0) * 1000)
                out_str = _content_to_str(raw_out)
                if name == "search_food_nutrition":
                    cache_key = (
                        f"{str(args.get('query', '')).strip().lower()}|"
                        f"{str(args.get('english_query', '')).strip().lower()}"
                    )
                    food_search_cache[cache_key] = out_str
                try:
                    parsed_out = json.loads(out_str)
                except Exception:
                    parsed_out = {"result": out_str[:3000]}
                return (
                    ToolMessage(content=out_str, tool_call_id=tc_id, name=name),
                    {"name": name, "args": args, "status": "ok", "dur_ms": dur_ms, "out": parsed_out},
                )
            except Exception as exc:
                dur_ms = int((time.monotonic() - t0) * 1000)
                err_str = f"Tool error: {exc}"
                return (
                    ToolMessage(content=err_str, tool_call_id=tc_id, name=name),
                    {"name": name, "args": args, "status": "error", "dur_ms": dur_ms, "error": err_str},
                )

        async def instrumented_tools_node(state: AgentState):
            last = state["messages"][-1]
            tool_calls = getattr(last, "tool_calls", None) or []
            if not tool_calls:
                return {"messages": []}

            if on_progress:
                names = {tc.get("name") for tc in tool_calls}
                if "search_food_nutrition" in names:
                    on_progress(58, f"Ищу калорийность ({len(tool_calls)} поз.)…")
                elif "estimate_workout_calories" in names:
                    on_progress(62, "Считаю тренировку…")
                elif "get_diary_day" in names:
                    on_progress(50, "Читаю записи дня…")
                else:
                    on_progress(52, "Выполняю инструменты…")

            # Run ALL tool calls in this turn IN PARALLEL
            results = await asyncio.gather(*(_execute_single_tool(tc) for tc in tool_calls))
            out_messages: list[BaseMessage] = []

            for msg, meta in results:
                out_messages.append(msg)
                if trace:
                    await trace.add_step(
                        "tool_call",
                        f"MCP: {meta['name']}",
                        status=meta["status"],
                        duration_ms=meta["dur_ms"],
                        input_payload=meta["args"],
                        output_payload=meta.get("out", {}),
                        error_text=meta.get("error", ""),
                    )

            return {"messages": out_messages}

        def should_continue(state: AgentState):
            last = state["messages"][-1]
            if getattr(last, "tool_calls", None) and llm_turn < 6:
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
            f"{date_ctx}\n"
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
            config={"recursion_limit": 14},
        )

        final_content = _content_to_str(result["messages"][-1].content)

        try:
            parsed = _extract_json(final_content)
            normalize_and_check_math(parsed)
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
                "entry_date": today_iso,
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
        parsed.setdefault("entry_date", today_iso)
        parsed.setdefault("date_label", parsed["entry_date"])
        parsed.setdefault("assistant_note", "")
        parsed["transcript"] = text
        return parsed
