import os
import httpx

DIARY_SERVICE_URL = os.getenv("DIARY_SERVICE_URL", "http://diary-service:8082").rstrip("/")
OFF_USER_AGENT = os.getenv("OFF_USER_AGENT", "CaloriCheck/1.0 (local-selfhosted)")
USDA_API_KEY = os.getenv("USDA_API_KEY", "DEMO_KEY")

# Shared keep-alive HTTP client across all MCP tool calls
http_client = httpx.AsyncClient(
    timeout=4.0,
    limits=httpx.Limits(max_connections=80, max_keepalive_connections=25, keepalive_expiry=60.0),
)
