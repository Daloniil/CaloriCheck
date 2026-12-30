import asyncio
import json
import logging
import re
import time
from collections.abc import AsyncIterator

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from app.agents.coach.prompts import COACH_SYSTEM_PROMPT, COACH_TEXT_SYSTEM_PROMPT
from app.agents.reports.service import execute_daily_progress_report_tool, report_content_for_coach
from app.core.config import AUTH_SERVICE_URL, COACH_DISABLE_THINKING, DIARY_SERVICE_URL
from app.core.llm import make_coach_llm
from app.core.runtime import content_to_str, diary_client, strip_think, today_in_tz
from app.mcp.registry import load_tools_for_role

logger = logging.getLogger("caloricheck.coach.engine")


class CreateDailyReportArgs(BaseModel):
    period_days: int = Field(default=14, description="Период анализа в днях: 7, 14 или 30")


def _extract_sentences(buf: str, first_chunk_sent: bool) -> tuple[list[str], str]:
    """Split streaming text buffer into ready-to-speak sentences as early as possible."""
    sentences: list[str] = []
    while True:
        match = re.search(r"([.!?]+|\n)\s+", buf)
        if match:
            end_idx = match.end()
            cand = buf[:end_idx].strip()
            buf = buf[end_idx:]
            if cand:
                sentences.append(cand)
            continue
        if not first_chunk_sent and not sentences and len(buf) >= 36:
            comma_match = re.search(r"([,:;—])\s+", buf[28:])
            if comma_match:
                split_at = 28 + comma_match.end()
                cand = buf[:split_at].strip()
                buf = buf[split_at:]
                if cand:
                    sentences.append(cand)
                continue
        break
    return sentences, buf


async def _fetch_profile(user_id: str) -> dict | None:
    try:
        r = await diary_client.get(
            f"{AUTH_SERVICE_URL}/api/profile",
            headers={"X-User-ID": user_id},
            timeout=4.0,
        )
        if r.status_code == 200:
            return r.json()
    except Exception as exc:
        logger.warning("Failed to fetch user profile for coach: %s", exc)
    return None


async def _fetch_day(user_id: str, date_iso: str) -> dict | None:
    try:
        r = await diary_client.get(
            f"{DIARY_SERVICE_URL}/api/diary/day",
            params={"date": date_iso},
            headers={"X-User-ID": user_id},
            timeout=4.0,
        )
        if r.status_code == 200:
            return r.json()
    except Exception as exc:
        logger.warning("Failed to fetch day %s for coach: %s", date_iso, exc)
    return None


async def _fetch_latest_report(user_id: str) -> dict | None:
    try:
        r = await diary_client.get(
            f"{DIARY_SERVICE_URL}/internal/coach/daily-reports",
            params={"user_id": user_id, "limit": 1},
            timeout=4.0,
        )
        if r.status_code == 200:
            reps = r.json().get("reports") or []
            if reps:
                lr = reps[0]
                return {
                    "report_date": lr.get("report_date"),
                    "period_days": lr.get("period_days"),
                    "metrics": lr.get("metrics"),
                    "summary_excerpt": report_content_for_coach(str(lr.get("content") or ""), 450),
                }
    except Exception:
        pass
    return None


def _compact_day_view(day_data: dict | None, date_iso: str) -> dict:
    if not day_data:
        return {"date": date_iso, "meals": [], "workouts": [], "summary": {}}
    meals = []
    for m in day_data.get("meals") or []:
        items = m.get("items") or []
        grams = round(sum(float(it.get("grams") or 0) for it in items))
        meals.append(
            {
                "id": m.get("id"),
                "title": m.get("title") or "",
                "grams": grams,
                "kcal": round(float(m.get("total_kcal") or 0)),
                "p": round(float(m.get("protein_g") or 0)),
                "f": round(float(m.get("fat_g") or 0)),
                "c": round(float(m.get("carbs_g") or 0)),
            }
        )
    workouts = [
        {
            "id": w.get("id"),
            "title": w.get("title") or "",
            "duration_min": int(w.get("duration_min") or 0),
            "burned_kcal": round(float(w.get("burned_kcal") or 0)),
        }
        for w in (day_data.get("workouts") or [])
    ]
    return {
        "date": date_iso,
        "summary": day_data.get("summary") or {},
        "meals": meals,
        "workouts": workouts,
    }


async def stream_coach_turn(
    user_message: str,
    user_id: str,
    timezone: str,
    history: list[dict],
    rolling_summary: str = "",
    output_mode: str = "text",
) -> AsyncIterator[dict]:
    """
    Unified streaming AI Coach engine powered by the central MCP Tool Registry (`coach` role)
    plus the 1x/day `create_daily_progress_report` tool.
    """
    t_start = time.monotonic()
    today_iso, yesterday_iso, local_time = today_in_tz(timezone)

    profile, today_data, latest_report_preview, mcp_tools = await asyncio.gather(
        _fetch_profile(user_id),
        _fetch_day(user_id, today_iso),
        _fetch_latest_report(user_id),
        load_tools_for_role("coach", user_id),
    )

    actions: list[str] = []
    mutated_dates: set[str] = set()
    profile_updated = False
    report_created = False

    async def create_daily_progress_report(period_days: int = 14) -> str:
        nonlocal report_created
        p_days = period_days if period_days in (7, 14, 30) else 14
        res = await execute_daily_progress_report_tool(
            user_id=user_id,
            timezone=timezone,
            period_days=p_days,
        )
        rep = res.get("report")
        if res.get("ok") and rep:
            report_created = True
            actions.append(f"Сформировал AI-разбор за {p_days} дн. (сохранён в журнале)")
            return json.dumps(
                {
                    "ok": True,
                    "already_used_today": False,
                    "report_date": rep.get("report_date"),
                    "period_days": rep.get("period_days", p_days),
                    "metrics": rep.get("metrics"),
                    "content": report_content_for_coach(str(rep.get("content") or ""), 2000),
                },
                ensure_ascii=False,
            )
        if res.get("already_used_today"):
            return json.dumps(
                {
                    "ok": False,
                    "already_used_today": True,
                    "error": res.get("error") or "Полный разбор уже сформирован сегодня. Новый разбор будет доступен завтра.",
                    "existing_report": {
                        "report_date": rep.get("report_date"),
                        "period_days": rep.get("period_days"),
                        "metrics": rep.get("metrics"),
                        "content": report_content_for_coach(str(rep.get("content") or ""), 1600),
                    }
                    if isinstance(rep, dict)
                    else None,
                },
                ensure_ascii=False,
            )
        return json.dumps({"ok": False, "error": res.get("error") or "Не удалось сформировать разбор"}, ensure_ascii=False)

    report_tool = StructuredTool.from_function(
        coroutine=create_daily_progress_report,
        name="create_daily_progress_report",
        description="Сформировать и сохранить в журнал полный AI-разбор питания и прогресса за 7, 14 или 30 дней. Строго 1 раз в сутки.",
        args_schema=CreateDailyReportArgs,
    )

    tools = [*mcp_tools, report_tool]
    tools_by_name = {t.name: t for t in tools}

    disable_thinking = COACH_DISABLE_THINKING
    base_llm = make_coach_llm(disable_thinking=disable_thinking, streaming=True)
    llm_with_tools = base_llm.bind_tools(tools)

    sys_prompt = COACH_SYSTEM_PROMPT if output_mode == "voice_live" else COACH_TEXT_SYSTEM_PROMPT
    context_blob = {
        "today": today_iso,
        "yesterday": yesterday_iso,
        "local_time": local_time,
        "timezone": timezone,
        "profile": profile or {},
        "today_diary": _compact_day_view(today_data, today_iso),
        "latest_progress_report": latest_report_preview,
    }
    sys_content = f"{sys_prompt}\n\nАктуальный контекст пользователя (JSON):\n{json.dumps(context_blob, ensure_ascii=False)}"
    if rolling_summary.strip():
        sys_content += f"\n\nКраткая сводка предыдущего диалога:\n{rolling_summary.strip()}"

    messages: list[BaseMessage] = [SystemMessage(content=sys_content)]
    for turn in (history or [])[-12:]:
        role = turn.get("role")
        content = str(turn.get("content") or "").strip()
        if not content:
            continue
        if role == "user":
            messages.append(HumanMessage(content=content))
        elif role == "assistant":
            messages.append(AIMessage(content=content))
    messages.append(HumanMessage(content=user_message))

    full_reply_parts: list[str] = []
    sentence_buf = ""
    first_chunk_sent = False
    llm_ttft_ms: int | None = None

    def _record_side_effects(tool_name: str, out_str: str) -> None:
        nonlocal profile_updated
        try:
            parsed = json.loads(out_str)
            if not isinstance(parsed, dict) or not parsed.get("ok"):
                return
        except Exception:
            return
        if tool_name == "log_meal":
            mutated_dates.add(str(parsed.get("date") or today_iso))
            actions.append(f"Записал еду: {parsed.get('name', 'Блюдо')} ({int(round(float(parsed.get('kcal') or 0)))} ккал)")
        elif tool_name == "log_workout":
            mutated_dates.add(str(parsed.get("date") or today_iso))
            actions.append(f"Записал тренировку: {parsed.get('title', 'Тренировка')} (−{int(round(float(parsed.get('burned_kcal') or 0)))} ккал)")
        elif tool_name == "delete_diary_entry":
            mutated_dates.add(str(parsed.get("date") or today_iso))
            actions.append(f"Удалил: {parsed.get('title', 'запись')}")
        elif tool_name == "update_user_goals":
            profile_updated = True
            actions.append("Обновил цели профиля")

    for round_idx in range(4):
        model_to_call = llm_with_tools if round_idx < 3 else base_llm
        gathered = None
        in_think = False
        think_carry = ""

        try:
            async for chunk in model_to_call.astream(messages):
                gathered = chunk if gathered is None else (gathered + chunk)
                delta = content_to_str(chunk.content)
                if not delta:
                    continue

                text_piece = think_carry + delta
                think_carry = ""
                visible_out = ""

                while text_piece:
                    if in_think:
                        end_pos = text_piece.find("</think>")
                        if end_pos == -1:
                            think_carry = text_piece[-8:] if len(text_piece) > 8 else text_piece
                            text_piece = ""
                        else:
                            in_think = False
                            text_piece = text_piece[end_pos + len("</think>"):]
                    else:
                        start_pos = text_piece.find("<think>")
                        if start_pos == -1:
                            lt_pos = text_piece.rfind("<")
                            if lt_pos != -1 and "<think>".startswith(text_piece[lt_pos:]):
                                visible_out += text_piece[:lt_pos]
                                think_carry = text_piece[lt_pos:]
                            else:
                                visible_out += text_piece
                            text_piece = ""
                        else:
                            visible_out += text_piece[:start_pos]
                            in_think = True
                            text_piece = text_piece[start_pos + len("<think>"):]

                if visible_out:
                    if llm_ttft_ms is None:
                        llm_ttft_ms = int((time.monotonic() - t_start) * 1000)
                    full_reply_parts.append(visible_out)
                    yield {"type": "token", "delta": visible_out}

                    if output_mode == "voice_live":
                        sentence_buf += visible_out
                        ready, sentence_buf = _extract_sentences(sentence_buf, first_chunk_sent)
                        for s_txt in ready:
                            first_chunk_sent = True
                            yield {"type": "sentence", "text": s_txt}
        except Exception as exc:
            if disable_thinking and round_idx == 0 and "chat_template_kwargs" in str(exc):
                disable_thinking = False
                base_llm = make_coach_llm(disable_thinking=False, streaming=True)
                llm_with_tools = base_llm.bind_tools(tools)
                continue
            raise

        tool_calls = getattr(gathered, "tool_calls", None) if gathered is not None else None
        if tool_calls and round_idx < 3:
            messages.append(gathered)
            tc_names = {tc.get("name") for tc in tool_calls}
            if "create_daily_progress_report" in tc_names:
                status_lbl = "Формирую AI-разбор питания…"
            elif "search_food_nutrition" in tc_names:
                status_lbl = "Ищу КБЖУ в базе продуктов…"
            elif "estimate_workout_calories" in tc_names:
                status_lbl = "Рассчитываю тренировку…"
            else:
                status_lbl = "Работаю с дневником…"
            yield {"type": "status", "label": status_lbl}

            async def _run_one(tc: dict) -> ToolMessage:
                name = tc.get("name", "")
                args = dict(tc.get("args") or {})
                tc_id = tc.get("id", "")
                tool = tools_by_name.get(name)
                if not tool:
                    return ToolMessage(content=f"Unknown tool: {name}", tool_call_id=tc_id, name=name)
                try:
                    out = await tool.ainvoke(args)
                    out_str = content_to_str(out)
                    _record_side_effects(name, out_str)
                    return ToolMessage(content=out_str, tool_call_id=tc_id, name=name)
                except Exception as exc:
                    return ToolMessage(content=f"Tool error: {exc}", tool_call_id=tc_id, name=name)

            tool_results = await asyncio.gather(*(_run_one(tc) for tc in tool_calls))
            messages.extend(tool_results)
            continue
        break

    if output_mode == "voice_live" and sentence_buf.strip():
        yield {"type": "sentence", "text": sentence_buf.strip()}

    reply = strip_think("".join(full_reply_parts)).strip()
    if not reply:
        reply = "Готово! Я обновил данные. Если нужно ещё что-то разобрать по питанию — спрашивай."

    llm_total_ms = int((time.monotonic() - t_start) * 1000)
    yield {
        "type": "result",
        "reply": reply,
        "actions": actions,
        "mutated_dates": sorted(mutated_dates),
        "profile_updated": profile_updated,
        "report_created": report_created,
        "llm_ttft_ms": llm_ttft_ms or llm_total_ms,
        "llm_total_ms": llm_total_ms,
    }


async def run_coach_turn(
    user_message: str,
    user_id: str,
    timezone: str,
    history: list[dict],
) -> dict:
    """Thin non-streaming wrapper over stream_coach_turn (zero code duplication)."""
    final_res: dict = {}
    async for ev in stream_coach_turn(
        user_message=user_message,
        user_id=user_id,
        timezone=timezone,
        history=history,
        output_mode="voice_live",
    ):
        if ev["type"] == "result":
            final_res = ev
    return {
        "reply": final_res.get("reply", "Готово!"),
        "actions": final_res.get("actions", []),
        "mutated_dates": final_res.get("mutated_dates", []),
        "profile_updated": bool(final_res.get("profile_updated", False)),
        "report_created": bool(final_res.get("report_created", False)),
    }
