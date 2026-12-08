# Resilience drills and incident notes

Recorded 2026-12-08 against the local Docker stack. "Live" drills were
executed against the running containers; "automated" drills are covered by
the named integration tests, which run in CI.

## Backup / restore drill (live)

- Dumped the development database with `pg_dump -Fc`, copied the artifact out
  of the container, restored into a fresh `worksphere_restore_drill` database
  with `pg_restore --no-owner` (exit 0).
- Row counts matched the source exactly: **2 users, 1 project, 2 tasks**.
- Drill database and artifacts were removed afterwards.

## 1. Database outage (live)

- Stopped the PostgreSQL container for ~15 seconds.
- `GET /api/v1/health/ready` returned **503** while down (correct: readiness
  reflects DB reachability, liveness stays up).
- After restart, readiness returned **200** on the first check; data intact
  on the persistent volume.

## 2. Redis outage (live)

- Stopped Redis for ~10 seconds.
- Login still returned **200** (auth is DB-backed; only queues need Redis).
- Durable job rows (`NotificationDelivery`, `WorkflowExecution`,
  `WebhookDelivery`, `ExportJob`) remain in PostgreSQL while Redis is down.
- After restart, `redis-cli ping` returned `PONG` and workers resumed;
  containers run with `restart: unless-stopped`.

## 3. Duplicate jobs / notifications (automated)

- Producers write the durable row first, then enqueue with a stable BullMQ
  job id derived from the row id, so retries cannot double-send.
- Integration tests cover idempotent reactions (`PUT .../reactions` twice),
  duplicate invitation handling (409), and processor-level dedupe.

## 4. Email provider failure (automated + sandbox live)

- Mailpit sandbox verified live (UI http://localhost:8025 returns 200).
- Processor tests simulate SMTP failure: delivery retries with backoff and
  ends in a dead-letter state without failing the originating request
  (invitation emails are best-effort at request time).

## 5. Stale task update (live + automated)

- Live: `PATCH .../tasks/:id/status` with `expectedVersion =
current + 999` returned **409 VERSION_CONFLICT**.
- Integration tests cover stale writes for tasks, teams, projects,
  milestones, workflows, webhooks and exports.

## 6. Cross-tenant access attempt (live + automated)

- Live: owner token requesting `/organizations/<random-uuid>/projects`
  returned **404** (existence is not leaked across tenants).
- Integration tests cover foreign-organization tokens, viewer roles,
  suspended memberships and organization-role gates (including the new
  settings/audit endpoints: member rename → 403, member audit read → 403).

## Follow-ups

- Hosted monitoring/alerting on `/health/ready` and worker lag remains part
  of the deployment step (`docs/DEPLOYMENT.md`).
- Realtime SSE is single-instance (in-process replay buffer); horizontal
  scaling requires a shared pub/sub — see `docs/ARCHITECTURE.md`.
