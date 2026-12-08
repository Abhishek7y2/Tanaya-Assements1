# Deployment

The full stack is containerized (web, API, FastAPI analytics, four workers,
PostgreSQL, Redis, Mailpit/MinIO sandboxes). The same `docker-compose.yml`
verified locally is the deployment artifact; a hosted run still needs a
server/domain, which is an operational step, not a code step.

## Required environment (set real values, never commit them)

| Variable                                        | Purpose                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                             | Database password                                                               |
| `AUTH_ACCESS_TOKEN_SECRET`                      | Access-token signing (≥32 chars)                                                |
| `ANALYTICS_SERVICE_SECRET`                      | API ↔ FastAPI shared secret (must match)                                        |
| `WEBHOOK_SIGNING_SECRET`                        | Webhook secret encryption                                                       |
| `WEB_ORIGIN`                                    | Public web origin, e.g. `https://app.example.com`                               |
| `NEXT_PUBLIC_API_BASE_URL`                      | Public API base baked into the web build, e.g. `https://api.example.com/api/v1` |
| `MAIL_*`                                        | Real SMTP provider credentials (remove `MAIL_HOST=mailpit` override)            |
| `ATTACHMENT_STORAGE_DRIVER` + `ATTACHMENT_S3_*` | `s3` with a real bucket, or `local` with the shared volume                      |

Compose defaults are local-development placeholders only.

## Steps

1. Provision a host (any Docker-capable VM). Restrict inbound ports to
   80/443; databases bind to `127.0.0.1` in Compose and stay off the public
   network.
2. Clone the repository, write a server-only `.env` with the values above.
3. `docker compose up --build -d` — the API applies Prisma migrations on start.
4. Put a reverse proxy (nginx/Caddy) in front terminating HTTPS:

   ```nginx
   server {
     listen 443 ssl;
     server_name app.example.com;
     location / {
       proxy_pass http://127.0.0.1:3001;
     }
   }
   server {
     listen 443 ssl;
     server_name api.example.com;
     location / {
       proxy_pass http://127.0.0.1:4000;
     }
   }
   ```

5. Smoke checks: `https://api.example.com/api/v1/health/ready` returns
   `{"data":{"status":"ready"}}`, signing in works, analytics loads (secret
   aligned), and a test export downloads.
6. Backups: schedule `pg_dump -Fc` (see `docs/RUNBOOK.md`) plus volume
   snapshots for `worksphere-storage` if using the local driver.

## Rollback

Redeploy the previous image tags / `git revert` the release commit and
`docker compose up --build -d`. Migrations are additive; if a rollback must
cross a destructive migration, restore the pre-deploy backup instead.

## Status

- Local Docker stack: built and running (verified 2026-12-08).
- Hosted HTTPS deployment: pending server/domain credentials from the owner.

## Operations checklist (hosted run)

- Secrets live only in the server's environment (for example a `.env` file
  with `chmod 600`, or the host's secret manager) — never in git. Compose
  defaults are placeholders and must be overridden.
- A versioned reverse-proxy example is at `infra/deploy/nginx.conf.example`
  (HTTPS termination; SSE buffering disabled for the API). Validate with
  `nginx -t` after installing certificates.
- Schedule backups with `infra/deploy/backup.sh` (daily cron example in the
  script header; 14-day retention by default). Test a restore at least once
  per release (`docs/RUNBOOK.md`).
- Logs are structured JSON lines (`docker compose logs -f`); alert on
  readiness: `GET /api/v1/health/ready` and analytics `/health/ready`.
- Database/cache ports bind to `127.0.0.1` in Compose; keep them off the
  public network and reach them only through the proxy/host.
- Rollback: redeploy the previous images (`git revert` + rebuild) or restore
  the pre-deploy backup for data-affecting changes (see Rollback above).
