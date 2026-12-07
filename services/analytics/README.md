# WorkSphere Analytics Service

Independently deployable Python/FastAPI service for bounded processing and analytics. PostgreSQL remains the system of record; this service must not become a second authoritative business-data store.

## Current routes

- `GET /health/live` — process liveness.
- `GET /health/ready` — readiness; requires `ANALYTICS_SERVICE_SECRET` (or the explicit local-only `ANALYTICS_ALLOW_UNAUTHENTICATED=1` override).
- `POST /analytics/compute` — compute summary, workload, project-health, and delivery-trend metrics from an Express-supplied parent-task snapshot.
- `POST /process/task-activity` — process JSON or NDJSON task-activity records with per-record validation and aggregate counts.
- `/docs` — FastAPI-generated API documentation.

Protected routes require the `X-Analytics-Service-Secret` header matching `ANALYTICS_SERVICE_SECRET`. The browser must not call this service directly; Express authorizes the user, snapshots scoped tasks, and proxies the computed result.

Metric formulas are documented in [`../../docs/ANALYTICS_DEFINITIONS.md`](../../docs/ANALYTICS_DEFINITIONS.md).

## Run and verify

From the repository root:

```bash
python -m pip install -e "services/analytics[dev]"
$env:ANALYTICS_SERVICE_SECRET = "<generate-a-long-random-local-secret>"
python -m uvicorn worksphere_analytics.main:app --reload --port 8000
python -m pytest -q services/analytics/tests
python -m ruff check services/analytics/src services/analytics/tests
```

In the Express API environment, set the same secret and `ANALYTICS_SERVICE_URL=http://localhost:8000`.
