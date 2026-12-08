import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { prisma } from "../db/prisma.js";

export const EXPORT_QUEUE_NAME = "worksphere-exports";

let queueInstance: Queue | null | undefined;
let connectionInstance: Redis | undefined;

function getExportQueue(): Queue | null {
  if (queueInstance !== undefined) return queueInstance;
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    queueInstance = null;
    return queueInstance;
  }
  connectionInstance = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  connectionInstance.on("error", (error) => {
    console.error(
      JSON.stringify({
        level: "error",
        message: "export_redis_error",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
  });
  queueInstance = new Queue(EXPORT_QUEUE_NAME, {
    connection: connectionInstance,
  });
  return queueInstance;
}

export async function enqueueExportJob(jobId: string): Promise<boolean> {
  const queue = getExportQueue();
  if (!queue) return false;
  try {
    await queue.add(
      "generate-export",
      { jobId },
      {
        jobId: `export-${jobId}`,
        attempts: 3,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 86400, count: 1000 },
      },
    );
    return true;
  } catch (cause) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "export_enqueue_failed",
        jobId,
        error: cause instanceof Error ? cause.message : "unknown error",
      }),
    );
    return false;
  }
}

export async function enqueuePendingExportJobs(limit = 100): Promise<number> {
  if (!getExportQueue()) return 0;
  const jobs = await prisma.exportJob.findMany({
    where: { status: "PENDING" },
    orderBy: { createdAt: "asc" },
    take: Math.min(Math.max(limit, 1), 500),
    select: { id: true },
  });
  let enqueued = 0;
  for (const job of jobs) {
    if (await enqueueExportJob(job.id)) enqueued += 1;
  }
  return enqueued;
}
