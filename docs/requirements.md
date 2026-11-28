# Anforderungen, Use Cases & Scope (JOB-001)

## 1. Ziel & Scope

Entwicklung einer **Backend-first Distributed Job Processing Platform**, die zeitaufwendige Hintergrundaufgaben asynchron über **PostgreSQL → Dispatcher → Redis/BullMQ → Worker** verarbeitet.

**In-Scope:**
- REST-API (`Express`, `TypeScript`, `Zod`) für Jobs, Status, Abbruch, Worker & API-Keys
- Persistenz in **PostgreSQL (Drizzle)** + Queue/PubSub in **Redis/BullMQ**
- Parallele Worker, Retries (Backoff), Timeouts, Heartbeats & Crash-Recovery
- Logging (**Pino**), Monitoring (**Prometheus + Grafana**), **Vitest TDD** & **k6**-Benchmarks
- Einfaches **React-Dashboard** & Deployment per **Docker Compose** auf Netcup VPS

**Out-of-Scope:**
- Benutzerkonten / OAuth-Login (Zugriff erfolgt über API-Keys)
- Multi-Node-Cluster (Kubernetes/KEDA) & DB-Replikation *(nur als Ausblick)*
- Ausführung von unsicherem Fremdcode in Micro-VMs

---

## 2. Referenz-Use-Cases

### UC-01: Code-Analyse (`code-analysis`)
- **Zweck:** CPU-lastiger Beispiel-Job (Code-Metriken, TODO-/Regel-Check auf übergebenen Dateien).
- **Ablauf:** `POST /api/jobs` → `202 Accepted` → Worker analysiert Dateien, meldet Fortschritt und speichert den Report in PostgreSQL (`completed`).
- **Warum:** Gut geeignet, um CPU-Skalierung bei `1 / 2 / 4 / 8` Workern zu messen.

### UC-02: Datenverarbeitung (`data-processing`)
- **Zweck:** Batch-Verarbeitung von Datensätzen (Bereinigung, Filterung, Aggregation in Chunks).
- **Ablauf:** `POST /api/jobs` (optional geplant / mit `Idempotency-Key`) → Worker verarbeitet Chunks mit Fortschritt & Logs → speichert Ergebnis in PostgreSQL.
- **Warum:** Gut geeignet für Live-Fortschritt, Timeouts, Abbruch (`cancel`) und Crash-Tests.

---

## 3. Anforderungen & messbare Akzeptanzkriterien

### Funktionale Anforderungen
- **Jobs erstellen & lesen:** `POST /api/jobs` liefert `202 Accepted` + `jobId` (bei ungültiger Payload `400`); `GET /api/jobs` und `GET /api/jobs/:id` liefern aktuellen Status & Ergebnis.
- **Job-State-Machine:** Nur gültige Übergänge (`pending → queued → active → completed/failed/cancelled`) sind erlaubt; ungültige Übergänge werden blockiert.
- **Queue & mehrere Worker:** Mindestens 2 Worker verarbeiten Jobs parallel; kein Job wird doppelt gleichzeitig ausgeführt.
- **Eigene Job-Typen:** Neue Job-Typen werden per Handler-Registry + Zod-Schema registriert; unbekannte Typen werden mit `400` abgelehnt.
- **Retries & Timeouts:** Fehlschläge werden mit exponentiellem Backoff bis `maxAttempts` wiederholt und danach als `failed` markiert; Jobs über `timeoutMs` werden abgebrochen.
- **Prioritäten & Scheduling:** `high`-Jobs werden vor `low`-Jobs verarbeitet; verzögerte Jobs starten nicht vor `scheduledAt`.
- **Job-Abbruch:** `POST /api/jobs/:id/cancel` entfernt wartende Jobs und stoppt laufende Jobs sauber ohne Retry.
- **Worker-Health & Recovery:** Worker senden Heartbeats; bei Worker-Kill wird der Ausfall erkannt und der hängende Job automatisch von einem anderen Worker fertiggestellt.
- **Live-Updates & Auth:** Fortschritt/Logs sind live abrufbar (SSE); geschützte Endpunkte lehnen ungültige `X-API-Key`-Header mit `401` ab.

### Nichtfunktionale Anforderungen
- **Performance (k6):** API `p95 < 200 ms`, Fehlerrate `< 1 %` unter Normallast.
- **Skalierbarkeit:** Messbarer Durchsatzgewinn (Jobs/min) beim Hochskalieren von `1 → 2 → 4` Workern.
- **Fehlertoleranz:** `0 %` verlorene Jobs bei Worker-Crash; Recovery innerhalb von `≤ 30 s`.
- **Testbarkeit:** Kernlogik (State, Retry, Priorisierung, Registry) per **Vitest TDD** (`Red → Green → Refactor`).
- **Observability & Betrieb:** Strukturierte Pino-Logs (`jobId`, `workerId`, `requestId`), Prometheus/Grafana-Metriken, reproduzierbar via `docker compose up` mit Container-Limits.

---

## 4. MoSCoW-Priorisierung

- **Must-Have:** Anforderungen & Architektur, Datenmodell & State Machine, Job-API, Queue & mehrere Worker, eigene Job-Typen, Retries, Timeouts, Vitest TDD, Pino-Logging, Abschlussdoku.
- **Should-Have:** Prioritäten & Scheduling, Job-Abbruch, Worker-Heartbeats & Crash-Recovery, Live-Status/Fortschritt, API-Keys, Prometheus & Grafana, Integration-/E2E-Tests, Docker & VPS-Deployment.
- **Could-Have:** Live-Logs, React-Dashboard, CI/CD-Pipeline, k6-Lasttests & Worker-Scaling-Benchmarks.
- **Nice-to-Have:** Bottleneck-Analyse & Optimierung, automatische Worker-Skalierung (`AUTOSCALE_ENABLED`).
