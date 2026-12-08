# Runbook

## Local development (host processes)

Prerequisites: Node 22, Python 3.12, Docker (for Postgres/Redis).

```bash
docker compose up -d postgres redis mailpit   # backing services
npm ci                                          # install workspace dependencies
python -m pip install -e "services/analytics[dev]"
```

Then in separate terminals (values from `services/api/.env`):

```bash
npm run dev --workspace @worksphere/api        # http://localhost:4000
npm run dev --workspace web                     # http://localhost:3001
uvicorn worksphere_analytics.main:app --port 8000
npm run worker:notifications --workspace @worksphere/api
npm run worker:workflows --workspace @worksphere/api
npm run worker:webhooks --workspace @worksphere/api
npm run worker:exports --workspace @worksphere/api
```

Seed demo accounts (owner/member at `*@tanaya.example`):

```bash
# requires SEED_USER_PASSWORD (>= 16 chars) in services/api/.env
npm run db:seed --workspace @worksphere/api
```

Mailpit UI: http://localhost:8025 (SMTP on 1025). Integration tests use an
isolated `worksphere_test` database (`TEST_DATABASE_URL`), see
`services/api/README.md`.

## Full Docker stack

Docker Desktop must be running.

```bash
docker compose up --build        # web, api, analytics, workers, postgres, redis, mailpit
docker compose --profile s3 up   # additionally MinIO; set ATTACHMENT_STORAGE_DRIVER=s3
```

- Web: http://localhost:3001 · API: http://localhost:4000/api/v1/health/live
- Analytics: http://localhost:8000/health/live · Mailpit: http://localhost:8025
- Attachments/exports default to the shared `worksphere-storage` volume
  (`ATTACHMENT_STORAGE_ROOT=/data/storage`) so API and workers see the same files.
- S3-compatible alternatives: MinIO under `--profile s3`, or Adobe S3Mock
  under `--profile s3mock` (port 9090) with
  `ATTACHMENT_STORAGE_DRIVER=s3 ATTACHMENT_S3_ENDPOINT=http://s3mock:9090`.
  S3Mock is in-memory — objects do not survive its restart (verified).
- The API container runs `prisma migrate deploy` on startup.

## Backup and restore

```bash
# backup (custom format) from the postgres container
docker exec worksphere-postgres-1 pg_dump -U worksphere -d worksphere -Fc -f /tmp/backup.dump
docker cp worksphere-postgres-1:/tmp/backup.dump ./backup.dump

# restore into a fresh database
docker exec worksphere-postgres-1 createdb -U worksphere worksphere_restore
docker cp ./backup.dump worksphere-postgres-1:/tmp/backup.dump
docker exec worksphere-postgres-1 pg_restore -U worksphere -d worksphere_restore --no-owner /tmp/backup.dump
```

Verify row counts match after restore, then drop the drill database.
See `docs/resilience/INCIDENT_DRILLS.md` for the recorded drill.

## Health checks

| Endpoint                                 | Meaning                   |
| ---------------------------------------- | ------------------------- |
| `GET /api/v1/health/live`                | API process up            |
| `GET /api/v1/health/ready`               | API can reach PostgreSQL  |
| `GET http://localhost:8000/health/live`  | FastAPI process up        |
| `GET http://localhost:8000/health/ready` | FastAPI secret configured |

## Troubleshooting

- **Analytics UI shows unavailable (502):** `ANALYTICS_SERVICE_SECRET` differs
  between the API and FastAPI environments. Set the same value on both.
- **Port already in use:** a host `npm run dev` API/web may hold 3001/4000.
  Stop it before `docker compose up` (Compose binds those ports).
- **`docker compose ps` shows workers unhealthy:** cosmetic — workers reuse
  the API image; Compose disables their healthcheck. Check
  `docker compose logs <worker>` for `*_worker_started` instead.
- **Attachments fail in Docker:** ensure the API/workers run the current
  Compose file so `worksphere-storage` is mounted at `/data/storage`
  (or use `--profile s3` with `ATTACHMENT_STORAGE_DRIVER=s3`).
- **Reset local data:** `docker compose down -v` deletes local volumes
  (postgres, redis, storage). Development data only — never on a server.
