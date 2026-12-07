import { MembershipStatus, NotificationDeliveryStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";

export type NotificationProcessingResult =
  "sent" | "already-sent" | "dead" | "not-found";

export async function processNotificationDelivery(
  deliveryId: string,
  maxAttempts = 3,
): Promise<NotificationProcessingResult> {
  const delivery = await prisma.notificationDelivery.findUnique({
    where: { id: deliveryId },
    include: {
      notification: {
        select: {
          id: true,
          organizationId: true,
          userId: true,
        },
      },
    },
  });
  if (!delivery) return "not-found";
  if (delivery.status === NotificationDeliveryStatus.SENT)
    return "already-sent";

  const recipient = await prisma.membership.findFirst({
    where: {
      organizationId: delivery.organizationId,
      userId: delivery.notification.userId,
      status: MembershipStatus.ACTIVE,
    },
    select: { id: true },
  });
  const attempts = delivery.attempts + 1;
  if (!recipient) {
    await prisma.notificationDelivery.update({
      where: { id: deliveryId },
      data: {
        status: NotificationDeliveryStatus.DEAD,
        attempts,
        lastError: "Recipient is not an active organization member.",
        nextAttemptAt: new Date(),
      },
    });
    return "dead";
  }

  await prisma.notificationDelivery.update({
    where: { id: deliveryId },
    data: {
      status: NotificationDeliveryStatus.PROCESSING,
      attempts,
      lastError: null,
    },
  });

  try {
    // The in-app delivery is represented by the durable notification record
    // itself. An email/push provider can be added behind this boundary
    // without changing producers or BullMQ job payloads.
    await prisma.notificationDelivery.update({
      where: { id: deliveryId },
      data: {
        status: NotificationDeliveryStatus.SENT,
        sentAt: new Date(),
        lastError: null,
      },
    });
    return "sent";
  } catch (cause) {
    const message =
      cause instanceof Error ? cause.message : "Notification delivery failed.";
    const dead = attempts >= maxAttempts;
    await prisma.notificationDelivery.update({
      where: { id: deliveryId },
      data: {
        status: dead
          ? NotificationDeliveryStatus.DEAD
          : NotificationDeliveryStatus.FAILED,
        lastError: message.slice(0, 1000),
        nextAttemptAt: new Date(Date.now() + attempts * 1000),
      },
    });
    throw cause;
  }
}
