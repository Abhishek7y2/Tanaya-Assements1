# WorkSphere

Multi-tenant project management and workflow automation platform built for the supplied 15-assessment project.

## Status

The repository foundation, tenant-safe PostgreSQL schema/migrations, API authentication, organization/project role checks, and initial project/task endpoints are in place. The first frontend dashboard remains a **static preview using synthetic data**; the FastAPI service has health routes. Signup/invitations, full task collaboration, live dashboard wiring, analytics, and remaining assessment features are still to come. See [`docs/PRD_AND_PROJECT_PLAN.md`](docs/PRD_AND_PROJECT_PLAN.md) for the analyzed requirements, architecture baseline, phased plan, acceptance criteria, and open decisions.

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

The web preview is at `http://localhost:3000`; API liveness is at `http://localhost:4000/api/v1/health/live`. The API exposes login/refresh/logout/me, organization memberships, and tenant-scoped project list/create routes. See [`services/api/README.md`](services/api/README.md) for auth configuration and route details.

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

The schema/migrations are in place, API readiness checks PostgreSQL, and authentication/project routes use Prisma. Task and milestone routes are still to come.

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
