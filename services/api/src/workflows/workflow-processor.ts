import {
  ActivityAction,
  MembershipStatus,
  NotificationType,
  Prisma,
  TaskStatus,
  WorkflowExecutionStatus,
} from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { createNotification } from "../notifications/notification-service.js";
import {
  parseWorkflowAction,
  type WorkflowAction,
  type WorkflowSourcePayload,
} from "./workflow-service.js";

export type WorkflowProcessingResult =
  "succeeded" | "already-succeeded" | "skipped" | "dead" | "not-found";

type TransactionClient = Prisma.TransactionClient;

async function workflowTask(
  tx: TransactionClient,
  organizationId: string,
  taskId: string,
) {
  const task = await tx.task.findFirst({
    where: { id: taskId, organizationId },
    select: {
      id: true,
      title: true,
      projectId: true,
      assigneeId: true,
      priority: true,
      status: true,
      version: true,
    },
  });
  if (!task) throw new Error("Workflow source task was not found.");
  return task;
}

async function applyWorkflowAction(
  tx: TransactionClient,
  execution: {
    id: string;
    organizationId: string;
    rule: { name: string };
    payload: WorkflowSourcePayload;
  },
  action: WorkflowAction,
  index: number,
): Promise<Record<string, unknown>> {
  const payload = execution.payload;
  if (action.type === "NOTIFY_USER") {
    const created = await createNotification(tx, {
      organizationId: execution.organizationId,
      recipientUserId: action.userId,
      actorId: payload.actorId ?? null,
      projectId: payload.projectId ?? null,
      taskId: payload.taskId ?? null,
      type: NotificationType.WORKFLOW_NOTIFICATION,
      title: action.title ?? `Workflow: ${execution.rule.name}`,
      body: action.body ?? payload.taskTitle ?? "A workflow rule ran.",
      idempotencyKey: `workflow:${execution.id}:action:${index}:notify:${action.userId}`,
    });
    return created
      ? { index, type: action.type, status: "notified" }
      : { index, type: action.type, status: "skipped" };
  }

  if (!payload.taskId) {
    throw new Error(`${action.type} requires a task workflow event.`);
  }
  const task = await workflowTask(tx, execution.organizationId, payload.taskId);

  if (action.type === "ASSIGN_TASK") {
    if (task.assigneeId === action.userId)
      return { index, type: action.type, status: "skipped" };
    const membership = await tx.projectMembership.findFirst({
      where: {
        organizationId: execution.organizationId,
        projectId: task.projectId,
        userId: action.userId,
        member: { status: MembershipStatus.ACTIVE },
      },
      select: { id: true },
    });
    if (!membership)
      throw new Error("Workflow assignee is not an active project member.");
    const updated = await tx.task.updateMany({
      where: {
        id: task.id,
        organizationId: execution.organizationId,
        projectId: task.projectId,
        version: task.version,
      },
      data: { assigneeId: action.userId, version: { increment: 1 } },
    });
    if (updated.count !== 1)
      throw new Error("Workflow task assignment conflict.");
    await tx.activityEvent.create({
      data: {
        organizationId: execution.organizationId,
        actorId: payload.actorId ?? null,
        projectId: task.projectId,
        taskId: task.id,
        action: ActivityAction.TASK_ASSIGNED,
        details: {
          workflowExecutionId: execution.id,
          previousAssigneeId: task.assigneeId,
          assigneeId: action.userId,
        },
      },
    });
    return { index, type: action.type, status: "applied" };
  }

  if (action.type === "SET_TASK_PRIORITY") {
    if (task.priority === action.priority)
      return { index, type: action.type, status: "skipped" };
    const updated = await tx.task.updateMany({
      where: {
        id: task.id,
        organizationId: execution.organizationId,
        projectId: task.projectId,
        version: task.version,
      },
      data: { priority: action.priority, version: { increment: 1 } },
    });
    if (updated.count !== 1)
      throw new Error("Workflow priority update conflict.");
    await tx.activityEvent.create({
      data: {
        organizationId: execution.organizationId,
        actorId: payload.actorId ?? null,
        projectId: task.projectId,
        taskId: task.id,
        action: ActivityAction.TASK_UPDATED,
        details: {
          workflowExecutionId: execution.id,
          changes: {
            priority: { from: task.priority, to: action.priority },
          },
        },
      },
    });
    return { index, type: action.type, status: "applied" };
  }

  if (task.status === action.status)
    return { index, type: action.type, status: "skipped" };
  const updated = await tx.task.updateMany({
    where: {
      id: task.id,
      organizationId: execution.organizationId,
      projectId: task.projectId,
      version: task.version,
    },
    data: {
      status: action.status,
      completedAt: action.status === TaskStatus.DONE ? new Date() : null,
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) throw new Error("Workflow status update conflict.");
  await tx.activityEvent.create({
    data: {
      organizationId: execution.organizationId,
      actorId: payload.actorId ?? null,
      projectId: task.projectId,
      taskId: task.id,
      action:
        action.status === TaskStatus.DONE
          ? ActivityAction.TASK_COMPLETED
          : ActivityAction.TASK_UPDATED,
      details: {
        workflowExecutionId: execution.id,
        changes: { status: { from: task.status, to: action.status } },
      },
    },
  });
  return { index, type: action.type, status: "applied" };
}

export async function processWorkflowExecution(
  executionId: string,
  maxAttempts = 3,
): Promise<WorkflowProcessingResult> {
  const execution = await prisma.workflowExecution.findUnique({
    where: { id: executionId },
    include: {
      rule: {
        select: { id: true, name: true, enabled: true, actions: true },
      },
    },
  });
  if (!execution) return "not-found";
  if (execution.status === WorkflowExecutionStatus.SUCCEEDED)
    return "already-succeeded";
  if (execution.status === WorkflowExecutionStatus.SKIPPED) return "skipped";

  const attempts = execution.attempts + 1;
  if (!execution.rule.enabled) {
    await prisma.workflowExecution.update({
      where: { id: executionId },
      data: {
        status: WorkflowExecutionStatus.SKIPPED,
        attempts,
        result: { skipped: true, reason: "Rule is disabled." },
        finishedAt: new Date(),
      },
    });
    return "skipped";
  }

  const actions: WorkflowAction[] = [];
  if (Array.isArray(execution.rule.actions)) {
    for (const rawAction of execution.rule.actions) {
      const action = parseWorkflowAction(rawAction);
      if (!action) throw new Error("Stored workflow action is invalid.");
      actions.push(action);
    }
  }
  if (!actions.length) throw new Error("Workflow rule has no actions.");

  await prisma.workflowExecution.update({
    where: { id: executionId },
    data: {
      status: WorkflowExecutionStatus.RUNNING,
      attempts,
      startedAt: new Date(),
      finishedAt: null,
      lastError: null,
    },
  });

  try {
    const payload = execution.payload as WorkflowSourcePayload;
    const actionResults = await prisma.$transaction(async (tx) => {
      const results: Record<string, unknown>[] = [];
      for (const [index, action] of actions.entries()) {
        results.push(
          await applyWorkflowAction(
            tx,
            {
              id: execution.id,
              organizationId: execution.organizationId,
              rule: execution.rule,
              payload,
            },
            action,
            index,
          ),
        );
      }
      return results;
    });

    await prisma.workflowExecution.update({
      where: { id: executionId },
      data: {
        status: WorkflowExecutionStatus.SUCCEEDED,
        result: { actions: actionResults } as Prisma.InputJsonValue,
        finishedAt: new Date(),
        lastError: null,
      },
    });
    return "succeeded";
  } catch (cause) {
    const message =
      cause instanceof Error ? cause.message : "Workflow execution failed.";
    const dead = attempts >= maxAttempts;
    await prisma.workflowExecution.update({
      where: { id: executionId },
      data: {
        status: dead
          ? WorkflowExecutionStatus.DEAD
          : WorkflowExecutionStatus.FAILED,
        lastError: message.slice(0, 1000),
        nextAttemptAt: new Date(Date.now() + attempts * 1000),
        finishedAt: dead ? new Date() : null,
      },
    });
    throw cause;
  }
}
