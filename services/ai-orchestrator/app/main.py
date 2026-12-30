import contextlib
import logging

from fastapi import FastAPI

from app.core.runtime import diary_client
from app.routers import coach, health, jobs, reports, voice

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    await diary_client.aclose()


app = FastAPI(title="CaloriCheck AI Orchestrator", lifespan=lifespan)

app.include_router(health.router)
app.include_router(voice.router)
app.include_router(jobs.router)
app.include_router(coach.router)
app.include_router(reports.router)
