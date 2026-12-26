# Admin Observability Frontend (`admin-frontend/`)

## Purpose
Standalone React + TypeScript observability and LLM tracing dashboard for CaloriCheck, served at `https://calorivoice.uk/admin/` (and locally via `http://127.0.0.1:8088/admin/`).

## Features
- **LLM Traces (Accordion Timeline):** Lists every voice/text LLM request; clicking any row expands a step-by-step execution timeline (`audio_received` → `stt_whisper` → `llm_call` → `tool_call` (MCP) → `llm_parse` → `diary_apply` → `web_push`) with per-step latency bars and formatted Input/Output JSON payloads.
- **Service Logs:** Unified log viewer across `api-gateway`, `auth-service`, `diary-service`, and `ai-orchestrator` with service, level, and text filters.
- **System Health:** Live health probes and 24-hour metrics.

## Build & Hosting
- Built with Vite (`base: '/admin/'`) and served by Nginx inside `caloricheck-admin` container.
- Proxied by `api-gateway` under `/admin/`.
- Authenticates against `/api/auth/login` and reads `/api/admin/*`.
