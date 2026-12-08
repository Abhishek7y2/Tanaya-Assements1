import csv
import io
import json
import os
import statistics
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

app = FastAPI(
    title="WorkSphere Analytics API",
    description=(
        "Bounded processing and analytics service. PostgreSQL remains the system of record; "
        "business authorization is owned by the Express API."
    ),
    version="0.1.0",
)

PRIORITY_WEIGHTS = {"URGENT": 4, "HIGH": 3, "NORMAL": 2, "LOW": 1}


def require_service_secret(
    x_analytics_service_secret: str | None = Header(default=None),
) -> None:
    expected = os.getenv("ANALYTICS_SERVICE_SECRET")
    if not expected:
        if os.getenv("ANALYTICS_ALLOW_UNAUTHENTICATED") == "1":
            return
        raise HTTPException(
            status_code=503,
            detail={"code": "ANALYTICS_NOT_CONFIGURED"},
        )
    if x_analytics_service_secret != expected:
        raise HTTPException(
            status_code=401,
            detail={"code": "ANALYTICS_UNAUTHORIZED"},
        )


class TaskSnapshot(BaseModel):
    id: str
    projectId: str
    projectName: str = ""
    status: str
    priority: str = "NORMAL"
    assigneeId: str | None = None
    assigneeName: str | None = None
    createdAt: datetime
    startDate: datetime | None = None
    dueDate: datetime | None = None
    completedAt: datetime | None = None


class AnalyticsRequest(BaseModel):
    tasks: list[TaskSnapshot]
    now: datetime | None = None
    rangeDays: int = Field(default=30, ge=1, le=90)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def compute_analytics(tasks: list[TaskSnapshot], now: datetime, range_days: int) -> dict[str, Any]:
    now = _aware(now)
    completed = [task for task in tasks if task.status == "DONE"]
    open_tasks = [task for task in tasks if task.status != "DONE"]
    overdue_tasks = [
        task for task in open_tasks if task.dueDate and _aware(task.dueDate) < now
    ]

    workload_map: dict[str, dict[str, Any]] = {}
    for task in open_tasks:
        key = task.assigneeId or "__unassigned__"
        entry = workload_map.setdefault(
            key,
            {
                "assigneeId": task.assigneeId,
                "assigneeName": task.assigneeName or "Unassigned",
                "openTasks": 0,
                "weightedLoad": 0,
                "overdueTasks": 0,
            },
        )
        entry["openTasks"] += 1
        entry["weightedLoad"] += PRIORITY_WEIGHTS.get(task.priority.upper(), 2)
        if task.dueDate and _aware(task.dueDate) < now:
            entry["overdueTasks"] += 1
    workload = sorted(
        workload_map.values(),
        key=lambda entry: (-entry["weightedLoad"], entry["assigneeName"]),
    )

    cycle_days: list[float] = []
    for task in completed:
        if task.completedAt:
            delta = (_aware(task.completedAt) - _aware(task.createdAt)).total_seconds() / 86400
            if delta >= 0:
                cycle_days.append(delta)

    projects_map: dict[str, dict[str, Any]] = {}
    for task in tasks:
        entry = projects_map.setdefault(
            task.projectId,
            {
                "projectId": task.projectId,
                "projectName": task.projectName or task.projectId,
                "totalTasks": 0,
                "completedTasks": 0,
                "openTasks": 0,
                "overdueTasks": 0,
            },
        )
        entry["totalTasks"] += 1
        if task.status == "DONE":
            entry["completedTasks"] += 1
        else:
            entry["openTasks"] += 1
            if task.dueDate and _aware(task.dueDate) < now:
                entry["overdueTasks"] += 1

    projects: list[dict[str, Any]] = []
    for entry in projects_map.values():
        total = entry["totalTasks"]
        progress = round(entry["completedTasks"] / total * 100) if total else 0
        if total == 0:
            score = None
            status = "No data"
        else:
            on_time_ratio = (
                1 - entry["overdueTasks"] / entry["openTasks"]
                if entry["openTasks"]
                else 1
            )
            score = round(progress * 0.7 + on_time_ratio * 30)
            status = "Healthy" if score >= 80 else "At risk" if score >= 60 else "Critical"
        projects.append(
            {
                **entry,
                "progress": progress,
                "healthScore": score,
                "healthStatus": status,
            }
        )
    projects.sort(key=lambda entry: (entry["healthScore"] is None, entry["healthScore"] or 0))

    trend_start = (now - timedelta(days=range_days - 1)).date()
    trend_map: dict[str, int] = {}
    for offset in range(range_days):
        trend_map[(trend_start + timedelta(days=offset)).isoformat()] = 0
    completed_in_range = 0
    for task in completed:
        if not task.completedAt:
            continue
        day = _aware(task.completedAt).date()
        if trend_start <= day <= now.date():
            key = day.isoformat()
            if key in trend_map:
                trend_map[key] += 1
                completed_in_range += 1
    delivery_trend = [
        {"date": day, "completed": count} for day, count in trend_map.items()
    ]

    return {
        "generatedAt": now.isoformat(),
        "rangeDays": range_days,
        "summary": {
            "totalTasks": len(tasks),
            "openTasks": len(open_tasks),
            "completedTasks": len(completed),
            "overdueTasks": len(overdue_tasks),
            "overdueRate": round(len(overdue_tasks) / len(open_tasks) * 100, 1)
            if open_tasks
            else 0,
            "completionRate": round(len(completed) / len(tasks) * 100, 1) if tasks else 0,
            "averageCycleDays": round(statistics.fmean(cycle_days), 2) if cycle_days else None,
            "medianCycleDays": round(statistics.median(cycle_days), 2) if cycle_days else None,
            "completedInRange": completed_in_range,
        },
        "workload": workload,
        "projects": projects,
        "deliveryTrend": delivery_trend,
    }


def _parse_datetime(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return _aware(parsed)


def process_activity_records(records: list[Any]) -> dict[str, Any]:
    processed = 0
    skipped = 0
    errors: list[dict[str, Any]] = []
    by_action: Counter[str] = Counter()
    by_status: Counter[str] = Counter()
    completed = 0
    cycle_days: list[float] = []

    def record_error(index: int, message: str) -> None:
        nonlocal skipped
        skipped += 1
        if len(errors) < 20:
            errors.append({"index": index, "message": message})

    for index, record in enumerate(records):
        if not isinstance(record, dict):
            record_error(index, "Record must be an object.")
            continue
        task_id = record.get("taskId") or record.get("task_id") or record.get("id")
        action = record.get("action")
        created_at = _parse_datetime(record.get("createdAt") or record.get("created_at"))
        if not isinstance(task_id, str) or not task_id.strip():
            record_error(index, "Record taskId is required.")
            continue
        if not isinstance(action, str) or not action.strip():
            record_error(index, "Record action is required.")
            continue
        if created_at is None:
            record_error(index, "Record createdAt must be an ISO-8601 timestamp.")
            continue

        processed += 1
        by_action[action] += 1
        status = record.get("status")
        if isinstance(status, str) and status.strip():
            by_status[status] += 1
        if action == "TASK_COMPLETED" or status == "DONE":
            completed += 1
        completed_at = _parse_datetime(record.get("completedAt") or record.get("completed_at"))
        if completed_at is not None:
            delta = (completed_at - created_at).total_seconds() / 86400
            if delta >= 0:
                cycle_days.append(delta)

    return {
        "processed": processed,
        "skipped": skipped,
        "errors": errors,
        "byAction": dict(by_action),
        "byStatus": dict(by_status),
        "completedTasks": completed,
        "averageCycleDays": round(statistics.fmean(cycle_days), 2) if cycle_days else None,
    }


@app.get("/health/live", tags=["health"])
def liveness() -> dict[str, dict[str, str]]:
    """Confirm that this service process is running."""
    return {"data": {"status": "ok"}}


@app.get("/health/ready", tags=["health"])
def readiness() -> dict[str, Any]:
    """Report readiness for authenticated analytics processing."""
    if not os.getenv("ANALYTICS_SERVICE_SECRET") and os.getenv(
        "ANALYTICS_ALLOW_UNAUTHENTICATED"
    ) != "1":
        return JSONResponse(
            status_code=503,
            content={
                "data": {
                    "status": "not_ready",
                    "reason": "service secret not configured",
                }
            },
        )
    return {"data": {"status": "ready"}}


@app.post(
    "/analytics/compute",
    tags=["analytics"],
    dependencies=[Depends(require_service_secret)],
)
def analytics_compute(payload: AnalyticsRequest) -> dict[str, Any]:
    now = _aware(payload.now or datetime.now(UTC))
    return {"data": compute_analytics(payload.tasks, now, payload.rangeDays)}


@app.post(
    "/process/task-activity",
    tags=["processing"],
    dependencies=[Depends(require_service_secret)],
)
async def process_task_activity(request: Request) -> dict[str, Any]:
    raw = (await request.body()).decode("utf-8", errors="replace")
    text = raw.strip()
    records: list[Any] = []
    parse_errors: list[dict[str, Any]] = []

    if text:
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict) and isinstance(parsed.get("records"), list):
                records = parsed["records"]
            elif isinstance(parsed, list):
                records = parsed
            elif isinstance(parsed, dict):
                records = [parsed]
            else:
                parse_errors.append({"index": 0, "message": "Payload must be a record list."})
        except json.JSONDecodeError:
            first_line = next(
                (line for line in text.splitlines() if line.strip()), ""
            )
            if "," in first_line and not first_line.lstrip().startswith(
                ("{", "[")
            ):
                reader = csv.DictReader(io.StringIO(text))
                headers = {
                    name.strip() for name in (reader.fieldnames or []) if name
                }
                if (
                    "action" in headers
                    and bool(headers & {"taskId", "task_id", "id"})
                    and bool(headers & {"createdAt", "created_at"})
                ):
                    records = list(reader)
                else:
                    parse_errors.append(
                        {
                            "index": 0,
                            "message": (
                                "CSV header must include taskId, action, "
                                "and createdAt columns."
                            ),
                        }
                    )
            else:
                for index, line in enumerate(text.splitlines()):
                    if not line.strip():
                        continue
                    try:
                        records.append(json.loads(line))
                    except json.JSONDecodeError:
                        parse_errors.append(
                            {"index": index, "message": "Invalid JSON line."}
                        )

    result = process_activity_records(records)
    result["skipped"] += len(parse_errors)
    result["errors"] = (parse_errors + result["errors"])[:20]
    result["received"] = len(records) + len(parse_errors)
    return {"data": result}
