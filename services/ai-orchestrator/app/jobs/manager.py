import asyncio
import time
import uuid

from app.core.config import DIARY_SERVICE_URL
from app.core.runtime import diary_client


class JobManager:
    """In-memory job store with Postgres persistence mirror and asyncio.Event SSE wakeups."""

    def __init__(self) -> None:
        self._jobs: dict[str, dict] = {}
        self._events: dict[str, asyncio.Event] = {}

    def cleanup_old(self, max_age_sec: int = 3600) -> None:
        cutoff = time.time() - max_age_sec
        stale = [jid for jid, j in self._jobs.items() if j.get("created_ts", 0) < cutoff]
        for jid in stale:
            self._jobs.pop(jid, None)
            self._events.pop(jid, None)

    def _notify_and_persist(self, job_id: str) -> None:
        ev = self._events.get(job_id)
        if ev:
            ev.set()
        job = self._jobs.get(job_id)
        if not job:
            return
        payload = {k: v for k, v in job.items() if k != "created_ts"}

        async def _push():
            try:
                await diary_client.put(f"{DIARY_SERVICE_URL}/internal/jobs", json=payload, timeout=2.5)
            except Exception:
                pass

        try:
            asyncio.create_task(_push())
        except RuntimeError:
            pass

    def create(
        self,
        *,
        user_id: str,
        job_type: str,
        progress: int,
        next_cap: int,
        stage_label: str,
        step_current: int = 1,
        step_total: int = 4,
        entry_date: str = "",
        result: dict | None = None,
    ) -> dict:
        self.cleanup_old()
        job_id = str(uuid.uuid4())
        now_ms = int(time.time() * 1000)
        rec = {
            "job_id": job_id,
            "user_id": user_id,
            "job_type": job_type,
            "status": "processing",
            "progress": progress,
            "next_cap": next_cap,
            "stage_label": stage_label,
            "step_current": step_current,
            "step_total": step_total,
            "entry_date": entry_date,
            "result": result or {},
            "created_at_ms": now_ms,
            "created_ts": time.time(),
        }
        self._jobs[job_id] = rec
        self._events[job_id] = asyncio.Event()
        self._notify_and_persist(job_id)
        return rec

    def set_progress(
        self,
        job_id: str,
        progress: int,
        stage_label: str,
        step_current: int,
        step_total: int = 4,
        next_cap: int | None = None,
    ) -> None:
        job = self._jobs.get(job_id)
        if not job:
            return
        prev = int(job.get("progress") or 0)
        clamped = max(prev, min(100, int(progress)))
        job.update(
            progress=clamped,
            next_cap=next_cap if next_cap is not None else min(99, clamped + 8),
            stage_label=stage_label,
            step_current=step_current,
            step_total=step_total,
        )
        self._notify_and_persist(job_id)

    def finish(self, job_id: str, **fields) -> None:
        job = self._jobs.get(job_id)
        if not job:
            return
        job.update(**fields)
        self._notify_and_persist(job_id)

    def find_active_in_memory(self, user_id: str, job_type: str, max_age_sec: int = 300) -> dict | None:
        cutoff = time.time() - max_age_sec
        for j in self._jobs.values():
            if (
                j.get("user_id") == user_id
                and j.get("job_type") == job_type
                and j.get("status") == "processing"
                and j.get("created_ts", 0) >= cutoff
            ):
                return j
        return None

    def get_event(self, job_id: str) -> asyncio.Event | None:
        return self._events.get(job_id)

    async def load(self, job_id: str, user_id: str) -> dict | None:
        job = self._jobs.get(job_id)
        if job:
            if not user_id or job.get("user_id") != user_id:
                return None
            return {k: v for k, v in job.items() if k not in ("user_id", "created_ts")}
        try:
            r = await diary_client.get(f"{DIARY_SERVICE_URL}/internal/jobs/{job_id}", timeout=3.0)
            if r.status_code == 200:
                rec = r.json()
                if not user_id or rec.get("user_id") != user_id:
                    return None
                return {k: v for k, v in rec.items() if k != "user_id"}
        except Exception:
            pass
        return None

    async def list_active(self, user_id: str, max_age_sec: int = 300) -> list[dict]:
        if not user_id:
            return []
        cutoff = time.time() - max_age_sec
        by_id: dict[str, dict] = {}
        for jid, j in self._jobs.items():
            if j.get("user_id") == user_id and j.get("status") == "processing" and j.get("created_ts", 0) >= cutoff:
                by_id[jid] = {k: v for k, v in j.items() if k not in ("user_id", "created_ts")}
        try:
            r = await diary_client.get(
                f"{DIARY_SERVICE_URL}/internal/jobs/active",
                params={"user_id": user_id},
                timeout=3.0,
            )
            if r.status_code == 200:
                for rec in r.json().get("jobs") or []:
                    jid = rec.get("job_id")
                    if jid and jid not in by_id:
                        by_id[jid] = {k: v for k, v in rec.items() if k != "user_id"}
        except Exception:
            pass
        return sorted(by_id.values(), key=lambda x: x.get("created_at_ms") or 0, reverse=True)


job_manager = JobManager()
