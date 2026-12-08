import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { prisma } from "../db/prisma.js";

export const WORKFLOW_QUEUE_NAME = "worksphere-workflow-executions";

let queueInstance: Queue | null | undefined;
let connectionInstance: Redis | undefined;

function getWorkflowQueue(): Queue | null {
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
        message: "workflow_redis_error",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
  });
  queueInstance = new Queue(WORKFLOW_QUEUE_NAME, {
    connection: connectionInstance,
  });
  return queueInstance;
}

export async function enqueueWorkflowExecution(
  executionId: string,
): Promise<boolean> {
  const queue = getWorkflowQueue();
  if (!queue) return false;
  try {
    await queue.add(
      "execute-workflow",
      { executionId },
      {
        jobId: `workflow-${executionId}`,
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
        message: "workflow_enqueue_failed",
        executionId,
        error: cause instanceof Error ? cause.message : "unknown error",
      }),
    );
    return false;
  }
}

export async function enqueuePendingWorkflowExecutions(
  limit = 100,
): Promise<number> {
  if (!getWorkflowQueue()) return 0;
  const executions = await prisma.workflowExecution.findMany({
    where: {
      status: { in: ["PENDING", "FAILED"] },
      nextAttemptAt: { lte: new Date() },
    },
    orderBy: { nextAttemptAt: "asc" },
    take: Math.min(Math.max(limit, 1), 500),
    select: { id: true },
  });
  let enqueued = 0;
  for (const execution of executions) {
    if (await enqueueWorkflowExecution(execution.id)) enqueued += 1;
  }
  return enqueued;
}
