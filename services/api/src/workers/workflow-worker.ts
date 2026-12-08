import "dotenv/config";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { prisma } from "../db/prisma.js";
import {
  enqueuePendingWorkflowExecutions,
  WORKFLOW_QUEUE_NAME,
} from "../workflows/workflow-queue.js";
import { processWorkflowExecution } from "../workflows/workflow-processor.js";

const connection = new Redis(
  process.env.REDIS_URL?.trim() || "redis://localhost:6380",
  { maxRetriesPerRequest: null, enableReadyCheck: false },
);

const worker = new Worker(
  WORKFLOW_QUEUE_NAME,
  async (job) => {
    const executionId = (job.data as { executionId?: unknown }).executionId;
    if (typeof executionId !== "string" || !executionId) {
      throw new Error("Workflow job is missing executionId.");
    }
    return processWorkflowExecution(
      executionId,
      typeof job.opts.attempts === "number" ? job.opts.attempts : 3,
    );
  },
  { connection, concurrency: 5 },
);

worker.on("completed", (job) => {
  console.log(
    JSON.stringify({
      level: "info",
      message: "workflow_execution_completed",
      jobId: job.id,
      executionId: (job.data as { executionId?: string }).executionId,
    }),
  );
});
worker.on("failed", (job, error) => {
  console.error(
    JSON.stringify({
      level: "error",
      message: "workflow_execution_failed",
      jobId: job?.id,
      executionId: (job?.data as { executionId?: string } | undefined)
        ?.executionId,
      error: error.message,
    }),
  );
});

const enqueued = await enqueuePendingWorkflowExecutions();
console.log(
  JSON.stringify({
    level: "info",
    message: "workflow_worker_started",
    enqueuedPending: enqueued,
  }),
);

async function shutdown(signal: string) {
  console.log(
    JSON.stringify({
      level: "info",
      message: "workflow_worker_shutdown_started",
      signal,
    }),
  );
  await worker.close();
  await connection.quit();
  await prisma.$disconnect();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
