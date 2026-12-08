# WorkSphere

Multi-tenant project management and workflow automation platform built for the supplied 15-assessment project.

## Status

WorkSphere now has a working core vertical slice: tenant-safe PostgreSQL/Prisma data, authentication and invitations, organizations/teams/members, projects/milestones, tasks/subtasks, threaded comments with mentions/reactions, attachments, notifications with BullMQ email/in-app delivery, workflow automation, signed webhooks, realtime SSE, CSV/JSON exports, and FastAPI analytics. Remaining submission work is tracked in [`docs/assessments/evidence-index.md`](docs/assessments/evidence-index.md) — notably hosted deployment, backup/restore drills, incident reports, broader E2E coverage, and final evidence capture. See [`docs/PRD_AND_PROJECT_PLAN.md`](docs/PRD_AND_PROJECT_PLAN.md) for the analyzed requirements and acceptance criteria.

## Planned architecture

- `apps/web` — Next.js App Router frontend.
- `services/api` — Node.js/Express versioned business API.
- `services/analytics` — independently deployable Python/FastAPI processing and analytics service.
- `packages/shared` — shared TypeScript contracts/validation where appropriate.
- `infra` — Docker, local environment, and GitHub Actions configuration.
- `docs/assessments` — assessment evidence and implementation notes.

PostgreSQL is the system of record. Redis is used for asynchronous jobs/cache, not as authoritative business storage. Express owns business authorization and writes; FastAPI owns bounded analytics/processing only.

## Prerequisites

- Node.js 20.9+ (Node.js 24 is available in the current environment).
- npm, Python 3.11+, Git, and Docker Desktop for the planned full local stack.

## Local setup

Install the JavaScript workspaces:

```bash
npm install
```

Copy `services/api/.env.example` to `services/api/.env` for the API and Prisma commands. Copy the root `.env.example` to `.env` only if you want to override Docker Compose defaults.

Run each development service in a separate terminal:

```bash
npm run dev --workspace web
npm run dev --workspace @worksphere/api
```

The web preview is at `http://localhost:3001`; API liveness is at `http://localhost:4000/api/v1/health/live`. Background workers can be started with `npm run worker:notifications`, `npm run worker:workflows`, `npm run worker:webhooks`, and `npm run worker:exports` (all `--workspace @worksphere/api`). See [`services/api/README.md`](services/api/README.md) for routes and configuration.

Install and run the Python service:

```bash
python -m pip install -e "services/analytics[dev]"
python -m uvicorn worksphere_analytics.main:app --reload --port 8000
```

FastAPI health routes are `/health/live` and `/health/ready`; interactive docs are at `/docs`.

Run current checks:

```bash
npm run lint --workspace web
npm run build --workspace @worksphere/api
npm test --workspace @worksphere/api
python -m pytest -q services/analytics/tests
python -m ruff check services/analytics/src services/analytics/tests
```

Start local PostgreSQL and Redis (Docker Desktop must be running):

```bash
docker compose up -d postgres redis
```

The API's `services/api/.env` supplies the local database URL, token-signing secret, and other API settings. Apply committed migrations with:

```bash
npm run db:validate --workspace @worksphere/api
npm run db:deploy --workspace @worksphere/api
```

The schema/migrations are in place and API readiness checks PostgreSQL.

## Full Docker stack

Docker Desktop must be running. From the repository root:

```bash
docker compose up --build
```

This starts PostgreSQL, Redis, Mailpit (SMTP sandbox), FastAPI analytics, the Express API, notification/workflow/webhook/export workers, and the web app. Attachments and exports use a shared local storage volume by default; add `--profile s3` (and `ATTACHMENT_STORAGE_DRIVER=s3`) to also run MinIO as the S3 sandbox. The API container applies Prisma migrations on startup.

- Web: `http://localhost:3001`
- API: `http://localhost:4000/api/v1/health/live`
- Analytics: `http://localhost:8000/health/live`
- MinIO console (with `--profile s3`): `http://localhost:9001`
- Mailpit UI: `http://localhost:8025`

Set strong values for `AUTH_ACCESS_TOKEN_SECRET`, `ANALYTICS_SERVICE_SECRET`, `WEBHOOK_SIGNING_SECRET`, and MinIO credentials in your shell or a local `.env` before non-local use; Compose defaults are for local development only.

The Compose init script creates a separate `worksphere_test` database on a fresh volume. Apply the same committed migration to it by temporarily setting `DATABASE_URL` to the `TEST_DATABASE_URL` value from `services/api/.env`, then run the integration tests (their setup also points the API readiness probe at the test database):

```bash
npm run db:deploy --workspace @worksphere/api
npm run test:integration --workspace @worksphere/api
```

## Security and data

- Use synthetic data and sandbox integrations only.
- Never commit `.env`, credentials, production data, or real user/customer records.
- Client-side checks improve usability but do not replace server-side authorization.
- Any integration that is mocked or incomplete will be explicitly identified in the assessment evidence.
