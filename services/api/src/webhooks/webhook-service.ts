import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";
import { Prisma, type WebhookDeliveryStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import {
  subscribeAllOrganizationEvents,
  type RealtimeEvent,
} from "../realtime/realtime-bus.js";
import { enqueueWebhookDelivery } from "./webhook-queue.js";

export const supportedWebhookEvents = [
  "TASK_CREATED",
  "TASK_UPDATED",
  "TASK_STATUS_CHANGED",
  "TASK_ASSIGNED",
  "TASK_COMPLETED",
  "TASK_BULK_UPDATED",
  "TASK_COMMENT_ADDED",
  "ATTACHMENT_ADDED",
  "ATTACHMENT_DELETED",
  "MILESTONE_CREATED",
  "MILESTONE_UPDATED",
  "PROJECT_UPDATED",
] as const;

export type SupportedWebhookEvent = (typeof supportedWebhookEvents)[number];

function encryptionKey(): Buffer {
  const secret =
    process.env.WEBHOOK_SIGNING_SECRET ??
    process.env.AUTH_ACCESS_TOKEN_SECRET ??
    "worksphere-dev-webhook-secret-change-me";
  return createHash("sha256").update(secret).digest();
}

export function encryptWebhookSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptWebhookSecret(payload: string): string {
  const [version, ivBase64, tagBase64, dataBase64] = payload.split(":");
  if (version !== "v1" || !ivBase64 || !tagBase64 || !dataBase64) {
    throw new Error("Invalid encrypted webhook secret.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(ivBase64, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagBase64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataBase64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

export function signWebhookPayload(
  secret: string,
  timestamp: string,
  body: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
}

export function parseWebhookEvents(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20)
    return null;
  const events: string[] = [];
  for (const event of value) {
    if (
      typeof event !== "string" ||
      !(supportedWebhookEvents as readonly string[]).includes(event)
    )
      return null;
    if (!events.includes(event)) events.push(event);
  }
  return events;
}

export function parseWebhookUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.length > 2000)
    return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (process.env.NODE_ENV === "production" && url.protocol !== "https:")
      return null;
    return url.toString();
  } catch {
    return null;
  }
}

export async function createWebhookDeliveriesForEvent(
  tx: Prisma.TransactionClient,
  event: RealtimeEvent,
): Promise<string[]> {
  const endpoints = await tx.webhookEndpoint.findMany({
    where: { organizationId: event.organizationId, enabled: true },
    select: { id: true, events: true },
  });
  const deliveryIds: string[] = [];
  for (const endpoint of endpoints) {
    const events = Array.isArray(endpoint.events)
      ? endpoint.events.filter(
          (item): item is string => typeof item === "string",
        )
      : [];
    if (!events.includes(event.type)) continue;
    const delivery = await tx.webhookDelivery.upsert({
      where: {
        organizationId_idempotencyKey: {
          organizationId: event.organizationId,
          idempotencyKey: `${event.type}:${event.id}:${endpoint.id}`,
        },
      },
      update: {},
      create: {
        organizationId: event.organizationId,
        endpointId: endpoint.id,
        eventType: event.type,
        sourceId: event.taskId ?? event.projectId ?? String(event.id),
        idempotencyKey: `${event.type}:${event.id}:${endpoint.id}`,
        payload: event as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    deliveryIds.push(delivery.id);
  }
  return deliveryIds;
}

let dispatcherStarted = false;

export function startWebhookDispatcher(): void {
  if (dispatcherStarted) return;
  dispatcherStarted = true;
  subscribeAllOrganizationEvents((event) => {
    void (async () => {
      try {
        const deliveryIds = await prisma.$transaction(async (tx) =>
          createWebhookDeliveriesForEvent(tx, event),
        );
        await Promise.all(
          deliveryIds.map((deliveryId) => enqueueWebhookDelivery(deliveryId)),
        );
      } catch (cause) {
        console.error(
          JSON.stringify({
            level: "error",
            message: "webhook_dispatch_failed",
            eventType: event.type,
            organizationId: event.organizationId,
            error: cause instanceof Error ? cause.message : "unknown error",
          }),
        );
      }
    })();
  });
}

export type { WebhookDeliveryStatus };
