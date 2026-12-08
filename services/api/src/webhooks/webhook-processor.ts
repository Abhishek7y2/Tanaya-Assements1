import { WebhookDeliveryStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { decryptWebhookSecret, signWebhookPayload } from "./webhook-service.js";

export type WebhookProcessingResult =
  "sent" | "already-sent" | "dead" | "not-found";

export async function processWebhookDelivery(
  deliveryId: string,
  maxAttempts = 3,
): Promise<WebhookProcessingResult> {
  const delivery = await prisma.webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: {
      endpoint: {
        select: { id: true, url: true, secretEncrypted: true, enabled: true },
      },
    },
  });
  if (!delivery) return "not-found";
  if (delivery.status === WebhookDeliveryStatus.SENT) return "already-sent";

  const attempts = delivery.attempts + 1;
  if (!delivery.endpoint.enabled) {
    await prisma.webhookDelivery.update({
      where: { id: deliveryId },
      data: {
        status: WebhookDeliveryStatus.DEAD,
        attempts,
        lastError: "Webhook endpoint is disabled.",
        nextAttemptAt: new Date(),
      },
    });
    return "dead";
  }

  await prisma.webhookDelivery.update({
    where: { id: deliveryId },
    data: {
      status: WebhookDeliveryStatus.PROCESSING,
      attempts,
      lastError: null,
    },
  });

  let responseStatus: number | undefined;
  try {
    const body = JSON.stringify({
      id: delivery.id,
      event: delivery.eventType,
      organizationId: delivery.organizationId,
      endpointId: delivery.endpointId,
      sourceId: delivery.sourceId,
      idempotencyKey: delivery.idempotencyKey,
      payload: delivery.payload,
    });
    const timestamp = new Date().toISOString();
    const secret = decryptWebhookSecret(delivery.endpoint.secretEncrypted);
    const signature = signWebhookPayload(secret, timestamp, body);
    const response = await fetch(delivery.endpoint.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-WorkSphere-Signature": `sha256=${signature}`,
        "X-WorkSphere-Timestamp": timestamp,
        "X-WorkSphere-Delivery-Id": delivery.id,
        "Idempotency-Key": delivery.idempotencyKey,
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
    responseStatus = response.status;
    if (!response.ok) {
      throw new Error(`Webhook endpoint responded with ${response.status}.`);
    }
    await prisma.webhookDelivery.update({
      where: { id: deliveryId },
      data: {
        status: WebhookDeliveryStatus.SENT,
        responseStatus,
        sentAt: new Date(),
        lastError: null,
      },
    });
    return "sent";
  } catch (cause) {
    const message =
      cause instanceof Error ? cause.message : "Webhook delivery failed.";
    const dead = attempts >= maxAttempts;
    await prisma.webhookDelivery.update({
      where: { id: deliveryId },
      data: {
        status: dead
          ? WebhookDeliveryStatus.DEAD
          : WebhookDeliveryStatus.FAILED,
        responseStatus,
        lastError: message.slice(0, 1000),
        nextAttemptAt: new Date(Date.now() + attempts * 1000),
      },
    });
    throw cause;
  }
}
