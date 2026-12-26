# MCP Servers (`mcp-servers/`)

## Purpose
Four stdio Model Context Protocol (MCP) tool servers launched by `ai-orchestrator` via `MultiServerMCPClient`.

## Servers & Tools
1. **`mcp-datetime/server.py`**
   - `get_current_datetime(timezone)` — current date/time in user's timezone.
   - `resolve_relative_date(phrase, timezone)` — resolves Russian relative dates («сегодня», «вчера», «позавчера», weekdays) into exact `YYYY-MM-DD`.
2. **`mcp-nutrition/server.py`**
   - `search_food_nutrition(query, english_query)` — queries local Postgres `food_catalog_cache`, Open Food Facts v2, and USDA FoodData Central in parallel; caches results.
   - `calculate_portion(kcal_100g, protein_100g, fat_100g, carbs_100g, grams)` — computes exact portion macros.
3. **`mcp-workout/server.py`**
   - `estimate_workout_calories(activity, duration_min, weight_kg, intensity)` — MET-based workout calorie burn calculator.
4. **`mcp-diary/server.py`**
   - `get_diary_day(date)` — fetches the user's existing meals/workouts and UUIDs for a given date (using `CALORICHECK_USER_ID` env var) so the agent can edit or delete specific entries.

## Rules for Agents
- MCP stdio servers must never write debug logs to `stdout` (breaks JSON-RPC protocol); use `stderr` if logging is needed.
- External HTTP requests (OFF, USDA) must have strict timeouts (`<= 6s`) and graceful fallbacks.
