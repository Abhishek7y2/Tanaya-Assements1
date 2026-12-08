import { NotificationType, type Prisma } from "@prisma/client";

export interface CreateNotificationInput {
  organizationId: string;
  recipientUserId: string;
  actorId?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  type: NotificationType;
  title: string;
  body: string;
  idempotencyKey: string;
}

export async function createNotification(
  tx: Prisma.TransactionClient,
  input: CreateNotificationInput,
): Promise<{
  notificationId: string;
  deliveryId: string;
  deliveryIds: string[];
} | null> {
  if (input.actorId && input.recipientUserId === input.actorId) return null;

  const notification = await tx.notification.upsert({
    where: {
      organizationId_idempotencyKey: {
        organizationId: input.organizationId,
        idempotencyKey: input.idempotencyKey,
      },
    },
    update: {},
    create: {
      organizationId: input.organizationId,
      userId: input.recipientUserId,
      actorId: input.actorId ?? null,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      type: input.type,
      title: input.title.slice(0, 200),
      body: input.body.slice(0, 2000),
      idempotencyKey: input.idempotencyKey,
    },
    select: { id: true },
  });

  const delivery = await tx.notificationDelivery.upsert({
    where: {
      notificationId_channel: {
        notificationId: notification.id,
        channel: "IN_APP",
      },
    },
    update: {},
    create: {
      organizationId: input.organizationId,
      notificationId: notification.id,
      channel: "IN_APP",
    },
    select: { id: true },
  });
  const emailDelivery = await tx.notificationDelivery.upsert({
    where: {
      notificationId_channel: {
        notificationId: notification.id,
        channel: "EMAIL",
      },
    },
    update: {},
    create: {
      organizationId: input.organizationId,
      notificationId: notification.id,
      channel: "EMAIL",
    },
    select: { id: true },
  });
  return {
    notificationId: notification.id,
    deliveryId: delivery.id,
    deliveryIds: [delivery.id, emailDelivery.id],
  };
}
