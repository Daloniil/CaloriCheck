# Admin Frontend (`admin-frontend/`)

## Purpose
Standalone **local-only** React + TypeScript dashboard for LLM tracing and user management in CaloriCheck, served exclusively on **`http://127.0.0.1:8089/`** (NEVER exposed to the public internet or `calorivoice.uk`).

## Architecture (2 Dedicated Sections)
- **LLM Трейсы (`#traces`):** Step-by-step accordion timeline for every voice/text LLM request (`audio_received` → `stt_whisper` → `llm_call` → `tool_call` (MCP) → `llm_parse` → `diary_apply` → `web_push`) with server-side stats, pagination, search, status filters, and per-user filtering.
- **Пользователи (`#users`):** Paginated user directory with server-side KPIs, filters (search, LLM access status, activity window, sorting), instant per-user LLM access toggle (`PATCH /api/admin/users/{id}/llm-access`, enforced in `ai-orchestrator`), and slide-over detail drawer showing each user's LLM traces.

## Build & Hosting
- Built with Vite (`base: '/'`) and served by Nginx inside `caloricheck-admin-frontend` container on `127.0.0.1:8089:80`.
- Nginx proxies `/api/admin/*` directly to `http://diary-service:8082` inside the private Docker network.
- Authenticates via `POST /api/admin/login` with dedicated `ADMIN_USERNAME` / `ADMIN_PASSWORD`.
