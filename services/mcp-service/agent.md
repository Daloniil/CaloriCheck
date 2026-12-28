# MCP Service (`services/mcp-service`)

Standalone Model Context Protocol (MCP) microservice over **stateless Streamable HTTP** (`FastMCP`, port `:8084` inside the private Docker network).

## Responsibilities
- Exposes all CaloriCheck AI tools via standard MCP JSON-RPC 2.0 at `POST /mcp` (and health probe at `GET /health`):
  - `resolve_relative_date` — Russian relative date resolver (`datetime_tools.py`).
  - `search_food_nutrition` — parallel lookup across local `diary-service` food cache, Open Food Facts, and USDA FoodData Central with proper `KCAL` vs `kJ` conversion (`nutrition_tools.py`).
  - `estimate_workout_calories` — MET-based workout calorie estimator (`workout_tools.py`).
  - `get_diary_day` — compact flat food & workout lookup for a date (`diary_tools.py`), reading the authenticated user from the `X-User-ID` HTTP header.
- Maintains a single shared keep-alive `httpx.AsyncClient` pool (`client.py`) with zero per-request subprocess spawning.

## Environment Variables
- `DIARY_SERVICE_URL` (default `http://diary-service:8082`)
- `OFF_USER_AGENT` (default `CaloriCheck/1.0 (local-selfhosted)`)
- `USDA_API_KEY` (default `DEMO_KEY`)
