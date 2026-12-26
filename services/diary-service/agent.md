# Diary & Observability Service (`services/diary-service`)

## Purpose
Core persistence microservice for CaloriCheck: meals, workouts, food catalog cache, Web Push notifications, Apple Health sync, and centralized Observability (service logs + LLM execution traces).

## Module Layout
- `main.go` — HTTP router, server timeouts, meals/workouts CRUD, day summary, range/month history, food cache search/upsert.
- `push.go` — VAPID key management (`app_kv`), Web Push subscriptions (`push_subscriptions`), APNs/FCM delivery, release broadcast (`APP_RELEASE_ID`), and 22:00 local-time evening reminder loop.
- `health.go` — Per-user Shortcuts API keys (`user_api_keys`), flexible Apple Health webhook (`POST /api/health/sync`) with locale/multi-line sample summation, `daily_health_metrics` persistence.
- `observability.go` — Schema bootstrap (`service_logs`, `llm_traces`, `llm_trace_steps`), internal ingest endpoints (`/internal/logs`, `/internal/traces*`), and admin read APIs (`/api/admin/overview`, `/api/admin/traces`, `/api/admin/traces/{id}`, `/api/admin/logs`).

## Key Endpoints
- **Diary (JWT via gateway):** `GET /api/diary/day`, `GET /api/diary/history`, `POST/PATCH/DELETE /api/diary/meals*`, `POST/PATCH/DELETE /api/diary/workouts*`
- **Push:** `GET /api/diary/push/vapid-key`, `POST /api/diary/push/subscribe`, `POST /api/diary/push/notify`
- **Apple Health:** `GET /api/diary/health-key`, `POST /api/diary/health-key/rotate`, `POST /api/health/sync` (public, `X-API-Key`)
- **Admin Observability (JWT via gateway):** `GET /api/admin/overview`, `GET /api/admin/traces`, `GET /api/admin/traces/{id}`, `GET /api/admin/logs`
- **Internal (Docker network only):** `POST /internal/logs`, `POST /internal/traces`, `POST /internal/traces/{id}/steps`, `PATCH /internal/traces/{id}`

## Rules for Agents
- Every new table must be added both to `migrations/` AND auto-created via `CREATE TABLE IF NOT EXISTS` on startup so live Docker volumes upgrade seamlessly.
- In `push.go`, `Subscriber` must stay `"hello@calorivoice.uk"` (without `mailto:` prefix — `webpush-go` prepends it automatically, and double `mailto:` breaks Apple APNs).
- Daily burn uses `max(workouts_burned_kcal, apple_health_active_kcal)` to avoid double-counting Apple Watch workouts.
