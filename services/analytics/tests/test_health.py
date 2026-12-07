from fastapi.testclient import TestClient

from worksphere_analytics.main import app

client = TestClient(app)


def test_liveness() -> None:
    response = client.get("/health/live")

    assert response.status_code == 200
    assert response.json() == {"data": {"status": "ok"}}


def test_readiness(monkeypatch) -> None:
    monkeypatch.setenv("ANALYTICS_SERVICE_SECRET", "test-secret")
    response = client.get("/health/ready")

    assert response.status_code == 200
    assert response.json() == {"data": {"status": "ready"}}


def test_readiness_requires_service_secret(monkeypatch) -> None:
    monkeypatch.delenv("ANALYTICS_SERVICE_SECRET", raising=False)
    monkeypatch.delenv("ANALYTICS_ALLOW_UNAUTHENTICATED", raising=False)
    response = client.get("/health/ready")

    assert response.status_code == 503
    assert response.json()["data"]["status"] == "not_ready"
