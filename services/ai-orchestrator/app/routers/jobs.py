import asyncio
import json
import time

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import StreamingResponse

from app.jobs.manager import job_manager

router = APIRouter(prefix="/api/ai/jobs", tags=["jobs"])


@router.get("/active")
async def list_active_jobs(
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    jobs = await job_manager.list_active(x_user_id)
    return {"jobs": jobs}


@router.get("/{job_id}")
async def get_job_status(
    job_id: str,
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    data = await job_manager.load(job_id, x_user_id)
    if not data:
        raise HTTPException(status_code=404, detail="job not found")
    return data


@router.get("/{job_id}/stream")
async def stream_job_progress(
    job_id: str,
    x_user_id: str = Header(default="", alias="X-User-ID"),
):
    initial = await job_manager.load(job_id, x_user_id)
    if not initial:
        raise HTTPException(status_code=404, detail="job not found")

    async def event_gen():
        yield f"data: {json.dumps(initial, ensure_ascii=False)}\n\n"
        if initial.get("status") != "processing":
            return

        ev = job_manager.get_event(job_id)
        deadline = time.monotonic() + 180.0
        while time.monotonic() < deadline:
            if ev is not None:
                ev.clear()
                try:
                    await asyncio.wait_for(ev.wait(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
            else:
                await asyncio.sleep(1.5)

            snap = await job_manager.load(job_id, x_user_id)
            if not snap:
                return
            yield f"data: {json.dumps(snap, ensure_ascii=False)}\n\n"
            if snap.get("status") != "processing":
                return

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
