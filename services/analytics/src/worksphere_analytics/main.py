import codecs
import csv
import json
import os
import statistics
import time
from collections import Counter
from collections.abc import AsyncIterator, Iterable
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


class _ActivityProcessor:
    """Incremental processor: feed one record at a time, keep only counters.

    Memory is bounded by the number of distinct actions/statuses/due dates,
    not by the number of records, so NDJSON/CSV streams of any size can be
    processed without materialising the input.
    """

    def __init__(self) -> None:
        self.processed = 0
        self.skipped = 0
        self.errors: list[dict[str, Any]] = []
        self.by_action: Counter[str] = Counter()
        self.by_status: Counter[str] = Counter()
        self.completed = 0
        self._cycle_total = 0.0
        self._cycle_count = 0
        self._latest_created_at: datetime | None = None
        self._open_by_due_date: Counter[datetime] = Counter()

    def record_error(self, index: int, message: str) -> None:
        self.skipped += 1
        if len(self.errors) < 20:
            self.errors.append({"index": index, "message": message})

    def feed(self, record: Any, index: int) -> None:
        if not isinstance(record, dict):
            self.record_error(index, "Record must be an object.")
            return
        task_id = record.get("taskId") or record.get("task_id") or record.get("id")
        action = record.get("action")
        created_at = _parse_datetime(record.get("createdAt") or record.get("created_at"))
        if not isinstance(task_id, str) or not task_id.strip():
            self.record_error(index, "Record taskId is required.")
            return
        if not isinstance(action, str) or not action.strip():
            self.record_error(index, "Record action is required.")
            return
        if created_at is None:
            self.record_error(index, "Record createdAt must be an ISO-8601 timestamp.")
            return

        self.processed += 1
        self.by_action[action] += 1
        status = record.get("status")
        if isinstance(status, str) and status.strip():
            self.by_status[status] += 1
        if action == "TASK_COMPLETED" or status == "DONE":
            self.completed += 1
        if self._latest_created_at is None or created_at > self._latest_created_at:
            self._latest_created_at = created_at
        due_date = _parse_datetime(record.get("dueDate") or record.get("due_date"))
        if due_date is not None and status != "DONE":
            self._open_by_due_date[due_date] += 1
        completed_at = _parse_datetime(record.get("completedAt") or record.get("completed_at"))
        if completed_at is not None:
            delta = (completed_at - created_at).total_seconds() / 86400
            if delta >= 0:
                self._cycle_total += delta
                self._cycle_count += 1

    def result(self) -> dict[str, Any]:
        overdue = 0
        if self._latest_created_at is not None:
            overdue = sum(
                count
                for due, count in self._open_by_due_date.items()
                if due < self._latest_created_at
            )
        return {
            "processed": self.processed,
            "skipped": self.skipped,
            "errors": self.errors,
            "byAction": dict(self.by_action),
            "byStatus": dict(self.by_status),
            "completedTasks": self.completed,
            "averageCycleDays": (
                round(self._cycle_total / self._cycle_count, 2)
                if self._cycle_count
                else None
            ),
            "overdueTasks": overdue,
        }


def process_activity_records(records: Iterable[Any]) -> dict[str, Any]:
    processor = _ActivityProcessor()
    for index, record in enumerate(records):
        processor.feed(record, index)
    return processor.result()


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


def _max_json_bytes() -> int:
    try:
        parsed = int(os.getenv("PROCESSOR_MAX_JSON_BYTES", "") or 0)
    except ValueError:
        return 10 * 1024 * 1024
    return parsed if parsed > 0 else 10 * 1024 * 1024


async def _iter_body_lines(request: Request) -> AsyncIterator[str]:
    """Yield body lines incrementally without buffering the whole request."""
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    buffer = ""
    async for chunk in request.stream():
        buffer += decoder.decode(chunk)
        while "\n" in buffer:
            line, buffer = buffer.split("\n", 1)
            yield line.rstrip("\r")
    buffer += decoder.decode(b"", final=True)
    if buffer.strip():
        yield buffer.rstrip("\r")


@app.post(
    "/process/task-activity",
    tags=["processing"],
    dependencies=[Depends(require_service_secret)],
)
async def process_task_activity(request: Request) -> dict[str, Any]:
    """Stream-process task activity records (NDJSON/CSV) or a bounded JSON body.

    NDJSON and CSV are processed line-by-line as they arrive: records are
    validated and counted incrementally and never stored. Whole-document
    JSON (`[...]`, `{...}`, `{"records": [...]}`) is accepted only up to
    PROCESSOR_MAX_JSON_BYTES (default 10 MiB); larger JSON payloads are
    rejected with 413 — send NDJSON or CSV for large files instead.
    CSV support is line-oriented: quoted fields containing embedded
    newlines are not supported in streaming mode.
    """
    started = time.perf_counter()
    processor = _ActivityProcessor()
    received = 0
    lines = _iter_body_lines(request)

    first_line: str | None = None
    async for line in lines:
        if line.strip():
            first_line = line
            break

    def finish(mode: str) -> dict[str, Any]:
        result = processor.result()
        result["received"] = received
        result["mode"] = mode
        result["processingTimeMs"] = round(
            (time.perf_counter() - started) * 1000, 2
        )
        return {"data": result}

    if first_line is None:
        return finish("empty")

    stripped = first_line.lstrip()

    if stripped.startswith(("[", "{")):
        # Whole-document JSON mode (bounded), with NDJSON fallback when the
        # document does not parse as a single JSON value.
        all_lines = [first_line]
        total_bytes = len(first_line.encode("utf-8")) + 1
        if total_bytes > _max_json_bytes():
            return JSONResponse(
                status_code=413,
                content={
                    "error": {
                        "code": "PROCESSING_PAYLOAD_TOO_LARGE",
                        "message": (
                            "JSON payload exceeds PROCESSOR_MAX_JSON_BYTES; "
                            "send NDJSON or CSV for large files."
                        ),
                    }
                },
            )
        async for line in lines:
            total_bytes += len(line.encode("utf-8")) + 1
            if total_bytes > _max_json_bytes():
                return JSONResponse(
                    status_code=413,
                    content={
                        "error": {
                            "code": "PROCESSING_PAYLOAD_TOO_LARGE",
                            "message": (
                                "JSON payload exceeds PROCESSOR_MAX_JSON_BYTES; "
                                "send NDJSON or CSV for large files."
                            ),
                        }
                    },
                )
            all_lines.append(line)
        try:
            parsed = json.loads("\n".join(all_lines))
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, dict) and isinstance(parsed.get("records"), list):
            records = parsed["records"]
        elif isinstance(parsed, list):
            records = parsed
        elif isinstance(parsed, dict):
            records = [parsed]
        else:
            records = None
        if records is not None:
            for index, record in enumerate(records):
                received += 1
                processor.feed(record, index)
            return finish("json")
        for index, line in enumerate(all_lines):
            if not line.strip():
                continue
            received += 1
            try:
                processor.feed(json.loads(line), received - 1)
            except json.JSONDecodeError:
                processor.record_error(received - 1, "Invalid JSON line.")
        return finish("ndjson")

    if "," in first_line:
        headers = next(csv.reader([first_line]), [])
        header_names = {name.strip() for name in headers if name.strip()}
        if not (
            "action" in header_names
            and bool(header_names & {"taskId", "task_id", "id"})
            and bool(header_names & {"createdAt", "created_at"})
        ):
            received += 1
            processor.record_error(
                0,
                "CSV header must include taskId, action, and createdAt columns.",
            )
            return finish("csv")
        async for line in lines:
            if not line.strip():
                continue
            row = next(csv.reader([line]), [])
            record = dict(zip(headers, row))
            received += 1
            processor.feed(record, received - 1)
        return finish("csv")

    # NDJSON: first line plus the rest of the stream.
    received += 1
    try:
        processor.feed(json.loads(first_line), 0)
    except json.JSONDecodeError:
        processor.record_error(0, "Invalid JSON line.")
    async for line in lines:
        if not line.strip():
            continue
        received += 1
        try:
            processor.feed(json.loads(line), received - 1)
        except json.JSONDecodeError:
            processor.record_error(received - 1, "Invalid JSON line.")
    return finish("ndjson")
