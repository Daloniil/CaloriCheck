# Auth Service (`services/auth-service`)

## Purpose
User authentication, JWT issuance, and body-metrics profile management (`users` and `user_profiles` tables in PostgreSQL).

## Responsibilities
- `POST /api/auth/register` — creates user (`bcrypt` password hash) and initial body profile (`age`, `height_cm`, `weight_kg`, `sex`, `timezone`) in one transaction; returns JWT + profile.
- `POST /api/auth/login` — verifies credentials and issues HS256 JWT.
- `GET /api/profile` — returns profile with computed `bmr` (Mifflin-St Jeor), `tdee`, and `daily_target_kcal`.
- `PUT /api/profile` — updates body metrics and recalculates telemetry.
- `GET /health` — health check (verifies DB pool).

## Key Files
- `main.go` — HTTP handlers, bcrypt/JWT logic, BMR/TDEE calculator, async log shipper to `diary-service`.
- `Dockerfile` — Multi-stage Alpine Go build.

## Environment Variables
- `PORT` (default `8081`)
- `DATABASE_URL`
- `JWT_SECRET`
- `JWT_REFRESH_TTL_HOURS` (default `720`)
- `DIARY_SERVICE_URL` (default `http://diary-service:8082`, used for `/internal/logs`)

## Rules for Agents
- Never log plaintext passwords or JWT tokens.
- Keep `computeMetrics` in sync with the live preview formula in `frontend/src/pages/ProfilePage/ProfilePage.tsx`.
- Always read `X-User-ID` from trusted gateway header on protected profile endpoints.
