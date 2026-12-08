import { createHash, randomBytes } from "node:crypto";
import { Redis } from "ioredis";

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

const instanceId = randomBytes(8).toString("hex");
const seenRemoteEvents = new Set<string>();

let publisher: Redis | undefined;

function logRedisWarning(message: string, error?: unknown) {
  console.error(
    JSON.stringify({
      level: "warn",
      message,
      error: error instanceof Error ? error.message : "unknown error",
    }),
  );
}

function deliverLocal(event: RealtimeEvent) {
  const buffer = buffers.get(event.organizationId) ?? [];
  buffer.push(event);
  if (buffer.length > 100) buffer.splice(0, buffer.length - 100);
  buffers.set(event.organizationId, buffer);
  for (const listener of subscribers.get(event.organizationId) ?? []) {
    listener(event);
  }
  for (const listener of globalSubscribers) {
    listener(event);
  }
}

function ingestRemoteEvent(event: RealtimeEvent, originInstanceId: string) {
  const dedupeKey = `${originInstanceId}:${event.id}`;
  if (seenRemoteEvents.has(dedupeKey)) return;
  seenRemoteEvents.add(dedupeKey);
  if (seenRemoteEvents.size > 1000) {
    let removed = 0;
    for (const key of seenRemoteEvents) {
      if (removed >= 500) break;
      seenRemoteEvents.delete(key);
      removed += 1;
    }
  }
  deliverLocal(event);
}

function isRealtimeEvent(value: unknown): value is RealtimeEvent {
  if (typeof value !== "object" || value === null) return false;
  const event = value as Record<string, unknown>;
  return (
    typeof event.id === "number" &&
    Number.isSafeInteger(event.id) &&
    typeof event.type === "string" &&
    typeof event.organizationId === "string"
  );
}

/**
 * Lazily create Redis pub/sub clients when REDIS_URL is configured.
 * Returns null in single-instance local/test mode (REDIS_URL unset),
 * where events are distributed only in-process.
 */
function ensureRedisClients(): { publisher: Redis } | null {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return null;
  if (!publisher) {
    const publishClient = new Redis(redisUrl, {
      enableReadyCheck: false,
      maxRetriesPerRequest: 20,
    });
    publishClient.on("error", (error) => {
      logRedisWarning("realtime_redis_publisher_error", error);
    });
    const subscribeClient = publishClient.duplicate();
    subscribeClient.on("error", (error) => {
      logRedisWarning("realtime_redis_subscriber_error", error);
    });
    subscribeClient.on("pmessage", (_pattern, _channel, message) => {
      try {
        const envelope = JSON.parse(message) as {
          instanceId?: unknown;
          event?: unknown;
        };
        if (envelope.instanceId === instanceId) return;
        if (!isRealtimeEvent(envelope.event)) return;
        ingestRemoteEvent(
          envelope.event,
          String(envelope.instanceId ?? "unknown"),
        );
      } catch {
        // Ignore malformed frames from other publishers.
      }
    });
    void subscribeClient
      .psubscribe("worksphere:events:*")
      .catch((error: unknown) => {
        logRedisWarning("realtime_redis_psubscribe_failed", error);
      });
    publisher = publishClient;
  }
  return { publisher };
}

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
  deliverLocal(event);
  const redis = ensureRedisClients();
  if (redis) {
    void redis.publisher
      .publish(
        `worksphere:events:${organizationId}`,
        JSON.stringify({ instanceId, event }),
      )
      .catch((error: unknown) => {
        logRedisWarning("realtime_redis_publish_failed", error);
      });
  }
  return event;
}

export function subscribeOrganizationEvents(
  organizationId: string,
  listener: RealtimeListener,
): () => void {
  // Ensure the Redis subscription is established for cross-instance events.
  ensureRedisClients();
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

function ticketKey(hash: string): string {
  return `worksphere:ticket:${hash}`;
}

function pruneExpiredTickets(now = Date.now()) {
  for (const [hash, session] of tickets) {
    if (session.expiresAt <= now) tickets.delete(hash);
  }
}

export async function createRealtimeTicket(
  userId: string,
  organizationId: string,
): Promise<{ ticket: string; expiresAt: Date }> {
  pruneExpiredTickets();
  const ticket = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + TICKET_TTL_MS;
  const hash = hashTicket(ticket);
  const session: RealtimeTicketSession = { userId, organizationId, expiresAt };
  const redis = ensureRedisClients();
  if (redis) {
    try {
      await redis.publisher.set(
        ticketKey(hash),
        JSON.stringify(session),
        "PX",
        TICKET_TTL_MS,
      );
      return { ticket, expiresAt: new Date(expiresAt) };
    } catch (error) {
      logRedisWarning("realtime_ticket_redis_failed", error);
    }
  }
  tickets.set(hash, session);
  return { ticket, expiresAt: new Date(expiresAt) };
}

export async function consumeRealtimeTicket(
  ticket: string,
): Promise<RealtimeTicketSession | null> {
  pruneExpiredTickets();
  const hash = hashTicket(ticket);
  const redis = ensureRedisClients();
  if (redis) {
    try {
      const raw = await redis.publisher.getdel(ticketKey(hash));
      if (raw) {
        const session = JSON.parse(raw) as RealtimeTicketSession;
        return session.expiresAt > Date.now() ? session : null;
      }
    } catch (error) {
      logRedisWarning("realtime_ticket_redis_failed", error);
    }
  }
  const session = tickets.get(hash);
  if (!session) return null;
  tickets.delete(hash);
  return session.expiresAt > Date.now() ? session : null;
}
