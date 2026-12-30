import httpx
from mcp.server.fastmcp import Context

# Shared keep-alive HTTP client across all MCP tool calls
http_client = httpx.AsyncClient(
    timeout=6.0,
    limits=httpx.Limits(max_connections=100, max_keepalive_connections=30, keepalive_expiry=60.0),
)


def extract_user_id(ctx: Context | None) -> str:
    if ctx is None:
        return ""
    try:
        req = ctx.request_context.request
        if req is not None:
            return req.headers.get("x-user-id", "").strip()
    except Exception:
        pass
    return ""
