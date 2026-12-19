import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { checkOutboundAllowed, type OutboundPurpose } from "../../lib/compliance";
import { recordAudit } from "../../lib/audit";
import { logger } from "../../lib/logger";
import { sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { createNotification } from "../../lib/team";
import { isAddressSuppressed } from "../compliance/suppression";
import { emitEvent } from "../events/bus";
import { scoreMessageSpam } from "../outreach/deliverability";
import {
  checkNeverSayViolations,
  listLatestKnowledgeEntries,
  type KnowledgeEntry,
} from "../knowledge/service";

export type DraftEntityType = "outreach" | "reply" | "content" | "sequence_step";
export type DraftChannel = "email" | "sms" | "whatsapp" | "telegram" | "linkedin" | "social";
export type DraftStatus = "pending" | "approved" | "edited" | "rejected" | "scheduled" | "sent" | "cancelled";

export type DraftRecord = {
  id: string;
  created_at: string;
  updated_at: string;
  entity_type: DraftEntityType;
  lead_id: string | null;
  channel: DraftChannel;
  recipient_address: string | null;
  subject: string | null;
  original_body: string;
  edited_body: string | null;
  edit_diff: string | null;
  status: DraftStatus;
  created_by: string;
  created_by_bot_id: string | null;
  bot_run_id: string | null;
  never_say_flags: string[];
  spam_score?: number;
  spam_warnings?: string[];
  purpose?: OutboundPurpose;
  sequence_enrollment_id?: string | null;
  sequence_step_order?: number | null;
  mailbox_id?: string | null;
  send_error?: string | null;
  scheduled_for?: string | null;
  sent_at?: string | null;
  reviewer_id: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
};

function getApprovalTokenSecret(): string {
  return (
    process.env.APPROVAL_TOKEN_SECRET?.trim() ||
    process.env.EMAIL_UNSUBSCRIBE_SECRET?.trim() ||
    process.env.CRON_SECRET?.trim() ||
    "hp-dev-approval-secret-change-in-prod"
  );
}

export function createApprovalToken(
  draftId: string,
  decision: "approve" | "reject",
  reviewerHint = "slack_or_telegram",
  ttlSeconds = 7 * 86_400
): string {
  const payload = Buffer.from(
    JSON.stringify({
      d: draftId,
      a: decision,
      r: sanitizeSingleLine(reviewerHint, 120),
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    }),
    "utf8"
  ).toString("base64url");
  const sig = createHmac("sha256", getApprovalTokenSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyApprovalToken(token: string): {
  draftId: string;
  decision: "approve" | "reject";
  reviewerHint: string;
} | null {
  const parts = (token || "").split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = createHmac("sha256", getApprovalTokenSecret()).update(payload).digest("base64url");
  if (sig.length !== expectedSig.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      d?: string;
      a?: string;
      r?: string;
      exp?: number;
    };
    if (!parsed.d || (parsed.a !== "approve" && parsed.a !== "reject")) return null;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return {
      draftId: String(parsed.d),
      decision: parsed.a,
      reviewerHint: sanitizeSingleLine(parsed.r || "external_approver", 120),
    };
  } catch {
    return null;
  }
}

/** Computes a compact human-readable diff between original AI draft and approver-edited text. */
export function computeSimpleDiff(original: string, edited?: string | null): string | null {
  const a = original.trim();
  const b = (edited || "").trim();
  if (!b || a === b) return null;

  const linesA = a.split(/\r?\n/);
  const linesB = b.split(/\r?\n/);
  const diffLines: string[] = [];
  for (const line of linesA) {
    if (!linesB.includes(line)) diffLines.push(`- ${line}`);
  }
  for (const line of linesB) {
    if (!linesA.includes(line)) diffLines.push(`+ ${line}`);
  }
  return diffLines.length > 0 ? diffLines.join("\n").slice(0, 2000) : `Edited (${a.length} -> ${b.length} chars)`;
}

async function sendExternalApprovalAlerts(
  draft: { id: string; channel: string; entity_type: string; subject: string | null; original_body: string; never_say_flags: string[] },
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const approveUrl = `${baseUrl}/api/approvals/action?token=${encodeURIComponent(
    createApprovalToken(draft.id, "approve", "channel_one_click")
  )}`;
  const rejectUrl = `${baseUrl}/api/approvals/action?token=${encodeURIComponent(
    createApprovalToken(draft.id, "reject", "channel_one_click")
  )}`;
  const queueUrl = `${baseUrl}/approvals`;
  const flagNote = draft.never_say_flags.length
    ? `\nNEVER-SAY WARNINGS: ${draft.never_say_flags.join("; ")}`
    : "";

  const slackUrl = process.env.SLACK_APPROVAL_WEBHOOK_URL?.trim();
  if (slackUrl) {
    try {
      await fetchImpl(slackUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: `*Pending ${draft.channel.toUpperCase()} ${draft.entity_type} draft*${flagNote}\n${draft.subject ? `*Subject:* ${draft.subject}\n` : ""}> ${draft.original_body.slice(0, 300)}\n<${approveUrl}|Approve> · <${rejectUrl}|Reject> · <${queueUrl}|Open Queue>`,
        }),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // non-fatal webhook error
    }
  }

  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChatId = process.env.TELEGRAM_APPROVAL_CHAT_ID?.trim();
  if (tgToken && tgChatId) {
    try {
      await fetchImpl(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: tgChatId,
          text: `Pending ${draft.channel.toUpperCase()} ${draft.entity_type} draft${flagNote}\n\n${draft.original_body.slice(0, 350)}\n\nApprove: ${approveUrl}\nReject: ${rejectUrl}\nQueue: ${queueUrl}`,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // non-fatal Telegram notification error
    }
  }
}

/**
 * Creates a pending draft in the mandatory Approval Gate (`drafts` table),
 * scans it against Knowledge Base `never_say` rules, logs to audit, and notifies reviewers.
 */
export async function createDraft(input: {
  entityType?: DraftEntityType;
  leadId?: string | null;
  channel?: DraftChannel;
  recipientAddress?: string | null;
  subject?: string | null;
  body: string;
  createdBy: string;
  createdByBotId?: string | null;
  botRunId?: string | null;
  purpose?: OutboundPurpose;
  sequenceEnrollmentId?: string | null;
  sequenceStepOrder?: number | null;
  mailboxId?: string | null;
  notifyExternal?: boolean;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<DraftRecord> {
  const sb = input.sb || supabaseAdmin();
  const cleanBody = sanitizeText(input.body, 4000);
  if (!cleanBody) throw new Error("Draft body cannot be empty.");

  let kbEntries: KnowledgeEntry[] = [];
  try {
    kbEntries = await listLatestKnowledgeEntries({ approvedOnly: true, sb });
  } catch {
    kbEntries = [];
  }
  const neverSayFlags = checkNeverSayViolations(cleanBody, kbEntries);
  const spamCheck = scoreMessageSpam(input.subject, cleanBody);

  const insertRow: Record<string, unknown> = {
    entity_type: input.entityType || "outreach",
    lead_id: input.leadId || null,
    channel: input.channel || "email",
    recipient_address: input.recipientAddress ? sanitizeSingleLine(input.recipientAddress, 254) : null,
    subject: input.subject ? sanitizeSingleLine(input.subject, 200) : null,
    original_body: cleanBody,
    edited_body: null,
    edit_diff: null,
    status: "pending",
    created_by: sanitizeSingleLine(input.createdBy, 120) || "bot",
    created_by_bot_id: input.createdByBotId || null,
    bot_run_id: input.botRunId || null,
    never_say_flags: neverSayFlags,
    spam_score: spamCheck.score,
    spam_warnings: spamCheck.warnings,
    purpose: input.purpose || "transactional",
  };
  if (input.sequenceEnrollmentId) insertRow.sequence_enrollment_id = input.sequenceEnrollmentId;
  if (typeof input.sequenceStepOrder === "number") insertRow.sequence_step_order = input.sequenceStepOrder;
  if (input.mailboxId) insertRow.mailbox_id = input.mailboxId;

  const { data: inserted, error } = await sb
    .from("drafts")
    .insert(insertRow)
    .select("*")
    .single();

  if (error || !inserted) {
    throw error || new Error("Failed to create draft in Approval Gate");
  }

  const draft: DraftRecord = {
    id: String(inserted.id),
    created_at: String(inserted.created_at),
    updated_at: String(inserted.updated_at || inserted.created_at),
    entity_type: String(inserted.entity_type) as DraftEntityType,
    lead_id: inserted.lead_id ? String(inserted.lead_id) : null,
    channel: String(inserted.channel) as DraftChannel,
    recipient_address: inserted.recipient_address ? String(inserted.recipient_address) : null,
    subject: inserted.subject ? String(inserted.subject) : null,
    original_body: String(inserted.original_body),
    edited_body: inserted.edited_body ? String(inserted.edited_body) : null,
    edit_diff: inserted.edit_diff ? String(inserted.edit_diff) : null,
    status: String(inserted.status) as DraftStatus,
    created_by: String(inserted.created_by),
    created_by_bot_id: inserted.created_by_bot_id ? String(inserted.created_by_bot_id) : null,
    bot_run_id: inserted.bot_run_id ? String(inserted.bot_run_id) : null,
    never_say_flags: Array.isArray(inserted.never_say_flags) ? (inserted.never_say_flags as string[]) : neverSayFlags,
    spam_score: typeof inserted.spam_score === "number" ? inserted.spam_score : spamCheck.score,
    spam_warnings: Array.isArray(inserted.spam_warnings) ? (inserted.spam_warnings as string[]) : spamCheck.warnings,
    purpose: (inserted.purpose ? String(inserted.purpose) : input.purpose || "transactional") as OutboundPurpose,
    sequence_enrollment_id: inserted.sequence_enrollment_id ? String(inserted.sequence_enrollment_id) : null,
    sequence_step_order: typeof inserted.sequence_step_order === "number" ? inserted.sequence_step_order : null,
    mailbox_id: inserted.mailbox_id ? String(inserted.mailbox_id) : null,
    send_error: null,
    scheduled_for: null,
    sent_at: null,
    reviewer_id: null,
    reviewed_at: null,
    rejection_reason: null,
  };

  await recordAudit(
    {
      actorEmail: input.createdBy,
      actorType: input.createdByBotId ? "bot" : "user",
      action: "draft_create",
      entityType: "draft",
      entityId: draft.id,
      summary: `Created ${draft.channel} ${draft.entity_type} draft${neverSayFlags.length ? ` (${neverSayFlags.length} never-say warning)` : ""}`,
      meta: { channel: draft.channel, entity_type: draft.entity_type, flags: neverSayFlags.length },
    },
    sb
  );

  await emitEvent(
    {
      eventName: "draft.created",
      entityType: "draft",
      entityId: draft.id,
      payload: { channel: draft.channel, lead_id: draft.lead_id, never_say_flags: neverSayFlags },
      actorType: input.createdByBotId ? "bot" : "user",
      actorId: input.createdBy,
    },
    { sb }
  );

  // In-app notification for admins/managers
  try {
    const { data: reviewers } = await sb
      .from("admin_users")
      .select("email")
      .in("role", ["admin", "manager", "marketer"])
      .eq("active", true)
      .limit(10);
    for (const r of reviewers || []) {
      await createNotification(
        {
          recipientEmail: String(r.email),
          kind: "task_due",
          title: `Approval needed: ${draft.channel.toUpperCase()} ${draft.entity_type} draft`,
          body: `${draft.subject ? `${draft.subject} — ` : ""}${cleanBody.slice(0, 140)}`,
          leadId: draft.lead_id,
        },
        sb
      ).catch(() => {});
    }
  } catch {
    // non-fatal
  }

  if (input.notifyExternal !== false) {
    await sendExternalApprovalAlerts(draft, input.fetchImpl);
  }

  return draft;
}

/**
 * Approves (or edits and approves) a pending draft.
 * Strictly enforces global suppression_list + lead opt-out/consent before marking approved.
 */
export async function approveDraft(input: {
  draftId: string;
  reviewerEmail: string;
  editedBody?: string | null;
  purpose?: OutboundPurpose;
  sb?: SupabaseClient;
}): Promise<{ ok: true; draft: DraftRecord } | { ok: false; error: string }> {
  const sb = input.sb || supabaseAdmin();
  const { data: row } = await sb.from("drafts").select("*").eq("id", input.draftId).maybeSingle();
  if (!row) return { ok: false, error: "Draft not found." };
  if (row.status !== "pending") {
    return { ok: false, error: `Draft is already ${row.status} and cannot be re-approved.` };
  }

  // Enforce global suppression list and lead opt-out checks BEFORE approval
  let leadPhone: string | null = null;
  let leadEmail: string | null = null;
  if (row.lead_id) {
    const { data: lead } = await sb
      .from("leads")
      .select("id,phone,email,opted_out,marketing_consent,consent_status")
      .eq("id", row.lead_id)
      .maybeSingle();
    if (lead) {
      leadPhone = lead.phone ? String(lead.phone) : null;
      leadEmail = lead.email ? String(lead.email) : null;
      const outCheck = checkOutboundAllowed(lead, input.purpose || "transactional");
      if (!outCheck.allowed) {
        return { ok: false, error: outCheck.reason };
      }
    }
  }

  const recipient = row.recipient_address ? String(row.recipient_address) : null;
  const suppCheck = await isAddressSuppressed({
    phone: recipient && !recipient.includes("@") ? recipient : leadPhone,
    email: recipient && recipient.includes("@") ? recipient : leadEmail,
    sb,
  });
  if (suppCheck.suppressed) {
    return {
      ok: false,
      error: `Blocked: recipient is on global suppression list (${suppCheck.reason || "suppressed"}).`,
    };
  }

  const originalBody = String(row.original_body);
  const cleanedEdited = input.editedBody ? sanitizeText(input.editedBody, 4000) : null;
  const isEdited = Boolean(cleanedEdited && cleanedEdited !== originalBody);
  const finalBody = isEdited && cleanedEdited ? cleanedEdited : originalBody;
  const editDiff = isEdited ? computeSimpleDiff(originalBody, finalBody) : null;

  let kbEntries: KnowledgeEntry[] = [];
  try {
    kbEntries = await listLatestKnowledgeEntries({ approvedOnly: true, sb });
  } catch {
    kbEntries = [];
  }
  const finalFlags = checkNeverSayViolations(finalBody, kbEntries);
  if (finalFlags.length > 0) {
    return {
      ok: false,
      error: `Draft still triggers Knowledge Base Never-Say rules (${finalFlags[0]}). Edit the text to resolve before approving.`,
    };
  }

  const nextStatus: DraftStatus = isEdited ? "edited" : "approved";
  const nowIso = new Date().toISOString();
  const reviewer = sanitizeSingleLine(input.reviewerEmail, 200);

  const { data: updated, error } = await sb
    .from("drafts")
    .update({
      edited_body: isEdited ? finalBody : null,
      edit_diff: editDiff,
      status: nextStatus,
      never_say_flags: finalFlags,
      reviewer_id: reviewer,
      reviewed_at: nowIso,
    })
    .eq("id", input.draftId)
    .select("*")
    .single();

  if (error || !updated) {
    return { ok: false, error: "Failed to persist draft approval." };
  }

  // Sync linked content calendar items or email campaigns on approval (fail-safe)
  try {
    const { data: linkedContent } = await sb
      .from("content_items")
      .select("id,scheduled_at")
      .eq("draft_id", input.draftId)
      .maybeSingle();
    if (linkedContent) {
      await sb
        .from("content_items")
        .update({
          body: finalBody,
          status: linkedContent.scheduled_at ? "scheduled" : "approved",
        })
        .eq("id", linkedContent.id);
    }
    await sb
      .from("campaigns")
      .update({ status: "approved" })
      .eq("approval_draft_id", input.draftId)
      .eq("status", "draft");
  } catch {
    // non-fatal sync
  }

  await recordAudit(
    {
      actorEmail: reviewer,
      actorType: "user",
      action: "draft_approve",
      entityType: "draft",
      entityId: input.draftId,
      summary: `${isEdited ? "Edited & approved" : "Approved"} ${row.channel} draft`,
      beforeState: { status: row.status, body_length: originalBody.length },
      afterState: { status: nextStatus, edited: isEdited, reviewer_id: reviewer },
    },
    sb
  );

  await emitEvent(
    {
      eventName: "draft.approved",
      entityType: "draft",
      entityId: input.draftId,
      payload: { channel: row.channel, lead_id: row.lead_id, edited: isEdited, reviewer_id: reviewer },
      actorType: "user",
      actorId: reviewer,
    },
    { sb }
  );
  await emitEvent(
    {
      eventName: "message.approved",
      entityType: "draft",
      entityId: input.draftId,
      payload: { channel: row.channel, lead_id: row.lead_id },
      actorType: "user",
      actorId: reviewer,
    },
    { sb }
  );

  return {
    ok: true,
    draft: {
      id: String(updated.id),
      created_at: String(updated.created_at),
      updated_at: String(updated.updated_at || updated.created_at),
      entity_type: String(updated.entity_type) as DraftEntityType,
      lead_id: updated.lead_id ? String(updated.lead_id) : null,
      channel: String(updated.channel) as DraftChannel,
      recipient_address: updated.recipient_address ? String(updated.recipient_address) : null,
      subject: updated.subject ? String(updated.subject) : null,
      original_body: String(updated.original_body),
      edited_body: updated.edited_body ? String(updated.edited_body) : null,
      edit_diff: updated.edit_diff ? String(updated.edit_diff) : null,
      status: String(updated.status) as DraftStatus,
      created_by: String(updated.created_by),
      created_by_bot_id: updated.created_by_bot_id ? String(updated.created_by_bot_id) : null,
      bot_run_id: updated.bot_run_id ? String(updated.bot_run_id) : null,
      never_say_flags: Array.isArray(updated.never_say_flags) ? (updated.never_say_flags as string[]) : [],
      reviewer_id: reviewer,
      reviewed_at: nowIso,
      rejection_reason: null,
    },
  };
}

/** Rejects a draft and stores the reason so bots learn from human feedback. */
export async function rejectDraft(input: {
  draftId: string;
  reviewerEmail: string;
  reason: string;
  sb?: SupabaseClient;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const sb = input.sb || supabaseAdmin();
  const cleanReason = sanitizeText(input.reason, 500) || "Rejected by reviewer";
  const reviewer = sanitizeSingleLine(input.reviewerEmail, 200);
  const nowIso = new Date().toISOString();

  const { data: row } = await sb.from("drafts").select("id,status,channel,lead_id").eq("id", input.draftId).maybeSingle();
  if (!row) return { ok: false, error: "Draft not found." };
  if (row.status !== "pending") return { ok: false, error: `Draft is already ${row.status}.` };

  const { error } = await sb
    .from("drafts")
    .update({
      status: "rejected",
      reviewer_id: reviewer,
      reviewed_at: nowIso,
      rejection_reason: cleanReason,
    })
    .eq("id", input.draftId);

  if (error) return { ok: false, error: "Failed to reject draft." };

  try {
    await sb.from("content_items").update({ status: "rejected" }).eq("draft_id", input.draftId);
  } catch {
    // non-fatal sync
  }

  await recordAudit(
    {
      actorEmail: reviewer,
      actorType: "user",
      action: "draft_reject",
      entityType: "draft",
      entityId: input.draftId,
      summary: `Rejected ${row.channel} draft: ${cleanReason}`,
      beforeState: { status: row.status },
      afterState: { status: "rejected", reviewer_id: reviewer },
    },
    sb
  );

  await emitEvent(
    {
      eventName: "draft.rejected",
      entityType: "draft",
      entityId: input.draftId,
      payload: { reason: cleanReason, reviewer_id: reviewer },
      actorType: "user",
      actorId: reviewer,
    },
    { sb }
  );

  return { ok: true };
}

/** Bulk approves multiple drafts while strictly checking suppression, consent, and never-say rules per draft. */
export async function bulkApproveDrafts(input: {
  draftIds: string[];
  reviewerEmail: string;
  sb?: SupabaseClient;
}): Promise<{ approved: number; skipped: number; errors: string[] }> {
  let approved = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const id of input.draftIds.slice(0, 50)) {
    const res = await approveDraft({ draftId: id, reviewerEmail: input.reviewerEmail, sb: input.sb });
    if (res.ok) approved++;
    else {
      skipped++;
      errors.push(res.error);
    }
  }

  logger.info("drafts.bulk_approved", { approved, skipped });
  return { approved, skipped, errors };
}

/**
 * Code-level invariant guard: verifies a draft has an explicit approver & timestamp before any send/publish.
 */
export async function assertDraftApprovedForSend(
  draftId: string,
  sb?: SupabaseClient
): Promise<{ draft: DraftRecord; finalBody: string }> {
  const client = sb || supabaseAdmin();
  const { data: row } = await client.from("drafts").select("*").eq("id", draftId).maybeSingle();
  if (!row) throw new Error("Draft not found.");
  if (row.status !== "approved" && row.status !== "edited" && row.status !== "scheduled") {
    throw new Error(`Approval required: draft status is "${row.status}", not approved.`);
  }
  if (!row.reviewer_id || !row.reviewed_at) {
    throw new Error("Approval required: missing reviewer_id or reviewed_at timestamp.");
  }

  const finalBody = String(row.edited_body || row.original_body);
  return {
    draft: row as unknown as DraftRecord,
    finalBody,
  };
}

/** Returns recent rejection reasons to feed back into bot drafting prompts. */
export async function listRecentRejectionLessons(sb?: SupabaseClient, limit = 5): Promise<string[]> {
  try {
    const client = sb || supabaseAdmin();
    const { data } = await client
      .from("drafts")
      .select("channel,rejection_reason")
      .eq("status", "rejected")
      .not("rejection_reason", "is", null)
      .order("reviewed_at", { ascending: false })
      .limit(limit);
    return (data || [])
      .map((r) => `[${String(r.channel)}] Avoid: ${sanitizeSingleLine(r.rejection_reason, 200)}`)
      .filter(Boolean);
  } catch {
    return [];
  }
}
