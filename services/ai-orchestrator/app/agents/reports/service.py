import asyncio
import json
import logging
import re
from collections.abc import Callable

from langchain_core.messages import HumanMessage, SystemMessage

from app.agents.reports.prompts import DAILY_REPORT_SYSTEM_PROMPT
from app.core.config import DIARY_SERVICE_URL
from app.core.llm import make_coach_llm
from app.core.runtime import content_to_str, diary_client, strip_think, today_in_tz
from app.mcp.registry import call_mcp_tool_json

logger = logging.getLogger("caloricheck.reports")

_daily_report_locks: dict[str, asyncio.Lock] = {}


def _get_daily_report_lock(user_id: str) -> asyncio.Lock:
    lock = _daily_report_locks.get(user_id)
    if lock is None:
        if len(_daily_report_locks) > 512:
            for k in [key for key, lk in _daily_report_locks.items() if not lk.locked()][:256]:
                _daily_report_locks.pop(k, None)
        lock = asyncio.Lock()
        _daily_report_locks[user_id] = lock
    return lock


def report_content_for_coach(raw_content: str, max_len: int = 1800) -> str:
    txt = str(raw_content or "").strip()
    if txt.startswith("{"):
        try:
            obj = json.loads(txt)
            if isinstance(obj, dict) and obj.get("version") == 2:
                parts: list[str] = []
                verdict = obj.get("verdict") or {}
                if verdict.get("headline"):
                    parts.append(f"Итог: {verdict['headline']}. {verdict.get('summary', '')}".strip())
                for h in obj.get("highlights") or []:
                    if h.get("text"):
                        parts.append(f"- {h.get('label', '')}: {h['text']}")
                for b in obj.get("blocks") or []:
                    pts = "; ".join(str(p) for p in (b.get("points") or [])[:3])
                    parts.append(f"{b.get('title', '')} ({b.get('metric_tag', '')}): {b.get('takeaway', '')} {pts}".strip())
                plan = obj.get("action_plan") or []
                if plan:
                    steps = "; ".join(f"{s.get('title', '')}: {s.get('detail', '')}" for s in plan[:3])
                    parts.append(f"План: {steps}")
                return "\n".join(parts)[:max_len]
        except Exception:
            pass
    return txt[:max_len]


def normalize_v2_report_json(raw_text: str) -> str:
    """Parse & validate v2 structured JSON report; fallback to cleaned text if LLM output is not JSON."""
    cleaned = strip_think(raw_text).strip()
    if not cleaned:
        return "Не удалось сформировать подробный отчёт. Попробуйте чуть позже."

    candidate = cleaned
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", candidate, flags=re.DOTALL)
    if fence:
        candidate = fence.group(1)
    else:
        start = candidate.find("{")
        end = candidate.rfind("}")
        if start != -1 and end != -1 and end > start:
            candidate = candidate[start : end + 1]

    try:
        data = json.loads(candidate)
        if not isinstance(data, dict) or not isinstance(data.get("verdict"), dict):
            return cleaned

        verdict_raw = data.get("verdict") or {}
        tone = str(verdict_raw.get("tone") or "neutral").strip().lower()
        if tone not in ("positive", "neutral", "attention"):
            tone = "neutral"

        verdict = {
            "badge": str(verdict_raw.get("badge") or "Итоги периода").strip()[:48],
            "tone": tone,
            "headline": str(verdict_raw.get("headline") or "").strip()[:160],
            "summary": str(verdict_raw.get("summary") or "").strip()[:500],
        }

        highlights = []
        for h in (data.get("highlights") or [])[:3]:
            if not isinstance(h, dict):
                continue
            htype = "win" if str(h.get("type") or "").lower() == "win" else "focus"
            text = str(h.get("text") or "").strip()
            if text:
                highlights.append({
                    "type": htype,
                    "label": str(h.get("label") or ("Сильная сторона" if htype == "win" else "Точка роста")).strip()[:40],
                    "text": text[:280],
                })

        blocks = []
        for b in (data.get("blocks") or [])[:5]:
            if not isinstance(b, dict):
                continue
            bid = str(b.get("id") or "generic").strip().lower()
            status = str(b.get("status") or "info").strip().lower()
            if status not in ("good", "warn", "info"):
                status = "info"
            pts = [str(p).strip() for p in (b.get("points") or []) if str(p).strip()][:4]
            title = str(b.get("title") or "").strip()
            takeaway = str(b.get("takeaway") or "").strip()
            if title or takeaway or pts:
                blocks.append({
                    "id": bid,
                    "title": title[:80],
                    "status": status,
                    "metric_tag": str(b.get("metric_tag") or "").strip()[:60],
                    "takeaway": takeaway[:260],
                    "points": [p[:220] for p in pts],
                })

        action_plan = []
        for step in (data.get("action_plan") or [])[:4]:
            if not isinstance(step, dict):
                continue
            stitle = str(step.get("title") or "").strip()
            sdetail = str(step.get("detail") or "").strip()
            if stitle or sdetail:
                action_plan.append({
                    "title": stitle[:80],
                    "detail": sdetail[:260],
                    "impact": str(step.get("impact") or "").strip()[:90],
                })

        if not verdict["headline"] and not blocks:
            return cleaned

        return json.dumps(
            {
                "version": 2,
                "verdict": verdict,
                "highlights": highlights,
                "blocks": blocks,
                "action_plan": action_plan,
            },
            ensure_ascii=False,
        )
    except Exception:
        return cleaned


async def generate_daily_progress_report(
    user_id: str,
    timezone: str,
    period_days: int = 14,
    on_progress: Callable[[int, str, int, int, int], None] | None = None,
) -> dict:
    """Fetch exact analytics via unified MCP server (`get_period_analytics`) and synthesize v2 structured report."""
    p_days = period_days if period_days in (7, 14, 30) else 14
    today_iso, _, _ = today_in_tz(timezone)

    if on_progress:
        on_progress(16, "Собираю историю дневника…", 1, 4, 34)

    context_blob = await call_mcp_tool_json(
        role="report_analytics",
        tool_name="get_period_analytics",
        args={"period_days": p_days, "timezone": timezone},
        user_id=user_id,
    )

    if on_progress:
        on_progress(38, "Считаю метрики и паттерны…", 2, 4, 52)

    metrics = context_blob.get("analytics") or {}
    report_date = str(metrics.get("report_date") or today_iso)

    if on_progress:
        on_progress(54, "AI формирует разбор питания…", 3, 4, 88)

    llm = make_coach_llm(disable_thinking=True, streaming=False)
    resp = await llm.ainvoke([
        SystemMessage(content=DAILY_REPORT_SYSTEM_PROMPT),
        HumanMessage(
            content=f"Сформируй структурированный JSON-разбор питания и прогресса за {p_days} дней на основе точной аналитики (JSON):\n{json.dumps(context_blob, ensure_ascii=False)}"
        ),
    ])
    content = normalize_v2_report_json(content_to_str(resp.content))

    return {
        "report_date": report_date,
        "period_days": p_days,
        "content": content,
        "metrics": metrics,
    }


async def execute_daily_progress_report_tool(
    user_id: str,
    timezone: str,
    period_days: int = 14,
    on_progress: Callable[[int, str, int, int, int], None] | None = None,
) -> dict:
    """
    Shared 1x/day tool used by BOTH AI Coach (`create_daily_progress_report`) and the History tab report job.
    Enforces strict once-per-local-day quota via per-user lock + Postgres UNIQUE(user_id, report_date).
    """
    p_days = period_days if period_days in (7, 14, 30) else 14
    today_iso, _, _ = today_in_tz(timezone)

    async with _get_daily_report_lock(user_id):
        try:
            check = await diary_client.get(
                f"{DIARY_SERVICE_URL}/internal/coach/daily-report",
                params={"user_id": user_id, "date": today_iso},
                timeout=5.0,
            )
            if check.status_code == 200:
                check_data = check.json()
                if check_data.get("exists"):
                    return {
                        "ok": False,
                        "already_used_today": True,
                        "error": "Полный разбор уже сформирован сегодня. Новый разбор будет доступен завтра.",
                        "report": check_data.get("report"),
                    }
        except Exception as exc:
            logger.warning("Daily report quota pre-check failed: %s", exc)

        generated = await generate_daily_progress_report(
            user_id=user_id,
            timezone=timezone,
            period_days=p_days,
            on_progress=on_progress,
        )

        if on_progress:
            on_progress(92, "Сохраняю отчёт в журнал…", 4, 4, 99)

        save_resp = await diary_client.post(
            f"{DIARY_SERVICE_URL}/internal/coach/daily-report",
            json={
                "user_id": user_id,
                "report_date": generated["report_date"],
                "period_days": generated["period_days"],
                "content": generated["content"],
                "metrics": generated["metrics"],
            },
            timeout=8.0,
        )
        if save_resp.status_code == 409:
            conflict_data = save_resp.json()
            return {
                "ok": False,
                "already_used_today": True,
                "error": conflict_data.get("error") or "Полный разбор уже сформирован сегодня. Новый разбор будет доступен завтра.",
                "report": conflict_data.get("report"),
            }
        if save_resp.status_code not in (200, 201):
            return {
                "ok": False,
                "already_used_today": False,
                "error": "Не удалось сохранить разбор в журнал",
                "report": None,
            }

        return {
            "ok": True,
            "already_used_today": False,
            "report": save_resp.json(),
        }
