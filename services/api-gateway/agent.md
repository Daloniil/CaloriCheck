# API Gateway (`services/api-gateway`)

## Purpose
Single-origin HTTP reverse proxy and JWT authentication gate for CaloriCheck. All external traffic (via Cloudflare Tunnel on `https://calorivoice.uk` or local `http://127.0.0.1:8088`) enters through this service.

## Responsibilities
- **Routing:**
  - `GET /health` — gateway health check.
  - `/api/auth/*` — public proxy to `auth-service` (`:8081`).
  - `/api/health/*` — public proxy to `diary-service` (`:8082`) for Apple Health webhooks (authenticated via per-user `X-API-Key`).
  - `/api/profile*` — JWT-protected proxy to `auth-service`.
  - `/api/diary/*`, `/api/foods/*`, `/api/admin/*` — JWT-protected proxy to `diary-service`.
  - `/api/ai/*` — JWT-protected proxy to `ai-orchestrator` (`:8083`).
  - `/admin/*` — proxy to `admin-frontend` (`:80`) observability dashboard.
  - `/*` — proxy to `frontend` (`:80`) user PWA.
- **Auth Context Injection:** Verifies HS256 JWT (`Authorization: Bearer <token>`) and injects `X-User-ID` and `X-Username` headers upstream. Never trusts client-supplied `X-User-ID`.
- **Observability:** Captures HTTP status code, latency (`duration_ms`), and `X-Request-ID`, and ships structured request logs asynchronously to `diary-service` (`POST /internal/logs`).

## Key Files
- `main.go` — HTTP server, reverse proxies, JWT middleware, CORS, async log shipper.
- `Dockerfile` — Multi-stage Alpine Go build.

## Environment Variables
- `PORT` (default `8080`)
- `JWT_SECRET`
- `AUTH_SERVICE_URL`, `DIARY_SERVICE_URL`, `AI_SERVICE_URL`, `FRONTEND_URL`, `ADMIN_FRONTEND_URL`

## Rules for Agents
- Never expose `/internal/*` routes through `api-gateway`.
- Always strip client-provided `X-User-ID` / `X-Username` before setting verified JWT claims.
- Keep `ResponseHeaderTimeout >= 180s` for AI endpoints, and never block request handling on log shipping.
