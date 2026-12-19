import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { logger, redactMeta } from "../../lib/logger";
import { sanitizeSingleLine } from "../../lib/sanitize";

export type DomainEventName =
  | "lead.created"
  | "lead.scored"
  | "lead.deduped"
  | "stage.changed"
  | "draft.created"
  | "draft.approved"
  | "draft.rejected"
  | "message.approved"
  | "message.sent"
  | "reply.received"
  | "content.published"
  | "campaign.sent"
  | "workflow.failed"
  | "meeting.booked"
  | "proposal.signed"
  | "payment.paid"
  | "report.generated"
  | "bot.run_completed"
  | "bot.spend_cap_hit";

export type DomainEventInput = {
  eventName: DomainEventName;
  entityType: string;
  entityId?: string | null;
  payload?: Record<string, unknown>;
  actorType?: "user" | "bot" | "system";
  actorId?: string | null;
};

type EventHandler = (event: DomainEventInput & { occurredAt: string }) => Promise<void> | void;

const subscribers = new Map<DomainEventName, Set<EventHandler>>();

/** Subscribe an internal handler to a domain event. Returns an unsubscribe function. */
export function onEvent(eventName: DomainEventName, handler: EventHandler): () => void {
  let set = subscribers.get(eventName);
  if (!set) {
    set = new Set();
    subscribers.set(eventName, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
  };
}

/** Clear all in-memory subscribers (intended for test isolation). */
export function clearEventHandlers(): void {
  subscribers.clear();
}

/**
 * Emits a typed domain event:
 * 1) Persists an immutable outbox entry in `domain_events` (non-blocking)
 * 2) Dispatches to all registered in-process subscribers safely
 */
export async function emitEvent(
  event: DomainEventInput,
  opts: { sb?: SupabaseClient } = {}
): Promise<void> {
  const occurredAt = new Date().toISOString();
  const safePayload = (redactMeta(event.payload || {}) as Record<string, unknown>) || {};
  const enriched = { ...event, payload: safePayload, occurredAt };

  logger.info("domain_event.emitted", {
    event_name: event.eventName,
    entity_type: event.entityType,
    entity_id: event.entityId || null,
    actor_type: event.actorType || "system",
  });

  try {
    const canUseDb =
      Boolean(opts.sb) ||
      (Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL) && Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)) ||
      (process.env.NODE_ENV === "development" && !process.env.VITEST);

    if (canUseDb) {
      const sb = opts.sb || supabaseAdmin();
      await sb.from("domain_events").insert({
        event_name: event.eventName,
        entity_type: sanitizeSingleLine(event.entityType, 60),
        entity_id: event.entityId ? sanitizeSingleLine(event.entityId, 128) : null,
        payload: safePayload,
        actor_type: event.actorType || "system",
        actor_id: event.actorId ? sanitizeSingleLine(event.actorId, 200) : null,
      });
    }
  } catch {
    // Outbox failure must never break request or background worker flow
  }

  const handlers = subscribers.get(event.eventName);
  if (!handlers || handlers.size === 0) return;

  for (const handler of handlers) {
    try {
      await handler(enriched);
    } catch (err) {
      logger.warn("domain_event.handler_failed", {
        event_name: event.eventName,
        reason: err instanceof Error ? err.message.slice(0, 120) : "handler_error",
      });
    }
  }
}
