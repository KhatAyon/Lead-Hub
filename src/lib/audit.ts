import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "./supabase/admin";
import { createRequestId, logger, redactMeta } from "./logger";
import { sanitizeSingleLine } from "./sanitize";

export const AUDIT_ACTIONS = [
  "sign_in",
  "sign_out",
  "create_lead",
  "stage_change",
  "add_note",
  "set_followup",
  "log_contact",
  "rescore",
  "delete_lead",
  "export_lead",
  "set_opt_out",
  "update_consent",
  "draft_message",
  "send_sms",
  "send_email",
  "send_whatsapp",
  "mark_inbox_read",
  "get_briefing",
  "import_csv",
  "score_unscored",
  "enroll_sequence",
  "pause_sequence",
  "resume_sequence",
  "stop_sequence",
  "toggle_sequence",
  "draft_proforma_note",
  "create_proforma",
  "assign_lead",
  "update_profile",
  "update_qualification",
  "create_task",
  "toggle_task",
  "delete_task",
  "bulk_leads_action",
  "save_view",
  "delete_view",
  "ai_generate_prompts",
  "ai_prompt_chat",
  "ai_delete_prompt_chat",
  "ai_save_prompt",
  "ai_delete_prompt",
  "ai_discovery_run",
  "ai_import_discovered_leads",
  "kb_upsert",
  "bot_update",
  "bot_run",
  "draft_create",
  "draft_approve",
  "draft_reject",
  "draft_bulk_approve",
  "draft_sent",
  "draft_send_blocked",
  "mailbox_upsert",
  "mailbox_paused",
  "reply_classified",
  "reply_classification_corrected",
  "outreach_drafter_run",
  "content_created",
  "content_published",
  "social_reply_drafted",
  "campaign_upsert",
  "campaign_sent",
  "campaign_ab_winner",
  "landing_page_upsert",
  "workflow_upsert",
  "workflow_run",
  "meeting_booked",
  "meeting_reminder_sent",
  "proposal_signed",
  "payment_link_created",
  "payment_confirmed",
  "report_generated",
  "workspace_upsert",
  "api_key_created",
  "api_key_revoked",
  "suppression_add",
  "job_enqueue",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditEntry = {
  actorEmail: string;
  actorRole?: string | null;
  actorType?: "user" | "bot" | "system";
  action: AuditAction;
  entityType?: string;
  entityId?: string | null;
  summary: string;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  meta?: Record<string, unknown>;
  requestId?: string;
};

async function resolveCurrentRequestId(explicit?: string): Promise<string> {
  if (explicit) return explicit;
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const fromHeader = h.get("x-request-id")?.trim();
    if (fromHeader && /^[A-Za-z0-9._-]{8,128}$/.test(fromHeader)) return fromHeader;
  } catch {
    // Outside a Next.js request context (e.g., unit tests)
  }
  return createRequestId();
}

/**
 * Records a staff action in `audit_log` and emits a structured JSON log line.
 * Never throws so audit storage hiccups never break primary user flows.
 */
export async function recordAudit(entry: AuditEntry, clientOverride?: SupabaseClient): Promise<string> {
  const requestId = await resolveCurrentRequestId(entry.requestId);
  const safeSummary = sanitizeSingleLine(entry.summary, 500);
  const safeMeta = (redactMeta(entry.meta || {}) as Record<string, unknown>) || {};

  logger.info(
    `audit.${entry.action}`,
    {
      actor_role: entry.actorRole || "unknown",
      entity_type: entry.entityType || "lead",
      entity_id: entry.entityId || null,
      summary: safeSummary,
      ...safeMeta,
    },
    requestId
  );

  try {
    if (!clientOverride && (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)) {
      return requestId;
    }
    const sb = clientOverride || supabaseAdmin();
    await sb.from("audit_log").insert({
      request_id: requestId,
      actor_email: sanitizeSingleLine(entry.actorEmail, 254) || "unknown",
      actor_role: entry.actorRole ? sanitizeSingleLine(entry.actorRole, 32) : null,
      actor_type: entry.actorType || "user",
      action: entry.action,
      entity_type: sanitizeSingleLine(entry.entityType || "lead", 40),
      entity_id: entry.entityId ? sanitizeSingleLine(entry.entityId, 128) : null,
      summary: safeSummary,
      before_state: entry.beforeState ? (redactMeta(entry.beforeState) as Record<string, unknown>) : null,
      after_state: entry.afterState ? (redactMeta(entry.afterState) as Record<string, unknown>) : null,
      meta: safeMeta,
    });
  } catch (err) {
    logger.error("audit.write_failed", err, { action: entry.action }, requestId);
  }

  return requestId;
}
