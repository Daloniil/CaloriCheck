# Admin Observability Frontend (`admin-frontend/`)

## Purpose
Standalone **local-only** React + TypeScript observability and LLM tracing dashboard for CaloriCheck, served exclusively on **`http://127.0.0.1:8089/`** (NEVER exposed to the public internet or `calorivoice.uk`).

## Features
- **LLM Traces (Accordion Timeline):** Lists every voice/text LLM request; clicking any row expands a step-by-step execution timeline (`audio_received` → `stt_whisper` → `llm_call` → `tool_call` (MCP) → `llm_parse` → `diary_apply` → `web_push`) with per-step latency bars and formatted Input/Output JSON payloads.
- **Service Logs:** Unified log viewer across `api-gateway`, `auth-service`, `diary-service`, and `ai-orchestrator` with service, level, and text filters.
- **System Health:** Live health probes and 24-hour metrics.

## Build & Hosting
- Built with Vite (`base: '/'`) and served by Nginx inside `caloricheck-admin-frontend` container on `127.0.0.1:8089:80`.
- Nginx proxies `/api/admin/*` directly to `http://diary-service:8082` inside the private Docker network.
- Authenticates via `POST /api/admin/login` with dedicated `ADMIN_USERNAME` / `ADMIN_PASSWORD`.
