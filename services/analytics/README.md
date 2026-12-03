# WorkSphere Analytics Service

Independently deployable Python/FastAPI service for bounded processing and analytics. PostgreSQL remains the system of record; this service must not become a second authoritative business-data store.

## Current routes

- `GET /health/live` — process liveness.
- `GET /health/ready` — readiness for the current dependency-free skeleton.
- `/docs` — FastAPI-generated API documentation.

## Run and verify

From the repository root:

```bash
python -m pip install -e "services/analytics[dev]"
python -m uvicorn worksphere_analytics.main:app --reload --port 8000
python -m pytest -q services/analytics/tests
python -m ruff check services/analytics/src services/analytics/tests
```

Analytics endpoints and formulas are not implemented yet. See [`../../docs/PRD_AND_PROJECT_PLAN.md`](../../docs/PRD_AND_PROJECT_PLAN.md) for the assessment requirements.
