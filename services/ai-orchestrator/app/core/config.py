import os

DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082").rstrip("/")
AUTH_SERVICE_URL = os.getenv("AUTH_SERVICE_URL", "http://auth-service:8081").rstrip("/")
MCP_SERVICE_URL = os.getenv("MCP_SERVICE_URL", "http://mcp-service:8084/mcp").rstrip("/")

LLM_BASE_URL = os.getenv("LLM_BASE_URL", "http://host.docker.internal:1234/v1")
LLM_API_KEY = os.getenv("LLM_API_KEY", "lm-studio")
LLM_MODEL = os.getenv("LLM_MODEL", "qwen3.5-35b-a3b")
COACH_LLM_MODEL = os.getenv("COACH_LLM_MODEL") or LLM_MODEL
COACH_DISABLE_THINKING = os.getenv("COACH_DISABLE_THINKING", "true").lower() in ("1", "true", "yes")

INTERNAL_API_SECRET = os.getenv("INTERNAL_API_SECRET", "").strip()
