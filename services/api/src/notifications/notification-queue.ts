import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { prisma } from "../db/prisma.js";

export const NOTIFICATION_QUEUE_NAME = "worksphere-notifications";

let queueInstance: Queue | null | undefined;
let connectionInstance: Redis | undefined;

function getNotificationsQueue(): Queue | null {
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
        message: "notification_redis_error",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
  });
  queueInstance = new Queue(NOTIFICATION_QUEUE_NAME, {
    connection: connectionInstance,
  });
  return queueInstance;
}

export async function enqueueNotificationDelivery(
  deliveryId: string,
): Promise<boolean> {
  const queue = getNotificationsQueue();
  if (!queue) return false;
  try {
    await queue.add(
      "deliver-notification",
      { deliveryId },
      {
        jobId: deliveryId,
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
        message: "notification_enqueue_failed",
        deliveryId,
        error: cause instanceof Error ? cause.message : "unknown error",
      }),
    );
    return false;
  }
}

export async function enqueuePendingNotificationDeliveries(
  limit = 100,
): Promise<number> {
  if (!getNotificationsQueue()) return 0;
  const deliveries = await prisma.notificationDelivery.findMany({
    where: {
      status: { in: ["PENDING", "FAILED"] },
      nextAttemptAt: { lte: new Date() },
    },
    orderBy: { nextAttemptAt: "asc" },
    take: Math.min(Math.max(limit, 1), 500),
    select: { id: true },
  });
  let enqueued = 0;
  for (const delivery of deliveries) {
    if (await enqueueNotificationDelivery(delivery.id)) enqueued += 1;
  }
  return enqueued;
}
