import { createHash, randomBytes } from "node:crypto";

export interface RealtimeEvent {
  id: number;
  type: string;
  organizationId: string;
  projectId?: string | null;
  taskId?: string | null;
  actorId?: string | null;
  data?: unknown;
}

type RealtimeListener = (event: RealtimeEvent) => void;

const counters = new Map<string, number>();
const buffers = new Map<string, RealtimeEvent[]>();
const subscribers = new Map<string, Set<RealtimeListener>>();
const globalSubscribers = new Set<RealtimeListener>();

export function publishOrganizationEvent(
  organizationId: string,
  type: string,
  payload: {
    projectId?: string | null;
    taskId?: string | null;
    actorId?: string | null;
    data?: unknown;
  } = {},
): RealtimeEvent {
  const id = (counters.get(organizationId) ?? 0) + 1;
  counters.set(organizationId, id);
  const event: RealtimeEvent = {
    id,
    type,
    organizationId,
    projectId: payload.projectId ?? null,
    taskId: payload.taskId ?? null,
    actorId: payload.actorId ?? null,
    ...(payload.data !== undefined ? { data: payload.data } : {}),
  };
  const buffer = buffers.get(organizationId) ?? [];
  buffer.push(event);
  if (buffer.length > 100) buffer.splice(0, buffer.length - 100);
  buffers.set(organizationId, buffer);
  for (const listener of subscribers.get(organizationId) ?? []) {
    listener(event);
  }
  for (const listener of globalSubscribers) {
    listener(event);
  }
  return event;
}

export function subscribeOrganizationEvents(
  organizationId: string,
  listener: RealtimeListener,
): () => void {
  const listeners = subscribers.get(organizationId) ?? new Set();
  listeners.add(listener);
  subscribers.set(organizationId, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) subscribers.delete(organizationId);
  };
}

export function subscribeAllOrganizationEvents(
  listener: RealtimeListener,
): () => void {
  globalSubscribers.add(listener);
  return () => {
    globalSubscribers.delete(listener);
  };
}

export function getBufferedRealtimeEvents(
  organizationId: string,
  sinceId: number,
): RealtimeEvent[] {
  return (buffers.get(organizationId) ?? []).filter(
    (event) => event.id > sinceId,
  );
}

interface RealtimeTicketSession {
  userId: string;
  organizationId: string;
  expiresAt: number;
}

const tickets = new Map<string, RealtimeTicketSession>();
const TICKET_TTL_MS = 60_000;

function hashTicket(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function pruneExpiredTickets(now = Date.now()) {
  for (const [hash, session] of tickets) {
    if (session.expiresAt <= now) tickets.delete(hash);
  }
}

export function createRealtimeTicket(
  userId: string,
  organizationId: string,
): { ticket: string; expiresAt: Date } {
  pruneExpiredTickets();
  const ticket = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + TICKET_TTL_MS;
  tickets.set(hashTicket(ticket), {
    userId,
    organizationId,
    expiresAt,
  });
  return { ticket, expiresAt: new Date(expiresAt) };
}

export function consumeRealtimeTicket(
  ticket: string,
): RealtimeTicketSession | null {
  pruneExpiredTickets();
  const hash = hashTicket(ticket);
  const session = tickets.get(hash);
  if (!session) return null;
  tickets.delete(hash);
  return session.expiresAt > Date.now() ? session : null;
}
