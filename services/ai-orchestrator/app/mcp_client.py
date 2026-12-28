import os
from langchain_mcp_adapters.client import MultiServerMCPClient

MCP_SERVICE_URL = os.getenv("MCP_SERVICE_URL", "http://mcp-service:8084/mcp").rstrip("/")


async def load_mcp_agent_tools(user_id: str) -> list:
    """Load LangChain tools from the standalone Streamable HTTP mcp-service."""
    headers = {"X-User-ID": user_id} if user_id else {}
    client = MultiServerMCPClient(
        {
            "caloricheck": {
                "transport": "streamable_http",
                "url": MCP_SERVICE_URL,
                "headers": headers,
            }
        }
    )
    return await client.get_tools()
