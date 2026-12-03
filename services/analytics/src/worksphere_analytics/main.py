from fastapi import FastAPI

app = FastAPI(
    title="WorkSphere Analytics API",
    description=(
        "Bounded processing and analytics service. PostgreSQL remains the system of record; "
        "business authorization is owned by the Express API."
    ),
    version="0.1.0",
)


@app.get("/health/live", tags=["health"])
def liveness() -> dict[str, dict[str, str]]:
    """Confirm that this service process is running."""
    return {"data": {"status": "ok"}}


@app.get("/health/ready", tags=["health"])
def readiness() -> dict[str, dict[str, str]]:
    """Report readiness; no external dependency is required by this initial skeleton."""
    return {"data": {"status": "ready"}}
