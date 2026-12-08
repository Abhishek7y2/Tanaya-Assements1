# Processing benchmark — streaming task-activity processor

Measured 2026-12-08 with `scripts/benchmark_processor.py` on the development
machine (Windows, Python 3.11, `tracemalloc` peak of traced allocations).
The benchmark processes NDJSON files line-by-line through the same
incremental `_ActivityProcessor` used by `POST /process/task-activity`.
Throughput is machine-dependent; the important result is that **peak memory
stays flat as the dataset grows** (bounded counters only, no record storage).

| Records   | Seconds | Records/sec | Peak traced memory (MiB) |
| --------- | ------- | ----------- | ------------------------ |
| 1,000     | 0.102   | 9,828       | 0.04                     |
| 10,000    | 0.820   | 12,192      | 0.04                     |
| 100,000   | 9.020   | 11,086      | 0.03                     |
| 1,000,000 | 92.054  | 10,863      | 0.03                     |

## Request-path behaviour

- **NDJSON / CSV**: streamed end-to-end — the endpoint iterates
  `request.stream()` with an incremental UTF-8 decoder, splits lines as
  chunks arrive, and feeds one parsed record at a time into the processor.
  Records are validated and counted incrementally; malformed records are
  reported (first 20) without aborting the batch. CSV fields containing
  embedded newlines are not supported in streaming mode (documented
  limitation; use NDJSON for such payloads).
- **JSON** (`[...]`, `{...}`, `{"records": [...]}`): whole-document mode
  with a hard size policy — `PROCESSOR_MAX_JSON_BYTES` (default 10 MiB).
  Larger JSON bodies are rejected with **413** `PROCESSING_PAYLOAD_TOO_LARGE`
  instead of being buffered unboundedly; send NDJSON/CSV for big inputs.
- **Metrics**: processed/skipped/received, by-action and by-status counters,
  completed count, average cycle days (incremental mean), `overdueTasks`
  (open records whose `dueDate` is earlier than the latest `createdAt` in the
  batch, computed from a per-due-date counter), `mode`
  (`json|ndjson|csv|empty`), and `processingTimeMs`.

Regression coverage: chunk-boundary splits (NDJSON + CSV), oversized JSON
rejection, and overdue semantics are tested in
`services/analytics/tests/test_analytics.py` (13 tests green).
