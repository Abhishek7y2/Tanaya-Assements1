import {
  OrganizationRole,
  Prisma,
  WebhookDeliveryStatus,
} from "@prisma/client";
import { randomBytes, randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  requireOrganizationRole,
  type AuthContext,
} from "../auth/auth-middleware.js";
import {
  encryptWebhookSecret,
  parseWebhookEvents,
  parseWebhookUrl,
} from "../webhooks/webhook-service.js";
import { enqueueWebhookDelivery } from "../webhooks/webhook-queue.js";

export const webhooksRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

const endpointSelect = {
  id: true,
  name: true,
  url: true,
  events: true,
  enabled: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, name: true, email: true } },
  _count: { select: { deliveries: true } },
} as const;

function shapeEndpoint(endpoint: {
  id: string;
  name: string;
  url: string;
  events: unknown;
  enabled: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  createdBy: { id: string; name: string; email: string };
  _count: { deliveries: number };
}) {
  return {
    id: endpoint.id,
    name: endpoint.name,
    url: endpoint.url,
    events: endpoint.events,
    enabled: endpoint.enabled,
    version: endpoint.version,
    createdAt: endpoint.createdAt,
    updatedAt: endpoint.updatedAt,
    createdBy: endpoint.createdBy,
    counts: { deliveries: endpoint._count.deliveries },
  };
}

const deliverySelect = {
  id: true,
  eventType: true,
  sourceId: true,
  idempotencyKey: true,
  status: true,
  attempts: true,
  responseStatus: true,
  lastError: true,
  payload: true,
  nextAttemptAt: true,
  sentAt: true,
  createdAt: true,
  updatedAt: true,
  endpoint: {
    select: { id: true, name: true, url: true, enabled: true },
  },
} as const;

function shapeDelivery(delivery: {
  id: string;
  eventType: string;
  sourceId: string;
  idempotencyKey: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  payload: unknown;
  nextAttemptAt: Date;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  endpoint: { id: string; name: string; url: string; enabled: boolean };
}) {
  return {
    id: delivery.id,
    eventType: delivery.eventType,
    sourceId: delivery.sourceId,
    idempotencyKey: delivery.idempotencyKey,
    status: delivery.status,
    attempts: delivery.attempts,
    responseStatus: delivery.responseStatus,
    lastError: delivery.lastError,
    payload: delivery.payload,
    nextAttemptAt: delivery.nextAttemptAt,
    sentAt: delivery.sentAt,
    createdAt: delivery.createdAt,
    updatedAt: delivery.updatedAt,
    endpoint: delivery.endpoint,
  };
}

function sendEndpointNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "WEBHOOK_ENDPOINT_NOT_FOUND",
      message: "The requested webhook endpoint was not found.",
      requestId: res.locals.requestId,
    },
  });
}

webhooksRouter.get(
  "/:organizationId/webhooks",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
    OrganizationRole.AUDITOR,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const endpoints = await prisma.webhookEndpoint.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      select: endpointSelect,
    });
    res.status(200).json({
      data: { webhooks: endpoints.map(shapeEndpoint) },
    });
  },
);

webhooksRouter.post(
  "/:organizationId/webhooks",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue) ||
      Object.keys(bodyValue as Record<string, unknown>).some(
        (field) => !["name", "url", "events", "enabled"].includes(field),
      )
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a webhook name, valid URL, events, and enabled state.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const url = parseWebhookUrl(body.url);
    const events = parseWebhookEvents(body.events);
    const enabled = body.enabled === undefined ? true : body.enabled === true;
    if (
      !name ||
      name.length > 120 ||
      !url ||
      !events ||
      (body.enabled !== undefined && typeof body.enabled !== "boolean")
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a webhook name up to 120 characters, a valid HTTP(S) URL, and supported events.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const secret = randomBytes(32).toString("base64url");
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        organizationId,
        createdById: auth.userId,
        name,
        url,
        secretEncrypted: encryptWebhookSecret(secret),
        events: events as Prisma.InputJsonValue,
        enabled,
      },
      select: endpointSelect,
    });
    await prisma.auditLog.create({
      data: {
        organizationId,
        actorId: auth.userId,
        action: "ORGANIZATION_WEBHOOK_CREATED",
        targetType: "WebhookEndpoint",
        targetId: endpoint.id,
        requestId: res.locals.requestId,
        details: { name, url, events },
      },
    });
    res.status(201).json({
      data: { webhook: shapeEndpoint(endpoint), secret },
    });
  },
);

webhooksRouter.patch(
  "/:organizationId/webhooks/:webhookId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const webhookId = param(req, "webhookId");
    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue) ||
      Object.keys(bodyValue as Record<string, unknown>).some(
        (field) =>
          !["name", "url", "events", "enabled", "expectedVersion"].includes(
            field,
          ),
      )
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide editable webhook fields and expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    const expectedVersion = body.expectedVersion;
    if (
      typeof expectedVersion !== "number" ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide editable webhook fields and a positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    let name: string | undefined;
    if ("name" in body) {
      if (
        typeof body.name !== "string" ||
        !body.name.trim() ||
        body.name.trim().length > 120
      ) {
        res.status(400).json({
          error: {
            code: "INVALID_REQUEST",
            message: "Provide a webhook name up to 120 characters.",
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      name = body.name.trim();
    }
    const url = "url" in body ? parseWebhookUrl(body.url) : undefined;
    if ("url" in body && !url) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a valid HTTP(S) webhook URL.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const events =
      "events" in body ? parseWebhookEvents(body.events) : undefined;
    if ("events" in body && !events) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide supported webhook events.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if ("enabled" in body && typeof body.enabled !== "boolean") {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide enabled as a boolean.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.webhookEndpoint.findFirst({
        where: { id: webhookId, organizationId },
        select: {
          id: true,
          name: true,
          url: true,
          events: true,
          enabled: true,
          version: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion)
        return {
          kind: "conflict" as const,
          currentVersion: current.version,
        };

      const updateData: {
        name?: string;
        url?: string;
        events?: Prisma.InputJsonValue;
        enabled?: boolean;
        version: { increment: number };
      } = { version: { increment: 1 } };
      const changes: Record<string, unknown> = {};
      if (name !== undefined && name !== current.name) {
        updateData.name = name;
        changes.name = { from: current.name, to: name };
      }
      if (url !== undefined && url !== current.url) {
        updateData.url = url!;
        changes.url = { from: current.url, to: url };
      }
      if (
        events !== undefined &&
        JSON.stringify(events) !== JSON.stringify(current.events)
      ) {
        updateData.events = events as Prisma.InputJsonValue;
        changes.events = { from: current.events, to: events };
      }
      if (body.enabled !== undefined && body.enabled !== current.enabled) {
        updateData.enabled = body.enabled === true;
        changes.enabled = { from: current.enabled, to: body.enabled };
      }
      if (!Object.keys(changes).length)
        return { kind: "unchanged" as const, version: current.version };

      const updated = await tx.webhookEndpoint.updateMany({
        where: { id: webhookId, organizationId, version: expectedVersion },
        data: updateData,
      });
      if (updated.count !== 1) {
        const latest = await tx.webhookEndpoint.findFirst({
          where: { id: webhookId, organizationId },
          select: { version: true },
        });
        return {
          kind: "conflict" as const,
          currentVersion: latest?.version,
        };
      }
      const endpoint = await tx.webhookEndpoint.findFirstOrThrow({
        where: { id: webhookId, organizationId },
        select: endpointSelect,
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_WEBHOOK_UPDATED",
          targetType: "WebhookEndpoint",
          targetId: webhookId,
          requestId: res.locals.requestId,
          details: {
            changes,
            version: endpoint.version,
          } as Prisma.InputJsonValue,
        },
      });
      return { kind: "updated" as const, endpoint };
    });

    if (result.kind === "not-found") return sendEndpointNotFound(res);
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The webhook changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "unchanged") {
      res.status(200).json({
        data: { webhook: { id: webhookId, version: result.version } },
      });
      return;
    }
    res.status(200).json({ data: { webhook: shapeEndpoint(result.endpoint) } });
  },
);

webhooksRouter.delete(
  "/:organizationId/webhooks/:webhookId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const webhookId = param(req, "webhookId");
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.webhookEndpoint.findFirst({
        where: { id: webhookId, organizationId },
        select: { id: true, name: true },
      });
      if (!current) return { kind: "not-found" as const };
      await tx.webhookEndpoint.delete({
        where: { id: webhookId, organizationId },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_WEBHOOK_DELETED",
          targetType: "WebhookEndpoint",
          targetId: webhookId,
          requestId: res.locals.requestId,
          details: { name: current.name },
        },
      });
      return { kind: "deleted" as const };
    });
    if (result.kind === "not-found") return sendEndpointNotFound(res);
    res.status(200).json({ data: { deleted: true, id: webhookId } });
  },
);

webhooksRouter.post(
  "/:organizationId/webhooks/:webhookId/test",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const webhookId = param(req, "webhookId");
    const endpoint = await prisma.webhookEndpoint.findFirst({
      where: { id: webhookId, organizationId },
      select: { id: true },
    });
    if (!endpoint) return sendEndpointNotFound(res);
    const delivery = await prisma.webhookDelivery.create({
      data: {
        organizationId,
        endpointId: webhookId,
        eventType: "WEBHOOK_TEST",
        sourceId: webhookId,
        idempotencyKey: `test:${webhookId}:${randomUUID()}`,
        payload: { test: true, endpointId: webhookId },
      },
      select: deliverySelect,
    });
    await enqueueWebhookDelivery(delivery.id);
    res.status(201).json({ data: { delivery: shapeDelivery(delivery) } });
  },
);

webhooksRouter.get(
  "/:organizationId/webhook-deliveries",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
    OrganizationRole.AUDITOR,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const deliveries = await prisma.webhookDelivery.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: deliverySelect,
    });
    res.status(200).json({
      data: { deliveries: deliveries.map(shapeDelivery) },
    });
  },
);

webhooksRouter.post(
  "/:organizationId/webhook-deliveries/:deliveryId/retry",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const deliveryId = param(req, "deliveryId");
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.webhookDelivery.findFirst({
        where: { id: deliveryId, organizationId },
        select: { id: true, status: true },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.status === WebhookDeliveryStatus.SENT)
        return { kind: "not-retryable" as const };
      if (
        current.status === WebhookDeliveryStatus.FAILED ||
        current.status === WebhookDeliveryStatus.DEAD
      ) {
        await tx.webhookDelivery.update({
          where: { id: deliveryId, organizationId },
          data: {
            status: WebhookDeliveryStatus.PENDING,
            attempts: 0,
            lastError: null,
            responseStatus: null,
            nextAttemptAt: new Date(),
            sentAt: null,
          },
        });
      }
      const delivery = await tx.webhookDelivery.findFirstOrThrow({
        where: { id: deliveryId, organizationId },
        select: deliverySelect,
      });
      return { kind: "queued" as const, delivery };
    });
    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "WEBHOOK_DELIVERY_NOT_FOUND",
          message: "The requested webhook delivery was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "not-retryable") {
      res.status(409).json({
        error: {
          code: "DELIVERY_NOT_RETRYABLE",
          message: "Sent webhook deliveries cannot be retried.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    await enqueueWebhookDelivery(deliveryId);
    res
      .status(200)
      .json({ data: { delivery: shapeDelivery(result.delivery) } });
  },
);
