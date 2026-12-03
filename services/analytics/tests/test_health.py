from fastapi.testclient import TestClient

from worksphere_analytics.main import app

client = TestClient(app)


def test_liveness() -> None:
    response = client.get("/health/live")

    assert response.status_code == 200
    assert response.json() == {"data": {"status": "ok"}}


def test_readiness() -> None:
    response = client.get("/health/ready")

    assert response.status_code == 200
    assert response.json() == {"data": {"status": "ready"}}
