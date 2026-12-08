import { MembershipStatus, NotificationDeliveryStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { sendEmail } from "./email-provider.js";
import { notificationEmail } from "./email-templates.js";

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
          title: true,
          body: true,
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
    select: { id: true, user: { select: { email: true } } },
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
    if (delivery.channel === "EMAIL") {
      await sendEmail({
        to: recipient.user.email,
        ...notificationEmail({
          title: delivery.notification.title,
          body: delivery.notification.body,
        }),
      });
    }
    // The in-app delivery is represented by the durable notification record
    // itself. Email is sent through the replaceable provider above.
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
