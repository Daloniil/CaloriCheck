.PHONY: up down logs rebuild dev-front

up:
	docker compose up -d --build

down:
	docker compose down

logs:
	docker compose logs -f --tail=100

rebuild:
	docker compose build --no-cache && docker compose up -d

dev-front:
	cd frontend && npm run dev
