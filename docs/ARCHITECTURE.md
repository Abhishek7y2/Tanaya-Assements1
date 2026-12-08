# WorkSphere architecture

## System context

```mermaid
flowchart LR
  Browser -->|HTTPS / localhost:3001| Web[Next.js web app]
  Browser -->|Bearer access token| API[Express API :4000]
  Web --> API
  API -->|tenant-scoped Prisma queries| Postgres[(PostgreSQL)]
  API -->|BullMQ jobs| Redis[(Redis)]
  API -->|secret-authenticated compute| Analytics[FastAPI analytics :8000]
  Workers[Notification / workflow / webhook / export workers] --> Postgres
  Workers --> Redis
  Workers -->|SMTP| Mailpit[Mailpit / SMTP]
  Workers -->|HMAC-signed POST| External[External webhook receivers]
  API -->|attachments & exports| Storage[(Local volume or S3/MinIO)]
  Workers --> Storage
```

PostgreSQL is the system of record. The Express API owns business authorization
(tenant scope, organization/project roles) on every request; FastAPI never
authorizes business data — it computes analytics and processes record batches
submitted by the API.

## Services

| Service                          | Tech                    | Responsibility                                                                                                                                         |
| -------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`                       | Next.js 16, React 19    | SPA: overview, projects, tasks, board, calendar, milestones, members, teams, inbox, automations, analytics, integrations, reports, settings, audit log |
| `services/api`                   | Express, Prisma, BullMQ | Versioned business API (`/api/v1`), auth, RBAC, realtime SSE, job producers                                                                            |
| `services/api` workers           | BullMQ consumers        | Notification/email delivery, workflow execution, webhook delivery, export generation                                                                   |
| `services/analytics`             | FastAPI                 | Analytics compute (`POST /analytics/compute`) and record processing (`POST /process/task-activity`: JSON, NDJSON, CSV)                                 |
| PostgreSQL 17                    | System of record        | All tenant data (24 Prisma models, 10 migrations)                                                                                                      |
| Redis 7                          | Queue broker            | BullMQ queues with durable Postgres job records created before enqueue                                                                                 |
| Mailpit                          | SMTP sandbox            | Local email capture at http://localhost:8025                                                                                                           |
| MinIO (`s3`) / S3Mock (`s3mock`) | S3-compatible storage   | Optional object storage when `ATTACHMENT_STORAGE_DRIVER=s3`; S3 path verified against S3Mock (MinIO image pull unavailable from dev network)           |

## Key flows

- **Auth**: email + password login issues a short-lived access token and a
  rotating, HttpOnly refresh cookie. Organization membership is resolved
  server-side per request (`requireOrganization`); project access is checked
  against `ProjectMembership`. Cross-tenant ids return 404.
- **Optimistic concurrency**: tasks, teams, projects, milestones, workflows,
  webhooks and exports carry a `version`. Writes must present the expected
  version; stale writes fail with `409 VERSION_CONFLICT`.
- **Notifications**: created transactionally with the triggering write
  (then enqueued with a stable BullMQ job id). The notification worker
  records in-app delivery and sends email over SMTP (or the console provider
  when `MAIL_HOST` is unset). Failures retry with backoff, then dead-letter.
- **Workflows**: rules are evaluated on task/milestone/project events; each
  evaluation writes a `WorkflowExecution` row before enqueueing.
- **Webhooks**: secrets are AES-256-GCM encrypted at rest, shown once at
  creation. Deliveries are HMAC-SHA256 signed
  (`x-worksphere-signature`, `x-worksphere-timestamp`) over `timestamp.body`.
- **Exports**: a durable `ExportJob` row scopes the request to projects the
  requester can access; the export worker renders CSV/JSON into attachment
  storage (30-day expiry).
- **Realtime**: clients mint a single-use, 60-second SSE ticket, then stream
  `GET /organizations/:id/events`. When `REDIS_URL` is configured, tickets are
  stored in Redis and consumed once via `GETDEL`, and events are distributed
  across API instances over Redis Pub/Sub (`worksphere:events:*`) with
  origin-instance and event-ID deduplication. When `REDIS_URL` is unset, the
  bus falls back to in-process listeners and an in-memory ticket map. Replay
  limitation: the 100-event replay buffer and `sinceId` sequence counters are
  maintained per instance, so cross-instance `sinceId` replay ordering is
  best-effort rather than globally ordered.
- **Analytics**: the API sends task snapshots to FastAPI with the shared
  `ANALYTICS_SERVICE_SECRET`. Metric formulas are documented in
  `docs/ANALYTICS_DEFINITIONS.md`.

## Configuration (secrets)

| Variable                    | Used by          | Notes                                             |
| --------------------------- | ---------------- | ------------------------------------------------- |
| `DATABASE_URL`              | API, workers     | Postgres connection string                        |
| `AUTH_ACCESS_TOKEN_SECRET`  | API              | Access-token signing secret (required, ≥32 chars) |
| `ANALYTICS_SERVICE_SECRET`  | API ↔ FastAPI    | Must match on both sides or analytics returns 502 |
| `WEBHOOK_SIGNING_SECRET`    | API              | Webhook secret encryption key                     |
| `REDIS_URL`                 | API, workers     | `redis://redis:6379` in Compose                   |
| `ATTACHMENT_STORAGE_DRIVER` | API, workers     | `local` (default, shared volume) or `s3`          |
| `ATTACHMENT_STORAGE_ROOT`   | API, workers     | Local storage root (`/data/storage` in Compose)   |
| `SEED_USER_PASSWORD`        | Seed script only | ≥16 chars; never committed                        |

Never commit real values. Compose defaults are local-development placeholders.
