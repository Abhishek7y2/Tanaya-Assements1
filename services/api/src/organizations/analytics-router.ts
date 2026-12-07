import { OrganizationRole } from "@prisma/client";
import { Router } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  requireOrganizationRole,
  type AuthContext,
} from "../auth/auth-middleware.js";

export const analyticsRouter = Router();

analyticsRouter.get(
  "/:organizationId/analytics",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
    OrganizationRole.AUDITOR,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = auth.organizationId!;
    const rangeDaysValue = Number(req.query.rangeDays ?? 30);
    if (
      !Number.isSafeInteger(rangeDaysValue) ||
      rangeDaysValue < 1 ||
      rangeDaysValue > 90
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "rangeDays must be an integer between 1 and 90.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const tasks = await prisma.task.findMany({
      where: { organizationId, parentId: null },
      select: {
        id: true,
        projectId: true,
        status: true,
        priority: true,
        assigneeId: true,
        createdAt: true,
        startDate: true,
        dueDate: true,
        completedAt: true,
        project: { select: { name: true } },
        assignee: {
          select: { user: { select: { name: true } } },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    const analyticsBaseUrl = (
      process.env.ANALYTICS_SERVICE_URL ?? "http://localhost:8000"
    ).replace(/\/$/, "");

    let analyticsResponse: Response;
    try {
      analyticsResponse = await fetch(`${analyticsBaseUrl}/analytics/compute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Analytics-Service-Secret":
            process.env.ANALYTICS_SERVICE_SECRET ?? "",
        },
        body: JSON.stringify({
          now: new Date().toISOString(),
          rangeDays: rangeDaysValue,
          tasks: tasks.map((task) => ({
            id: task.id,
            projectId: task.projectId,
            projectName: task.project.name,
            status: task.status,
            priority: task.priority,
            assigneeId: task.assigneeId,
            assigneeName: task.assignee?.user.name ?? null,
            createdAt: task.createdAt.toISOString(),
            startDate: task.startDate?.toISOString() ?? null,
            dueDate: task.dueDate?.toISOString() ?? null,
            completedAt: task.completedAt?.toISOString() ?? null,
          })),
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      res.status(502).json({
        error: {
          code: "ANALYTICS_UNAVAILABLE",
          message: "Analytics service is currently unavailable.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const payload = (await analyticsResponse.json().catch(() => null)) as {
      data?: unknown;
    } | null;
    if (!analyticsResponse.ok || !payload?.data) {
      res.status(502).json({
        error: {
          code: "ANALYTICS_UNAVAILABLE",
          message: "Analytics service is currently unavailable.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: payload.data });
  },
);
