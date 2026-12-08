import "dotenv/config";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { prisma } from "../db/prisma.js";
import {
  enqueuePendingExportJobs,
  EXPORT_QUEUE_NAME,
} from "../exports/export-queue.js";
import { processExportJob } from "../exports/export-processor.js";

const connection = new Redis(
  process.env.REDIS_URL?.trim() || "redis://localhost:6380",
  { maxRetriesPerRequest: null, enableReadyCheck: false },
);

const worker = new Worker(
  EXPORT_QUEUE_NAME,
  async (job) => {
    const exportJobId = (job.data as { jobId?: unknown }).jobId;
    if (typeof exportJobId !== "string" || !exportJobId) {
      throw new Error("Export job is missing jobId.");
    }
    return processExportJob(exportJobId);
  },
  { connection, concurrency: 2 },
);

worker.on("completed", (job) => {
  console.log(
    JSON.stringify({
      level: "info",
      message: "export_completed",
      jobId: job.id,
      exportJobId: (job.data as { jobId?: string }).jobId,
    }),
  );
});
worker.on("failed", (job, error) => {
  console.error(
    JSON.stringify({
      level: "error",
      message: "export_failed",
      jobId: job?.id,
      exportJobId: (job?.data as { jobId?: string } | undefined)?.jobId,
      error: error.message,
    }),
  );
});

const enqueued = await enqueuePendingExportJobs();
console.log(
  JSON.stringify({
    level: "info",
    message: "export_worker_started",
    enqueuedPending: enqueued,
  }),
);

async function shutdown(signal: string) {
  console.log(
    JSON.stringify({
      level: "info",
      message: "export_worker_shutdown_started",
      signal,
    }),
  );
  await worker.close();
  await connection.quit();
  await prisma.$disconnect();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
