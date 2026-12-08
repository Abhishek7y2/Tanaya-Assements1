FROM python:3.12-slim
WORKDIR /app
COPY services/analytics/pyproject.toml ./pyproject.toml
COPY services/analytics/README.md ./README.md
COPY services/analytics/src ./src
RUN pip install --no-cache-dir .
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health/live')"
CMD ["uvicorn", "worksphere_analytics.main:app", "--host", "0.0.0.0", "--port", "8000"]
