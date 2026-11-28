# Distributed Job Processing Platform

Backend-first Plattform zur verteilten, asynchronen Verarbeitung von Hintergrundaufgaben mit TypeScript, Express, PostgreSQL (Drizzle), Redis/BullMQ und Vitest.

## Projektstruktur

```text
├── docs/              # Anforderungen, Architektur & Datenmodell
├── src/
│   ├── api/           # Express App & Routen
│   ├── config/        # Zod Environment-Validation
│   ├── core/          # Infrastrukturfreie Domain-Logik (TDD)
│   └── server.ts      # API-Entrypoint
└── tests/             # Vitest Unit- & API-Tests
```

## Setup & Befehle

```bash
cp .env.example .env
npm install
npm run dev        # Entwicklungsserver starten (tsx watch)
npm test           # Vitest Tests ausführen
npm run lint       # ESLint prüfen
npm run typecheck  # TypeScript prüfen
npm run build      # Nach dist/ bauen
```
