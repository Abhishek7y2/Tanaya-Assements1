import { Router, type Request } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  type AuthContext,
} from "../auth/auth-middleware.js";

export const notificationsRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

const notificationSelect = {
  id: true,
  type: true,
  title: true,
  body: true,
  readAt: true,
  createdAt: true,
  updatedAt: true,
  projectId: true,
  taskId: true,
  actor: { select: { id: true, name: true, email: true } },
  project: { select: { id: true, name: true } },
  task: { select: { id: true, title: true } },
  deliveries: {
    select: {
      id: true,
      channel: true,
      status: true,
      attempts: true,
      sentAt: true,
    },
  },
} as const;

function shapeNotification(notification: {
  id: string;
  type: string;
  title: string;
  body: string;
  readAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  projectId: string | null;
  taskId: string | null;
  actor: { id: string; name: string; email: string } | null;
  project: { id: string; name: string } | null;
  task: { id: string; title: string } | null;
  deliveries: {
    id: string;
    channel: string;
    status: string;
    attempts: number;
    sentAt: Date | null;
  }[];
}) {
  return {
    id: notification.id,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    readAt: notification.readAt,
    createdAt: notification.createdAt,
    updatedAt: notification.updatedAt,
    projectId: notification.projectId,
    taskId: notification.taskId,
    actor: notification.actor,
    project: notification.project,
    task: notification.task,
    delivery: notification.deliveries[0] ?? null,
  };
}

notificationsRouter.get(
  "/:organizationId/notifications",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = auth.organizationId!;
    const unreadOnly =
      req.query.unreadOnly === "true" || req.query.unreadOnly === "1";
    const limitValue = Number(req.query.limit ?? 50);
    const take = Number.isSafeInteger(limitValue)
      ? Math.min(Math.max(limitValue, 1), 100)
      : 50;
    const notifications = await prisma.notification.findMany({
      where: {
        organizationId,
        userId: auth.userId,
        ...(unreadOnly ? { readAt: null } : {}),
      },
      orderBy: { createdAt: "desc" },
      take,
      select: notificationSelect,
    });
    res.status(200).json({
      data: {
        notifications: notifications.map(shapeNotification),
      },
    });
  },
);

notificationsRouter.get(
  "/:organizationId/notifications/unread-count",
  requireAuth,
  requireOrganization,
  async (_req, res) => {
    const auth = res.locals.auth as AuthContext;
    const count = await prisma.notification.count({
      where: {
        organizationId: auth.organizationId!,
        userId: auth.userId,
        readAt: null,
      },
    });
    res.status(200).json({ data: { count } });
  },
);

notificationsRouter.post(
  "/:organizationId/notifications/read-all",
  requireAuth,
  requireOrganization,
  async (_req, res) => {
    const auth = res.locals.auth as AuthContext;
    const updated = await prisma.notification.updateMany({
      where: {
        organizationId: auth.organizationId!,
        userId: auth.userId,
        readAt: null,
      },
      data: { readAt: new Date() },
    });
    res.status(200).json({ data: { updated: updated.count } });
  },
);

notificationsRouter.patch(
  "/:organizationId/notifications/:notificationId/read",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = auth.organizationId!;
    const notificationId = param(req, "notificationId");
    const bodyValue: unknown = req.body;
    const read =
      typeof bodyValue === "object" && bodyValue !== null && "read" in bodyValue
        ? (bodyValue as Record<string, unknown>).read
        : true;
    if (typeof read !== "boolean") {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide read as a boolean.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const updated = await prisma.notification.updateMany({
      where: { id: notificationId, organizationId, userId: auth.userId },
      data: { readAt: read ? new Date() : null },
    });
    if (updated.count !== 1) {
      res.status(404).json({
        error: {
          code: "NOTIFICATION_NOT_FOUND",
          message: "The requested notification was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const notification = await prisma.notification.findFirstOrThrow({
      where: { id: notificationId, organizationId, userId: auth.userId },
      select: notificationSelect,
    });
    res.status(200).json({
      data: { notification: shapeNotification(notification) },
    });
  },
);
