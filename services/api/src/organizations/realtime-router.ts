import { MembershipStatus } from "@prisma/client";
import { Router, type Request } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  type AuthContext,
} from "../auth/auth-middleware.js";
import {
  consumeRealtimeTicket,
  createRealtimeTicket,
  getBufferedRealtimeEvents,
  subscribeOrganizationEvents,
  type RealtimeEvent,
} from "../realtime/realtime-bus.js";

export const realtimeRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

realtimeRouter.post(
  "/:organizationId/realtime-tickets",
  requireAuth,
  requireOrganization,
  async (_req, res) => {
    const auth = res.locals.auth as AuthContext;
    const { ticket, expiresAt } = await createRealtimeTicket(
      auth.userId,
      auth.organizationId!,
    );
    res.status(201).json({
      data: { ticket, expiresAt: expiresAt.toISOString() },
    });
  },
);

realtimeRouter.get("/:organizationId/events", async (req, res) => {
  const organizationId = param(req, "organizationId");
  const ticketValue = req.query.ticket;
  const ticket = typeof ticketValue === "string" ? ticketValue : "";
  const session = ticket ? await consumeRealtimeTicket(ticket) : null;
  if (!session || session.organizationId !== organizationId) {
    res.status(401).json({
      error: {
        code: "INVALID_REALTIME_TICKET",
        message: "A valid realtime ticket is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const membership = await prisma.membership.findFirst({
    where: {
      organizationId,
      userId: session.userId,
      status: MembershipStatus.ACTIVE,
    },
    select: { id: true },
  });
  if (!membership) {
    res.status(403).json({
      error: {
        code: "ORGANIZATION_NOT_FOUND",
        message: "The requested organization was not found.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  const send = (event: RealtimeEvent) => {
    res.write(
      `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
    );
  };

  const lastEventIdHeader = req.header("last-event-id");
  const parsedLastEventId = lastEventIdHeader ? Number(lastEventIdHeader) : 0;
  const sinceId = Number.isSafeInteger(parsedLastEventId)
    ? parsedLastEventId
    : 0;
  for (const event of getBufferedRealtimeEvents(organizationId, sinceId)) {
    send(event);
  }

  const unsubscribe = subscribeOrganizationEvents(organizationId, send);
  const heartbeat = setInterval(() => {
    res.write(": ping\n\n");
  }, 25_000);

  req.on("close", () => {
    unsubscribe();
    clearInterval(heartbeat);
    res.end();
  });
});
