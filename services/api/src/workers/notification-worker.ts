import "dotenv/config";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { prisma } from "../db/prisma.js";
import {
  enqueuePendingNotificationDeliveries,
  NOTIFICATION_QUEUE_NAME,
} from "../notifications/notification-queue.js";
import { processNotificationDelivery } from "../notifications/notification-processor.js";

const connection = new Redis(
  process.env.REDIS_URL?.trim() || "redis://localhost:6380",
  { maxRetriesPerRequest: null, enableReadyCheck: false },
);

const worker = new Worker(
  NOTIFICATION_QUEUE_NAME,
  async (job) => {
    const deliveryId = (job.data as { deliveryId?: unknown }).deliveryId;
    if (typeof deliveryId !== "string" || !deliveryId) {
      throw new Error("Notification job is missing deliveryId.");
    }
    return processNotificationDelivery(
      deliveryId,
      typeof job.opts.attempts === "number" ? job.opts.attempts : 3,
    );
  },
  { connection, concurrency: 5 },
);

worker.on("completed", (job) => {
  console.log(
    JSON.stringify({
      level: "info",
      message: "notification_delivered",
      jobId: job.id,
      deliveryId: (job.data as { deliveryId?: string }).deliveryId,
    }),
  );
});
worker.on("failed", (job, error) => {
  console.error(
    JSON.stringify({
      level: "error",
      message: "notification_delivery_failed",
      jobId: job?.id,
      deliveryId: (job?.data as { deliveryId?: string } | undefined)
        ?.deliveryId,
      error: error.message,
    }),
  );
});

const enqueued = await enqueuePendingNotificationDeliveries();
console.log(
  JSON.stringify({
    level: "info",
    message: "notification_worker_started",
    enqueuedPending: enqueued,
  }),
);

async function shutdown(signal: string) {
  console.log(
    JSON.stringify({
      level: "info",
      message: "notification_worker_shutdown_started",
      signal,
    }),
  );
  await worker.close();
  await connection.quit();
  await prisma.$disconnect();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
