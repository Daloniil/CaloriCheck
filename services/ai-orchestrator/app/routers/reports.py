import asyncio
import logging

from fastapi import APIRouter, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.agents.reports.service import execute_daily_progress_report_tool
from app.core.access import ensure_user_llm_access
from app.core.config import DIARY_SERVICE_URL
from app.core.runtime import diary_client, llm_semaphore, today_in_tz
from app.jobs.manager import job_manager

logger = logging.getLogger("caloricheck.router.reports")
router = APIRouter(prefix="/api/ai/coach", tags=["reports"])


class DailyReportReq(BaseModel):
    timezone: str = "Europe/Kyiv"
    period_days: int = 14


async def _run_daily_report_job(
    job_id: str,
    user_id: str,
    timezone: str,
    period_days: int,
) -> None:
    try:
        def _on_report_progress(pct: int, lbl: str, step_cur: int, step_tot: int, cap: int) -> None:
            job_manager.set_progress(job_id, pct, lbl, step_cur, step_tot, next_cap=cap)

        async with llm_semaphore:
            res = await execute_daily_progress_report_tool(
                user_id=user_id,
                timezone=timezone,
                period_days=period_days,
                on_progress=_on_report_progress,
            )

        saved_report = res.get("report")
        if saved_report and (res.get("ok") or res.get("already_used_today")):
            p_days = saved_report.get("period_days", period_days)
            job_manager.finish(
                job_id,
                status="done",
                progress=100,
                stage_label="Готово",
                step_current=4,
                step_total=4,
                entry_date=saved_report.get("report_date", ""),
                summary=f"Разбор за {p_days} дн. готов",
                result={"report": saved_report, "period_days": p_days},
            )
            return

        raise RuntimeError(res.get("error") or "Не удалось сформировать разбор")
    except Exception as exc:
        logger.exception("Daily report job %s failed", job_id)
        job_manager.finish(job_id, status="error", progress=100, detail=str(exc) or "Не удалось сформировать разбор")


@router.post("/daily-report")
async def coach_daily_progress_report(
    req: DailyReportReq,
    x_user_id: str = Header(default="", alias="X-User-ID"),
    x_username: str = Header(default="", alias="X-Username"),
):
    """Pro-only full nutrition & progress report (7/14/30 days), async job with live progress, 1/day limit."""
    await ensure_user_llm_access(x_user_id, x_username, "/api/ai/coach/daily-report", require_pro=True)
    period_days = req.period_days if req.period_days in (7, 14, 30) else 14
    today_iso, _, _ = today_in_tz(req.timezone)

    existing_job = job_manager.find_active_in_memory(x_user_id, "daily_report")
    if existing_job:
        return JSONResponse(
            status_code=202,
            content={
                "job_id": existing_job["job_id"],
                "job_type": "daily_report",
                "status": "processing",
                "period_days": (existing_job.get("result") or {}).get("period_days", period_days),
                "progress": existing_job.get("progress", 12),
                "next_cap": existing_job.get("next_cap", 30),
                "stage_label": existing_job.get("stage_label", "Собираю историю дневника…"),
                "step_current": existing_job.get("step_current", 1),
                "step_total": existing_job.get("step_total", 4),
                "created_at_ms": existing_job.get("created_at_ms"),
            },
        )

    check = await diary_client.get(
        f"{DIARY_SERVICE_URL}/internal/coach/daily-report",
        params={"user_id": x_user_id, "date": today_iso},
        timeout=5.0,
    )
    if check.status_code == 200:
        check_data = check.json()
        if check_data.get("exists"):
            return JSONResponse(
                status_code=429,
                content={
                    "error": "Полный разбор уже сформирован сегодня. Новый разбор будет доступен завтра.",
                    "report": check_data.get("report"),
                },
            )

    rec = job_manager.create(
        user_id=x_user_id,
        job_type="daily_report",
        progress=10,
        next_cap=28,
        stage_label="Собираю историю дневника…",
        step_current=1,
        step_total=4,
        entry_date=today_iso,
        result={"period_days": period_days},
    )

    asyncio.create_task(_run_daily_report_job(rec["job_id"], x_user_id, req.timezone, period_days))
    return JSONResponse(
        status_code=202,
        content={
            "job_id": rec["job_id"],
            "job_type": "daily_report",
            "status": "processing",
            "period_days": period_days,
            "progress": 10,
            "next_cap": 28,
            "stage_label": "Собираю историю дневника…",
            "step_current": 1,
            "step_total": 4,
            "created_at_ms": rec["created_at_ms"],
        },
    )
