import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { prisma } from "../db/prisma.js";

export const WEBHOOK_QUEUE_NAME = "worksphere-webhooks";

let queueInstance: Queue | null | undefined;
let connectionInstance: Redis | undefined;

function getWebhookQueue(): Queue | null {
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
        message: "webhook_redis_error",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
  });
  queueInstance = new Queue(WEBHOOK_QUEUE_NAME, {
    connection: connectionInstance,
  });
  return queueInstance;
}

export async function enqueueWebhookDelivery(
  deliveryId: string,
): Promise<boolean> {
  const queue = getWebhookQueue();
  if (!queue) return false;
  try {
    await queue.add(
      "deliver-webhook",
      { deliveryId },
      {
        jobId: `webhook-${deliveryId}`,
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
        message: "webhook_enqueue_failed",
        deliveryId,
        error: cause instanceof Error ? cause.message : "unknown error",
      }),
    );
    return false;
  }
}

export async function enqueuePendingWebhookDeliveries(
  limit = 100,
): Promise<number> {
  if (!getWebhookQueue()) return 0;
  const deliveries = await prisma.webhookDelivery.findMany({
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
    if (await enqueueWebhookDelivery(delivery.id)) enqueued += 1;
  }
  return enqueued;
}
