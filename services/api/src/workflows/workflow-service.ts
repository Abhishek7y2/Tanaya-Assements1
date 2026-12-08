import {
  Prisma,
  TaskPriority,
  TaskStatus,
  WorkflowEvent,
} from "@prisma/client";

export type WorkflowAction =
  | { type: "NOTIFY_USER"; userId: string; title?: string; body?: string }
  | { type: "ASSIGN_TASK"; userId: string }
  | { type: "SET_TASK_PRIORITY"; priority: TaskPriority }
  | { type: "SET_TASK_STATUS"; status: TaskStatus };

export interface WorkflowConditions {
  projectId?: string | null;
  priority?: TaskPriority;
  assigneeId?: string | null;
  fromStatus?: TaskStatus;
  toStatus?: TaskStatus;
}

export interface WorkflowRulePayload {
  name?: string;
  event?: WorkflowEvent;
  enabled?: boolean;
  conditions?: WorkflowConditions;
  actions?: WorkflowAction[];
  expectedVersion?: number;
}

export interface WorkflowSourcePayload {
  projectId?: string | null;
  taskId?: string | null;
  taskTitle?: string | null;
  milestoneId?: string | null;
  assigneeId?: string | null;
  priority?: string | null;
  status?: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  actorId?: string | null;
}

export const supportedWorkflowEvents = new Set<WorkflowEvent>([
  WorkflowEvent.TASK_CREATED,
  WorkflowEvent.TASK_STATUS_CHANGED,
  WorkflowEvent.MILESTONE_COMPLETED,
  WorkflowEvent.PROJECT_STATUS_CHANGED,
]);

function parseOptionalString(
  value: unknown,
): { valid: true; value: string | null } | { valid: false } {
  if (value === null || value === "") return { valid: true, value: null };
  if (typeof value === "string" && value.trim())
    return { valid: true, value: value.trim() };
  return { valid: false };
}

export function parseWorkflowConditions(
  value: unknown,
): WorkflowConditions | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const conditions = value as Record<string, unknown>;
  if (
    Object.keys(conditions).some(
      (field) =>
        ![
          "projectId",
          "priority",
          "assigneeId",
          "fromStatus",
          "toStatus",
        ].includes(field),
    )
  )
    return null;

  const parsed: WorkflowConditions = {};
  if ("projectId" in conditions) {
    const projectId = parseOptionalString(conditions.projectId);
    if (!projectId.valid) return null;
    parsed.projectId = projectId.value;
  }
  if ("assigneeId" in conditions) {
    const assigneeId = parseOptionalString(conditions.assigneeId);
    if (!assigneeId.valid) return null;
    parsed.assigneeId = assigneeId.value;
  }
  if ("priority" in conditions) {
    const priority = Object.values(TaskPriority).find(
      (candidate) => candidate === conditions.priority,
    );
    if (!priority) return null;
    parsed.priority = priority;
  }
  for (const field of ["fromStatus", "toStatus"] as const) {
    if (field in conditions) {
      const status = Object.values(TaskStatus).find(
        (candidate) => candidate === conditions[field],
      );
      if (!status) return null;
      parsed[field] = status;
    }
  }
  return parsed;
}

export function parseWorkflowAction(value: unknown): WorkflowAction | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const action = value as Record<string, unknown>;
  const type = action.type;
  if (type === "NOTIFY_USER") {
    if (
      Object.keys(action).some(
        (field) => !["type", "userId", "title", "body"].includes(field),
      ) ||
      typeof action.userId !== "string" ||
      !action.userId.trim()
    )
      return null;
    const title =
      action.title === undefined
        ? undefined
        : typeof action.title === "string"
          ? action.title.trim().slice(0, 200) || undefined
          : null;
    const body =
      action.body === undefined
        ? undefined
        : typeof action.body === "string"
          ? action.body.trim().slice(0, 2000) || undefined
          : null;
    if (title === null || body === null) return null;
    return {
      type,
      userId: action.userId.trim(),
      ...(title ? { title } : {}),
      ...(body ? { body } : {}),
    };
  }
  if (type === "ASSIGN_TASK") {
    if (
      Object.keys(action).some(
        (field) => !["type", "userId"].includes(field),
      ) ||
      typeof action.userId !== "string" ||
      !action.userId.trim()
    )
      return null;
    return { type, userId: action.userId.trim() };
  }
  if (type === "SET_TASK_PRIORITY") {
    if (
      Object.keys(action).some((field) => !["type", "priority"].includes(field))
    )
      return null;
    const priority = Object.values(TaskPriority).find(
      (candidate) => candidate === action.priority,
    );
    return priority ? { type, priority } : null;
  }
  if (type === "SET_TASK_STATUS") {
    if (
      Object.keys(action).some((field) => !["type", "status"].includes(field))
    )
      return null;
    const status = Object.values(TaskStatus).find(
      (candidate) => candidate === action.status,
    );
    return status ? { type, status } : null;
  }
  return null;
}

export function parseWorkflowRulePayload(
  value: unknown,
  isCreate: boolean,
): WorkflowRulePayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const payload = value as Record<string, unknown>;
  const allowedFields = isCreate
    ? ["name", "event", "enabled", "conditions", "actions"]
    : ["name", "event", "enabled", "conditions", "actions", "expectedVersion"];
  if (Object.keys(payload).some((field) => !allowedFields.includes(field)))
    return null;

  const parsed: WorkflowRulePayload = {};
  if ("name" in payload) {
    if (typeof payload.name !== "string") return null;
    const name = payload.name.trim();
    if (!name || name.length > 160) return null;
    parsed.name = name;
  } else if (isCreate) {
    return null;
  }
  if ("event" in payload) {
    const event = Object.values(WorkflowEvent).find(
      (candidate) => candidate === payload.event,
    );
    if (!event || !supportedWorkflowEvents.has(event)) return null;
    parsed.event = event;
  } else if (isCreate) {
    return null;
  }
  if ("enabled" in payload) {
    if (typeof payload.enabled !== "boolean") return null;
    parsed.enabled = payload.enabled;
  }
  if ("conditions" in payload) {
    const conditions = parseWorkflowConditions(payload.conditions);
    if (!conditions) return null;
    parsed.conditions = conditions;
  } else if (isCreate) {
    parsed.conditions = {};
  }
  if ("actions" in payload) {
    if (
      !Array.isArray(payload.actions) ||
      payload.actions.length < 1 ||
      payload.actions.length > 10
    )
      return null;
    const actions: WorkflowAction[] = [];
    for (const rawAction of payload.actions) {
      const action = parseWorkflowAction(rawAction);
      if (!action) return null;
      actions.push(action);
    }
    parsed.actions = actions;
  } else if (isCreate) {
    return null;
  }
  if (!isCreate) {
    const expectedVersion = payload.expectedVersion;
    if (
      typeof expectedVersion !== "number" ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1
    )
      return null;
    parsed.expectedVersion = expectedVersion;
    if (
      !("name" in payload) &&
      !("event" in payload) &&
      !("enabled" in payload) &&
      !("conditions" in payload) &&
      !("actions" in payload)
    )
      return null;
  }
  return parsed;
}

export function matchesWorkflowConditions(
  conditions: WorkflowConditions,
  payload: WorkflowSourcePayload,
): boolean {
  if (conditions.projectId && conditions.projectId !== payload.projectId)
    return false;
  if (conditions.assigneeId && conditions.assigneeId !== payload.assigneeId)
    return false;
  if (conditions.priority && conditions.priority !== payload.priority)
    return false;
  if (conditions.fromStatus && conditions.fromStatus !== payload.fromStatus)
    return false;
  if (conditions.toStatus && conditions.toStatus !== payload.toStatus)
    return false;
  return true;
}

export async function recordWorkflowExecutions(
  tx: Prisma.TransactionClient,
  organizationId: string,
  event: WorkflowEvent,
  sourceType: string,
  sourceId: string,
  payload: WorkflowSourcePayload,
): Promise<string[]> {
  const rules = await tx.workflowRule.findMany({
    where: { organizationId, event, enabled: true },
    orderBy: { createdAt: "asc" },
    select: { id: true, conditions: true },
  });
  const executionIds: string[] = [];
  for (const rule of rules) {
    const conditions = parseWorkflowConditions(rule.conditions);
    if (!conditions || !matchesWorkflowConditions(conditions, payload))
      continue;
    const execution = await tx.workflowExecution.upsert({
      where: {
        organizationId_idempotencyKey: {
          organizationId,
          idempotencyKey: `${rule.id}:${event}:${sourceType}:${sourceId}`,
        },
      },
      update: {},
      create: {
        organizationId,
        ruleId: rule.id,
        event,
        idempotencyKey: `${rule.id}:${event}:${sourceType}:${sourceId}`,
        sourceType,
        sourceId,
        payload: payload as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    executionIds.push(execution.id);
  }
  return executionIds;
}
