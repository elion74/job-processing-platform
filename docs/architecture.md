# Architektur & Komponentenverantwortung (JOB-002)

## 1. Komponentenverantwortung

| Komponente | Verantwortung |
|---|---|
| **Reverse Proxy (Coolify: Caddy/Traefik)** | Einziger Einstiegspunkt (`:80/:443`), Auto-HTTPS, Routing (`/`, `/api/*`, Grafana), ungepuffertes SSE. |
| **Express.js API (TS, Zod, Pino)** | REST-API (`POST/GET /api/jobs`, `cancel`, `workers`, `keys`, Admin-Metrik-Abfrage von Prometheus), API-Key-Auth (SHA-256), Zod-Validierung, SSE-Streams, `/metrics`. |
| **Core Domain (`packages/core`)** | Infrastrukturfreie Logik (State Machine, Retry-Policy, Prioritäten, Job-Registry) für schnelles Vitest-TDD. |
| **PostgreSQL + Drizzle ORM** | Source of Truth für `jobs`, `job_logs`, `workers` und `api_keys`. |
| **Outbox Dispatcher (Node.js)** | Holt `pending`-Jobs per `FOR UPDATE SKIP LOCKED` aus PostgreSQL, legt sie mit `jobId` in BullMQ ab und setzt `queued`. |
| **Redis + BullMQ** | Prioritäts-/Delay-/Cron-Queues, Retries/DLQ, Pub/Sub (Live-Events & Cancel) und Worker-Heartbeats (TTL). |
| **Worker Pool (`1..N` Container)** | Zieht Jobs aus BullMQ, führt Handler mit Timeout & `AbortSignal` aus, meldet Progress/Logs/Heartbeats, speichert Ergebnisse in PostgreSQL. |
| **Health Monitor** | Erkennt ausgefallene Worker über abgelaufene Heartbeat-TTLs und löst Stalled-Job-Recovery aus. |
| **Monitoring & UI** | **Pino** (JSON-Logs), **Prometheus + cAdvisor + Grafana** (Metriken/Benchmarks), schlankes **React Admin-Dashboard** (Server-Load, Queue, Worker & Live-Logs via API/SSE). |

---

## 2. Systemarchitektur (Daten-, Event- & Monitoring-Flüsse)

```mermaid
flowchart TB
    CLIENT["Clients / React Dashboard / k6"] -->|"HTTPS (REST & SSE)"| PROXY["Reverse Proxy (Coolify)"]
    PROXY -->|"/"| UI["React UI"]
    PROXY -->|"/api/* & SSE"| API["Express API (Zod · Pino · /metrics)"]
    PROXY -->|"grafana"| GRAF["Grafana"]

    API -->|"1. INSERT pending"| PG[("PostgreSQL + Drizzle")]
    PG -->|"2. SKIP LOCKED"| DISP["Outbox Dispatcher"]
    DISP -->|"3. Enqueue (jobId)"| REDIS[("Redis + BullMQ")]
    DISP -->|"4. UPDATE queued"| PG

    REDIS <-->|"5. Pull & Locks"| WORKER["Worker Pool (1..N)"]
    WORKER -->|"6. Result & Logs"| PG
    WORKER -.->|"Progress, Logs, Heartbeats (Pub/Sub)"| REDIS
    API <-->|"SSE Events & Cancel (Pub/Sub)"| REDIS

    HEALTH["Health Monitor"] <-->|"Heartbeat-TTL & Stalled"| REDIS
    HEALTH -->|"Worker offline / Requeue"| PG

    PROM["Prometheus + cAdvisor"] -.->|"Scrape /metrics"| API
    PROM -.->|"Scrape Metriken"| WORKER
    API -.->|"Query Server-Load & Metriken (Admin-API)"| PROM
    PROM --> GRAF
```

---

## 3. Zentrale Abläufe

### Normaler Ablauf (Happy Path & Live-Updates)
```mermaid
sequenceDiagram
    participant C as Client / UI
    participant API as Express API
    participant PG as PostgreSQL
    participant D as Dispatcher
    participant R as Redis / BullMQ
    participant W as Worker

    C->>API: POST /api/jobs (X-API-Key, Payload)
    API->>PG: INSERT job (status = pending)
    API-->>C: 202 Accepted (jobId)

    D->>PG: Pending Jobs holen (SKIP LOCKED)
    D->>R: queue.add (jobId, priority)
    D->>PG: UPDATE status = queued

    W->>R: Job ziehen & Lock setzen
    W-->>R: Heartbeats, Progress & Logs (Pub/Sub)
    R-->>API: Live-Events
    API-->>C: Live-Updates (SSE)
    W->>PG: Ergebnis & status = completed speichern
```

### Worker-Ausfall & Recovery
```mermaid
sequenceDiagram
    participant C as Client / UI
    participant PG as PostgreSQL
    participant R as Redis / BullMQ
    participant W1 as Worker 1
    participant HM as Health Monitor
    participant W2 as Worker 2

    W1->>R: Job #42 aktiv + Heartbeat (TTL 15s)
    Note over W1: Worker 1 crasht (OOM / docker kill)
    Note over R: Heartbeat-TTL & Job-Lock laufen ab

    HM->>PG: Worker 1 -> offline
    R->>R: BullMQ markiert Job #42 als stalled -> Requeue
    HM-->>C: SSE Alert (Worker 1 offline)

    W2->>R: Job #42 übernehmen (attempt 2)
    W2->>PG: Ergebnis & status = completed speichern
```

---

## 4. Fehlerszenarien

- **Handler-Fehler / Timeout:** Ausführung bricht via `AbortSignal` ab → Exponential Backoff Retry bis `maxAttempts`, danach terminal `failed` (Dead-Letter) inkl. Fehler/Stacktrace in PostgreSQL.
- **Worker-Crash:** Heartbeat-TTL & Lock laufen ab → Health Monitor setzt Worker auf `offline`, BullMQ legt hängenden Job (`stalled`) erneut in die Queue.
- **Job-Abbruch (`POST /api/jobs/:id/cancel`):** Wartende Jobs werden entfernt; laufende Jobs erhalten über Redis Pub/Sub ein `AbortSignal` und enden als `cancelled` (**kein Retry**).
- **Redis-Ausfall:** API speichert weiter `pending` in PostgreSQL; der Outbox-Dispatcher schiebt alle Jobs nach Wiederverfügbarkeit über `jobId` (ohne Duplikate) nach.
- **Auth / Validierung:** Ungültige `X-API-Key`-Header erhalten `401`, ungültige Job-Typen/Payloads `400` vor DB-/Queue-Zugriff.

---

## 5. Skalierungsgrenzen (Netcup VPS 1000 G12)

- **CPU/RAM auf einem Host:** Feste vCPUs & RAM begrenzen die sinnvolle Worker-Zahl (ab `Worker > vCPUs` bremst Context-Switching bei CPU-Jobs). Docker-Resource-Limits (`cpus`, `memory`) verhindern OOM-Kills.
- **Single Point of Failure:** PostgreSQL und Redis laufen als Einzelinstanzen auf demselben VPS *(Ausblick: Multi-Node, PG HA + PgBouncer, Redis Cluster)*.
- **DB-Write-Last:** Sehr hohe Log-Raten können PostgreSQL belasten → Log-Batching und keine großen Binärdaten in DB/Redis.
- **API & Isolation:** Eine einzelne Express-Instanz ist single-threaded (stateless → bei Bedarf über Proxy skalierbar); Worker teilen sich dieselbe Node-Runtime *(Ausblick: getrennte Pools / Sandboxing & Kubernetes + KEDA)*.
