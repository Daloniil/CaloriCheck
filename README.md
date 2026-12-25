# CaloriCheck — Голосовой AI-трекер калорий и тренировок (PWA)

Self-hosted PWA-приложение для подсчёта калорий, БЖУ, дефицита и тренировок с голосовой диктовкой через **Whisper** + **Qwen 3.5** + **LangGraph** + **MCP** и системными **Web Push-уведомлениями**.

## Стек
- **Frontend (PWA):** Vite + React 19 + TypeScript + FSD + Zustand + shadcn/ui + Tailwind CSS v4 + `vite-plugin-pwa` (кастомный Service Worker `sw.ts` для Web Push и автообновлений)
- **Backend (Микросервисы на Go):**
  - `api-gateway` (`:8088`) — единая точка входа, JWT, проксирование API и PWA
  - `auth-service` (`:8081`) — базовая авторизация, профиль, расчёт BMR / TDEE
  - `diary-service` (`:8082`) — дневник питания, тренировки, статистика по диапазонам дат, кэш продуктов, Web Push (VAPID) и ежедневное напоминание в 22:00
- **AI & MCP (Python 3.12 в Docker):**
  - `ai-orchestrator` (`:8083`) — `faster-whisper` (декодирование через `ffmpeg`), асинхронная очередь задач (`202 Accepted` + polling), **LangChain / LangGraph** + локальная **Qwen 3.5** (`qwen3.5-35b-a3b` в LM Studio / Ollama)
  - `mcp-datetime` — резолв относительных дат («сегодня», «вчера», «позавчера», дни недели)
  - `mcp-nutrition` — **Open Food Facts API v2** + **USDA FoodData Central** + кэш в PostgreSQL (`JSONB` + `pg_trgm`)
  - `mcp-workout` — расчёт расхода калорий по MET-таблице и весу пользователя
  - `mcp-diary` — чтение существующих записей для голосового редактирования и удаления
- **БД:** PostgreSQL 16 (реляционные таблицы + `JSONB` с GIN-индексами + `pg_trgm`)
- **Удалённый HTTPS-доступ:** Cloudflare Named Tunnel (`cloudflared`)

## Быстрый старт

1. Скопируй `.env.example` в `.env` и заполни значения (`LLM_BASE_URL`, `LLM_MODEL`, `JWT_SECRET`, `CLOUDFLARE_TUNNEL_TOKEN`).
2. Включи Local Server в LM Studio (или Ollama) с моделью `qwen3.5-35b-a3b`.
3. Подними стек:
   ```bash
   docker compose up -d --build
   ```
4. Локальный адрес: `http://127.0.0.1:8088`
