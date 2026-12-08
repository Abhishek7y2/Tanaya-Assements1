import pytest
from fastapi.testclient import TestClient

from worksphere_analytics.main import app

client = TestClient(app)
SECRET_HEADERS = {"x-analytics-service-secret": "test-secret"}


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setenv("ANALYTICS_SERVICE_SECRET", "test-secret")
    return SECRET_HEADERS


def tasks_payload():
    return {
        "now": "2026-12-07T00:00:00Z",
        "rangeDays": 7,
        "tasks": [
            {
                "id": "t1",
                "projectId": "p1",
                "projectName": "Apollo",
                "status": "DONE",
                "priority": "HIGH",
                "assigneeId": "u1",
                "assigneeName": "Ada",
                "createdAt": "2026-11-29T00:00:00Z",
                "dueDate": "2026-12-02T00:00:00Z",
                "completedAt": "2026-12-05T00:00:00Z",
            },
            {
                "id": "t2",
                "projectId": "p1",
                "projectName": "Apollo",
                "status": "IN_PROGRESS",
                "priority": "URGENT",
                "assigneeId": "u1",
                "assigneeName": "Ada",
                "createdAt": "2026-12-01T00:00:00Z",
                "dueDate": "2026-12-06T00:00:00Z",
            },
            {
                "id": "t3",
                "projectId": "p1",
                "projectName": "Apollo",
                "status": "TODO",
                "priority": "LOW",
                "assigneeId": None,
                "assigneeName": None,
                "createdAt": "2026-12-02T00:00:00Z",
                "dueDate": "2026-12-20T00:00:00Z",
            },
            {
                "id": "t4",
                "projectId": "p2",
                "projectName": "Borealis",
                "status": "DONE",
                "priority": "NORMAL",
                "assigneeId": "u2",
                "assigneeName": "Ben",
                "createdAt": "2026-11-30T00:00:00Z",
                "completedAt": "2026-12-06T00:00:00Z",
            },
        ],
    }


def test_compute_requires_secret(monkeypatch):
    monkeypatch.setenv("ANALYTICS_SERVICE_SECRET", "test-secret")
    response = client.post("/analytics/compute", json=tasks_payload())
    assert response.status_code == 401


def test_compute_overview(secret):
    response = client.post(
        "/analytics/compute", json=tasks_payload(), headers=secret
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["summary"] == {
        "totalTasks": 4,
        "openTasks": 2,
        "completedTasks": 2,
        "overdueTasks": 1,
        "overdueRate": 50.0,
        "completionRate": 50.0,
        "averageCycleDays": 6.0,
        "medianCycleDays": 6.0,
        "completedInRange": 2,
    }
    assert data["workload"][0] == {
        "assigneeId": "u1",
        "assigneeName": "Ada",
        "openTasks": 1,
        "weightedLoad": 4,
        "overdueTasks": 1,
    }
    assert data["projects"][0]["projectName"] == "Apollo"
    assert data["projects"][0]["progress"] == 33
    assert sum(day["completed"] for day in data["deliveryTrend"]) == 2


def test_process_json_records(secret):
    response = client.post(
        "/process/task-activity",
        json={
            "records": [
                {
                    "id": "evt-1",
                    "taskId": "t1",
                    "action": "TASK_CREATED",
                    "status": "TODO",
                    "createdAt": "2026-12-01T00:00:00Z",
                },
                {
                    "taskId": "t1",
                    "action": "TASK_COMPLETED",
                    "status": "DONE",
                    "createdAt": "2026-12-03T00:00:00Z",
                    "completedAt": "2026-12-03T00:00:00Z",
                },
                {"taskId": "t2", "createdAt": "2026-12-01T00:00:00Z"},
                {
                    "taskId": "t3",
                    "action": "TASK_CREATED",
                    "createdAt": "not-a-date",
                },
            ]
        },
        headers=secret,
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["processed"] == 2
    assert data["skipped"] == 2
    assert data["completedTasks"] == 1
    assert data["byAction"] == {"TASK_CREATED": 1, "TASK_COMPLETED": 1}
    assert data["averageCycleDays"] == 0.0


def test_process_ndjson_records(secret):
    body = (
        '{"taskId":"t1","action":"TASK_CREATED","createdAt":"2026-12-01T00:00:00Z"}\n'
        "not-json\n"
    )
    response = client.post(
        "/process/task-activity",
        content=body,
        headers={**secret, "content-type": "application/x-ndjson"},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["received"] == 2
    assert data["processed"] == 1
    assert data["skipped"] == 1


def test_process_csv_records(secret):
    body = (
        "taskId,action,status,createdAt,completedAt\n"
        "t1,TASK_CREATED,TODO,2026-12-01T00:00:00Z,\n"
        "t1,TASK_COMPLETED,DONE,2026-12-03T00:00:00Z,2026-12-03T00:00:00Z\n"
        "t2,,TODO,2026-12-01T00:00:00Z,\n"
    )
    response = client.post(
        "/process/task-activity",
        content=body,
        headers={**secret, "content-type": "text/csv"},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["received"] == 3
    assert data["processed"] == 2
    assert data["skipped"] == 1
    assert data["completedTasks"] == 1
    assert data["byStatus"] == {"TODO": 1, "DONE": 1}
    assert data["averageCycleDays"] == 0.0


def test_process_csv_requires_expected_columns(secret):
    response = client.post(
        "/process/task-activity",
        content="foo,bar\n1,2\n",
        headers={**secret, "content-type": "text/csv"},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["processed"] == 0
    assert data["skipped"] == 1
    assert "CSV header" in data["errors"][0]["message"]


def test_process_ndjson_chunked_across_boundaries(secret):
    chunks = [
        b'{"taskId":"t1","act',
        b'ion":"TASK_CREATED","status":"TODO","createdAt":"2026-12-01T00:00:00Z"}\n',
        (
            b'{"taskId":"t2","action":"TASK_CREATED","status":"TODO",'
            b'"createdAt":"2026-12-02T00:00:00Z"}\n'
        ),
    ]
    response = client.post(
        "/process/task-activity",
        content=iter(chunks),
        headers={**secret, "content-type": "application/x-ndjson"},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["mode"] == "ndjson"
    assert data["processed"] == 2
    assert data["received"] == 2
    assert data["processingTimeMs"] >= 0


def test_process_csv_chunked_across_boundaries(secret):
    chunks = [
        b"taskId,action,status,createdAt\nt1,TASK_CRE",
        b"ATED,TODO,2026-12-01T00:00:00Z\n",
    ]
    response = client.post(
        "/process/task-activity",
        content=iter(chunks),
        headers={**secret, "content-type": "text/csv"},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["mode"] == "csv"
    assert data["processed"] == 1


def test_process_json_size_policy_rejects_oversized(secret, monkeypatch):
    monkeypatch.setenv("PROCESSOR_MAX_JSON_BYTES", "64")
    response = client.post(
        "/process/task-activity",
        json={"records": [{"taskId": "t" * 100, "action": "TASK_CREATED"}]},
        headers=secret,
    )

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "PROCESSING_PAYLOAD_TOO_LARGE"


def test_process_overdue_uses_latest_record_time(secret):
    body = (
        '{"taskId":"t1","action":"TASK_CREATED","status":"TODO","createdAt":"2026-12-01T00:00:00Z","dueDate":"2026-12-03T00:00:00Z"}\n'
        '{"taskId":"t2","action":"TASK_CREATED","status":"TODO","createdAt":"2026-12-10T00:00:00Z","dueDate":"2026-12-20T00:00:00Z"}\n'
        '{"taskId":"t3","action":"TASK_COMPLETED","status":"DONE","createdAt":"2026-12-10T00:00:00Z","dueDate":"2026-12-01T00:00:00Z","completedAt":"2026-12-10T00:00:00Z"}\n'
    )
    response = client.post(
        "/process/task-activity",
        content=body,
        headers={**secret, "content-type": "application/x-ndjson"},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["overdueTasks"] == 1
    assert data["completedTasks"] == 1
