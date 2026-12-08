import {
  MembershipStatus,
  OrganizationRole,
  Prisma,
  WorkflowExecutionStatus,
} from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  requireOrganizationRole,
  type AuthContext,
} from "../auth/auth-middleware.js";
import {
  parseWorkflowRulePayload,
  type WorkflowAction,
} from "../workflows/workflow-service.js";
import { enqueueWorkflowExecution } from "../workflows/workflow-queue.js";

export const workflowsRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function sendRuleNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "WORKFLOW_RULE_NOT_FOUND",
      message: "The requested workflow rule was not found.",
      requestId: res.locals.requestId,
    },
  });
}

function sendExecutionNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "WORKFLOW_EXECUTION_NOT_FOUND",
      message: "The requested workflow execution was not found.",
      requestId: res.locals.requestId,
    },
  });
}

const ruleSelect = {
  id: true,
  name: true,
  event: true,
  conditions: true,
  actions: true,
  enabled: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, name: true, email: true } },
  _count: { select: { executions: true } },
} as const;

function shapeRule(rule: {
  id: string;
  name: string;
  event: string;
  conditions: unknown;
  actions: unknown;
  enabled: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  createdBy: { id: string; name: string; email: string };
  _count: { executions: number };
}) {
  return {
    id: rule.id,
    name: rule.name,
    event: rule.event,
    conditions: rule.conditions,
    actions: rule.actions,
    enabled: rule.enabled,
    version: rule.version,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
    createdBy: rule.createdBy,
    counts: { executions: rule._count.executions },
  };
}

const executionSelect = {
  id: true,
  event: true,
  status: true,
  attempts: true,
  sourceType: true,
  sourceId: true,
  payload: true,
  result: true,
  lastError: true,
  nextAttemptAt: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
  updatedAt: true,
  rule: {
    select: {
      id: true,
      name: true,
      event: true,
      enabled: true,
    },
  },
} as const;

function shapeExecution(execution: {
  id: string;
  event: string;
  status: string;
  attempts: number;
  sourceType: string;
  sourceId: string;
  payload: unknown;
  result: unknown;
  lastError: string | null;
  nextAttemptAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  rule: { id: string; name: string; event: string; enabled: boolean };
}) {
  return {
    id: execution.id,
    event: execution.event,
    status: execution.status,
    attempts: execution.attempts,
    sourceType: execution.sourceType,
    sourceId: execution.sourceId,
    payload: execution.payload,
    result: execution.result,
    lastError: execution.lastError,
    nextAttemptAt: execution.nextAttemptAt,
    startedAt: execution.startedAt,
    finishedAt: execution.finishedAt,
    createdAt: execution.createdAt,
    updatedAt: execution.updatedAt,
    rule: execution.rule,
  };
}

function workflowUserIds(actions: WorkflowAction[]) {
  const notifyIds = actions
    .filter((action) => action.type === "NOTIFY_USER")
    .map((action) => action.userId);
  const assignIds = actions
    .filter((action) => action.type === "ASSIGN_TASK")
    .map((action) => action.userId);
  return {
    all: [...new Set([...notifyIds, ...assignIds])],
    assign: [...new Set(assignIds)],
  };
}

workflowsRouter.get(
  "/:organizationId/workflows",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
    OrganizationRole.AUDITOR,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const rules = await prisma.workflowRule.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      select: ruleSelect,
    });
    res.status(200).json({
      data: { workflows: rules.map(shapeRule) },
    });
  },
);

workflowsRouter.post(
  "/:organizationId/workflows",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const payload = parseWorkflowRulePayload(req.body, true);
    if (!payload || !payload.name || !payload.event || !payload.actions) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a rule name, supported event, conditions, and 1–10 valid actions.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const userIds = workflowUserIds(payload.actions);
    const result = await prisma.$transaction(async (tx) => {
      if (userIds.all.length) {
        const memberships = await tx.membership.findMany({
          where: {
            organizationId,
            userId: { in: userIds.all },
            status: MembershipStatus.ACTIVE,
          },
          select: { userId: true },
        });
        const activeIds = new Set(memberships.map(({ userId }) => userId));
        if (userIds.all.some((userId) => !activeIds.has(userId)))
          return { kind: "invalid-user" as const };
      }
      if (userIds.assign.length && payload.conditions?.projectId) {
        const projectMemberships = await tx.projectMembership.findMany({
          where: {
            organizationId,
            projectId: payload.conditions.projectId,
            userId: { in: userIds.assign },
            member: { status: MembershipStatus.ACTIVE },
          },
          select: { userId: true },
        });
        const activeIds = new Set(
          projectMemberships.map(({ userId }) => userId),
        );
        if (userIds.assign.some((userId) => !activeIds.has(userId)))
          return { kind: "invalid-user" as const };
      }

      const rule = await tx.workflowRule.create({
        data: {
          organizationId,
          createdById: auth.userId,
          name: payload.name!,
          event: payload.event!,
          enabled: payload.enabled ?? true,
          conditions: (payload.conditions ?? {}) as Prisma.InputJsonValue,
          actions: payload.actions as unknown as Prisma.InputJsonValue,
        },
        select: ruleSelect,
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_WORKFLOW_CREATED",
          targetType: "WorkflowRule",
          targetId: rule.id,
          requestId: res.locals.requestId,
          details: { name: rule.name, event: rule.event },
        },
      });
      return { kind: "created" as const, rule };
    });

    if (result.kind === "invalid-user") {
      res.status(400).json({
        error: {
          code: "INVALID_WORKFLOW_USER",
          message:
            "Workflow action users must be active organization members (and active project members for assignments in the conditioned project).",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(201).json({ data: { workflow: shapeRule(result.rule) } });
  },
);

workflowsRouter.patch(
  "/:organizationId/workflows/:workflowId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const workflowId = param(req, "workflowId");
    const payload = parseWorkflowRulePayload(req.body, false);
    if (!payload || payload.expectedVersion === undefined) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide editable workflow fields and a positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const expectedVersion = payload.expectedVersion;

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.workflowRule.findFirst({
        where: { id: workflowId, organizationId },
        select: {
          id: true,
          name: true,
          event: true,
          enabled: true,
          conditions: true,
          actions: true,
          version: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion)
        return {
          kind: "conflict" as const,
          currentVersion: current.version,
        };

      if (payload.actions) {
        const userIds = workflowUserIds(payload.actions);
        const projectId = payload.conditions?.projectId ?? undefined;
        if (userIds.all.length) {
          const memberships = await tx.membership.findMany({
            where: {
              organizationId,
              userId: { in: userIds.all },
              status: MembershipStatus.ACTIVE,
            },
            select: { userId: true },
          });
          const activeIds = new Set(memberships.map(({ userId }) => userId));
          if (userIds.all.some((userId) => !activeIds.has(userId)))
            return { kind: "invalid-user" as const };
        }
        if (userIds.assign.length && projectId) {
          const projectMemberships = await tx.projectMembership.findMany({
            where: {
              organizationId,
              projectId,
              userId: { in: userIds.assign },
              member: { status: MembershipStatus.ACTIVE },
            },
            select: { userId: true },
          });
          const activeIds = new Set(
            projectMemberships.map(({ userId }) => userId),
          );
          if (userIds.assign.some((userId) => !activeIds.has(userId)))
            return { kind: "invalid-user" as const };
        }
      }

      const updateData: {
        name?: string;
        event?: typeof payload.event;
        enabled?: boolean;
        conditions?: Prisma.InputJsonValue;
        actions?: Prisma.InputJsonValue;
        version: { increment: number };
      } = { version: { increment: 1 } };
      const changes: Record<string, unknown> = {};
      if (payload.name !== undefined && payload.name !== current.name) {
        updateData.name = payload.name;
        changes.name = { from: current.name, to: payload.name };
      }
      if (payload.event !== undefined && payload.event !== current.event) {
        updateData.event = payload.event;
        changes.event = { from: current.event, to: payload.event };
      }
      if (
        payload.enabled !== undefined &&
        payload.enabled !== current.enabled
      ) {
        updateData.enabled = payload.enabled;
        changes.enabled = { from: current.enabled, to: payload.enabled };
      }
      if (
        payload.conditions !== undefined &&
        JSON.stringify(payload.conditions) !==
          JSON.stringify(current.conditions)
      ) {
        updateData.conditions =
          payload.conditions as unknown as Prisma.InputJsonValue;
        changes.conditions = {
          from: current.conditions,
          to: payload.conditions,
        };
      }
      if (
        payload.actions !== undefined &&
        JSON.stringify(payload.actions) !== JSON.stringify(current.actions)
      ) {
        updateData.actions =
          payload.actions as unknown as Prisma.InputJsonValue;
        changes.actions = { from: current.actions, to: payload.actions };
      }
      if (!Object.keys(changes).length)
        return { kind: "unchanged" as const, version: current.version };

      const updated = await tx.workflowRule.updateMany({
        where: { id: workflowId, organizationId, version: expectedVersion },
        data: updateData,
      });
      if (updated.count !== 1) {
        const latest = await tx.workflowRule.findFirst({
          where: { id: workflowId, organizationId },
          select: { version: true },
        });
        return {
          kind: "conflict" as const,
          currentVersion: latest?.version,
        };
      }
      const rule = await tx.workflowRule.findFirstOrThrow({
        where: { id: workflowId, organizationId },
        select: ruleSelect,
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_WORKFLOW_UPDATED",
          targetType: "WorkflowRule",
          targetId: workflowId,
          requestId: res.locals.requestId,
          details: {
            changes,
            version: rule.version,
          } as Prisma.InputJsonValue,
        },
      });
      return { kind: "updated" as const, rule };
    });

    if (result.kind === "not-found") return sendRuleNotFound(res);
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The workflow rule changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-user") {
      res.status(400).json({
        error: {
          code: "INVALID_WORKFLOW_USER",
          message:
            "Workflow action users must be active organization members (and active project members for assignments in the conditioned project).",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "unchanged") {
      res.status(200).json({
        data: { workflow: { id: workflowId, version: result.version } },
      });
      return;
    }
    res.status(200).json({ data: { workflow: shapeRule(result.rule) } });
  },
);

workflowsRouter.delete(
  "/:organizationId/workflows/:workflowId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const workflowId = param(req, "workflowId");
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.workflowRule.findFirst({
        where: { id: workflowId, organizationId },
        select: { id: true, name: true },
      });
      if (!current) return { kind: "not-found" as const };
      await tx.workflowRule.delete({
        where: { id: workflowId, organizationId },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_WORKFLOW_DELETED",
          targetType: "WorkflowRule",
          targetId: workflowId,
          requestId: res.locals.requestId,
          details: { name: current.name },
        },
      });
      return { kind: "deleted" as const };
    });
    if (result.kind === "not-found") return sendRuleNotFound(res);
    res.status(200).json({ data: { deleted: true, id: workflowId } });
  },
);

workflowsRouter.get(
  "/:organizationId/workflow-executions",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
    OrganizationRole.AUDITOR,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const executions = await prisma.workflowExecution.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: executionSelect,
    });
    res.status(200).json({
      data: { executions: executions.map(shapeExecution) },
    });
  },
);

workflowsRouter.get(
  "/:organizationId/workflow-executions/:executionId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
    OrganizationRole.AUDITOR,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const executionId = param(req, "executionId");
    const execution = await prisma.workflowExecution.findFirst({
      where: { id: executionId, organizationId },
      select: executionSelect,
    });
    if (!execution) return sendExecutionNotFound(res);
    res.status(200).json({ data: { execution: shapeExecution(execution) } });
  },
);

workflowsRouter.post(
  "/:organizationId/workflow-executions/:executionId/retry",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const executionId = param(req, "executionId");
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.workflowExecution.findFirst({
        where: { id: executionId, organizationId },
        select: { id: true, status: true },
      });
      if (!current) return { kind: "not-found" as const };
      if (
        current.status === WorkflowExecutionStatus.SUCCEEDED ||
        current.status === WorkflowExecutionStatus.SKIPPED
      )
        return { kind: "not-retryable" as const };
      if (
        current.status === WorkflowExecutionStatus.FAILED ||
        current.status === WorkflowExecutionStatus.DEAD
      ) {
        await tx.workflowExecution.update({
          where: { id: executionId, organizationId },
          data: {
            status: WorkflowExecutionStatus.PENDING,
            attempts: 0,
            lastError: null,
            nextAttemptAt: new Date(),
            startedAt: null,
            finishedAt: null,
            result: undefined,
          },
        });
      }
      const execution = await tx.workflowExecution.findFirstOrThrow({
        where: { id: executionId, organizationId },
        select: executionSelect,
      });
      return { kind: "queued" as const, execution };
    });

    if (result.kind === "not-found") return sendExecutionNotFound(res);
    if (result.kind === "not-retryable") {
      res.status(409).json({
        error: {
          code: "EXECUTION_NOT_RETRYABLE",
          message: "Only pending, failed, or dead executions can be retried.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    await enqueueWorkflowExecution(executionId);
    res.status(200).json({
      data: { execution: shapeExecution(result.execution) },
    });
  },
);
