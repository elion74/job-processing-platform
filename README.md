# Distributed Job Processing Platform

Backend-first Plattform zur verteilten, asynchronen Verarbeitung von Hintergrundaufgaben mit TypeScript, Express, PostgreSQL (Drizzle), Redis/BullMQ und Vitest.

## Projektstruktur

```text
├── docs/              # Anforderungen, Architektur & Datenmodell
├── drizzle/           # Generierte SQL-Migrationen
├── infra/             # Prometheus-Konfiguration
├── src/
│   ├── api/           # Express App & Routen
│   ├── config/        # Zod Environment-Validation
│   ├── core/          # Infrastrukturfreie Domain-Logik (TDD)
│   ├── db/            # Drizzle Schema, Client, Migrationen & Repositories
│   ├── queue/         # Redis/BullMQ Queue, Outbox-Dispatcher & Worker-Consumer
│   └── server.ts      # API-Entrypoint
└── tests/             # Vitest Unit- & Integrationstests
```

## Setup & Befehle

```bash
cp .env.example .env
npm install
npm run dev              # Entwicklungsserver starten (tsx watch)
npm test                 # Unit-Tests ohne externe Dienste
npm run test:integration # DB- & Redis/BullMQ-Integrationstests (benötigt Postgres & Redis)
npm run db:generate      # SQL-Migration aus Drizzle-Schema erzeugen
npm run db:migrate       # Migrationen auf DATABASE_URL anwenden
npm run lint             # ESLint prüfen
npm run typecheck        # TypeScript prüfen
npm run build            # Nach dist/ bauen
```

## Docker (Dev & Production)

```bash
# Dev: nur PostgreSQL & Redis für lokale Entwicklung
docker compose -f docker-compose.dev.yml up -d postgres redis

# Dev: gesamter Stack inkl. API mit Hot Reload
docker compose -f docker-compose.dev.yml up --build

# Production (VPS / Coolify): API, PostgreSQL, Redis, Prometheus, Grafana
docker compose up -d --build
```

## REST-API (Jobs)

- `GET /health` – Healthcheck
- `POST /api/jobs` – Job erstellen (`202 Accepted`, optional `Idempotency-Key`-Header oder `idempotencyKey` im Body → Replay liefert `200 OK`)
- `GET /api/jobs` – Jobs auflisten (Filter: `status`, `type`, `limit`, `offset`)
- `GET /api/jobs/:id` – Job inkl. `events`-Historie abrufen (`404` wenn unbekannt, `400` bei ungültiger UUID)
