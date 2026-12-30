import contextlib

from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route

from app.clients.http import http_client
from app.config import INTERNAL_API_SECRET
from app.tools import register_all_tools

mcp = FastMCP(
    name="caloricheck-mcp-service",
    stateless_http=True,
    json_response=True,
    transport_security=TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=["mcp-service:*", "localhost:*", "127.0.0.1:*"],
    ),
)
register_all_tools(mcp)


class InternalSecretMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        if INTERNAL_API_SECRET and request.url.path != "/health":
            provided = request.headers.get("x-internal-secret", "")
            if provided != INTERNAL_API_SECRET:
                return JSONResponse({"error": "forbidden"}, status_code=403)
        return await call_next(request)


async def health(_request):
    return JSONResponse({"status": "ok", "service": "mcp-service", "tools": 12})


@contextlib.asynccontextmanager
async def lifespan(_app: Starlette):
    async with mcp.session_manager.run():
        yield
    await http_client.aclose()


app = Starlette(
    routes=[
        Route("/health", health, methods=["GET"]),
        Mount("/", app=mcp.streamable_http_app()),
    ],
    lifespan=lifespan,
)
app.add_middleware(InternalSecretMiddleware)
