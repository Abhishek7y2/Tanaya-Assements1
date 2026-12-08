"""Streaming processor benchmark.

Generates NDJSON datasets of increasing size on disk, then processes each
one line-by-line through the same incremental processor used by
POST /process/task-activity, measuring wall time and peak traced Python
memory. Run: python scripts/benchmark_processor.py
"""

import json
import tempfile
import time
import tracemalloc
from pathlib import Path

from worksphere_analytics.main import _ActivityProcessor

SIZES = [1_000, 10_000, 100_000, 1_000_000]
BASE_DATE = "2026-12-01T00:00:00Z"


def write_dataset(path: Path, count: int) -> None:
    with path.open("w", encoding="utf-8") as handle:
        for index in range(count):
            record = {
                "taskId": f"t-{index % 10_000}",
                "action": "TASK_CREATED" if index % 3 else "TASK_COMPLETED",
                "status": "DONE" if index % 3 == 0 else "TODO",
                "createdAt": BASE_DATE,
                "dueDate": "2026-12-20T00:00:00Z",
                "completedAt": BASE_DATE if index % 3 == 0 else None,
            }
            handle.write(json.dumps(record, separators=(",", ":")))
            handle.write("\n")


def main() -> None:
    print("| Records | Seconds | Records/sec | Peak traced memory (MiB) |")
    print("| --- | --- | --- | --- |")
    with tempfile.TemporaryDirectory() as tmp:
        for size in SIZES:
            path = Path(tmp) / f"tasks-{size}.ndjson"
            write_dataset(path, size)
            tracemalloc.start()
            tracemalloc.clear_traces()
            processor = _ActivityProcessor()
            started = time.perf_counter()
            with path.open("rt", encoding="utf-8") as handle:
                for index, line in enumerate(handle):
                    if line.strip():
                        processor.feed(json.loads(line), index)
            elapsed = time.perf_counter() - started
            _current, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            result = processor.result()
            assert result["processed"] == size
            print(
                f"| {size} | {elapsed:.3f} | {size / elapsed:,.0f} | "
                f"{peak / (1024 * 1024):.2f} |"
            )


if __name__ == "__main__":
    main()
