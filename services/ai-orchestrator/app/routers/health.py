from fastapi import APIRouter

from app.core.config import LLM_BASE_URL, LLM_MODEL, MCP_SERVICE_URL

router = APIRouter(tags=["health"])


@router.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "ai-orchestrator",
        "llm_model": LLM_MODEL,
        "llm_base_url": LLM_BASE_URL,
        "mcp_service_url": MCP_SERVICE_URL,
    }
