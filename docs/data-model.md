# Datenmodell & Job-State-Machine (JOB-003)

## 1. Datenmodell (PostgreSQL + Drizzle ORM)

```mermaid
erDiagram
    JOB_TYPES ||--o{ JOBS : "defines"
    API_KEYS ||--o{ JOBS : "creates"
    WORKERS ||--o{ JOBS : "processes"
    JOBS ||--o{ JOB_EVENTS : "records"

    JOB_TYPES {
        text name PK
        text description
        int default_timeout_ms
        int default_max_attempts
        boolean enabled
        timestamp created_at
    }

    JOBS {
        uuid id PK
        text type FK
        text status
        int priority
        jsonb payload
        jsonb result
        text error
        int progress
        int attempts
        int max_attempts
        int timeout_ms
        text idempotency_key UK
        timestamp scheduled_at
        timestamp started_at
        timestamp completed_at
        text worker_id FK
        uuid api_key_id FK
        timestamp created_at
        timestamp updated_at
    }

    JOB_EVENTS {
        uuid id PK
        uuid job_id FK
        text type
        text level
        text message
        jsonb meta
        timestamp created_at
    }

    WORKERS {
        text id PK
        text hostname
        text status
        int concurrency
        uuid current_job_id
        timestamp last_heartbeat_at
        timestamp started_at
    }

    API_KEYS {
        uuid id PK
        text name
        text key_prefix
        text key_hash UK
        jsonb scopes
        boolean active
        timestamp last_used_at
        timestamp expires_at
        timestamp revoked_at
        timestamp created_at
    }
```

### Feld-Hinweise & Indizes
- **`JOB_EVENTS.type`:** `state_change`, `progress`, `log`, `retry`, `error` (deckt Status-Historie und Job-Logs in einer Tabelle ab).
- **`JOBS.priority`:** Ganzzahl nach BullMQ-Konvention (kleiner = höhere Priorität, z. B. `high = 1`, `normal = 5`, `low = 10`).
- **Indizes:**
  - `jobs(status, priority, created_at)` — schneller Batch-Abruf für Outbox-Dispatcher & API-Filter
  - `job_events(job_id, created_at)` — chronologische Timeline & Logs pro Job
  - Unique-Indizes auf `jobs(idempotency_key)` (partial, `WHERE NOT NULL`) und `api_keys(key_hash)`

---

## 2. Job-State-Machine

```mermaid
stateDiagram-v2
    [*] --> pending : POST /api/jobs
    pending --> scheduled : scheduledAt in Zukunft
    pending --> queued : Dispatcher -> BullMQ
    pending --> cancelled : Cancel

    scheduled --> queued : Fälligkeit erreicht
    scheduled --> cancelled : Cancel

    queued --> active : Worker Pull + Lock
    queued --> cancelled : Cancel (aus Queue entfernt)

    active --> completed : Handler erfolgreich
    active --> queued : Fehler / Timeout / Stalled (attempts < max)
    active --> failed : Retries erschöpft (Dead-Letter)
    active --> cancelled : Cancel (AbortSignal, kein Retry)

    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

### Erlaubte Zustandsübergänge (TDD-Vertrag für `JOB-008`)

| Von | Erlaubt nach | Bedingung / Auslöser |
|---|---|---|
| `pending` | `scheduled`, `queued`, `cancelled` | Dispatcher-Übergabe, Zukunfts-Schedule oder Abbruch |
| `scheduled` | `queued`, `cancelled` | `scheduledAt` erreicht oder Abbruch |
| `queued` | `active`, `cancelled` | Worker zieht Job oder Abbruch vor Start |
| `active` | `completed`, `queued`, `failed`, `cancelled` | Erfolg; Retry/Stalled (`attempts < maxAttempts`); Dead-Letter (`attempts >= maxAttempts`); kooperativer Abbruch (`AbortSignal`, kein Retry) |
| `completed` | *(keine)* | Terminal – jeder weitere Übergang wird blockiert (`409 Conflict`) |
| `failed` | *(keine)* | Terminal – endgültiger Fehlerzustand |
| `cancelled` | *(keine)* | Terminal – abgebrochene Jobs dürfen nie wieder anlaufen |

---

## 3. Persistenzstrategie: PostgreSQL vs. Redis

| Kriterium | PostgreSQL (Drizzle ORM) | Redis + BullMQ |
|---|---|---|
| **Rolle** | **Source of Truth** (dauerhafte Speicherung) | **Execution- & Realtime-Schicht** (schnell, flüchtig) |
| **Gespeicherte Daten** | `jobs`, `job_types`, `job_events` (Historie & Logs), `workers`, `api_keys` | Priority-/Delay-/Cron-Queues, Job-Locks, Retry-Timer, Pub/Sub-Events, Worker-Heartbeat-TTLs (`15 s`), optional API-Key-Cache (`60 s`) |
| **Vorteile** | ACID-Transaktionen, Filter/Suche, dauerhafte Historie, Audit | Sub-Millisekunden Queueing, Locks, TTL-Expiry, Pub/Sub für SSE & Cancel |

### Konsistenzregeln
1. **PostgreSQL zuerst (Outbox):** Jeder Job wird zuerst in PostgreSQL (`pending`) persistiert; der Outbox-Dispatcher überträgt ihn mit `jobId`-Deduplizierung an BullMQ → kein Jobverlust bei kurzzeitigem Redis-Ausfall.
2. **Kein schwerer State in Redis:** BullMQ speichert nur kompakte Job-Referenzen/Payloads; vollständige Ergebnisse, Fehler und Logs liegen in PostgreSQL.
3. **Redis-Persistenz:** AOF (`appendonly yes`) aktiviert, damit laufende Queues einen Container-Neustart überstehen; PostgreSQL bleibt dennoch führend.
