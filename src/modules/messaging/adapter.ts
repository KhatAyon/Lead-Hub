import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { checkOutboundAllowed, type OutboundPurpose, type SuppressionLead } from "../../lib/compliance";
import { sendEmailToLead } from "../../lib/email";
import { normalisePhone } from "../../lib/leads";
import { logger } from "../../lib/logger";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { sendSmsToLead } from "../../lib/sms";
import { sendWhatsAppToLead, processWhatsAppWebhook } from "../../lib/whatsapp";
import { assertDraftApprovedForSend, createApprovalToken, type DraftRecord } from "../approvals/service";
import { isAddressSuppressed } from "../compliance/suppression";
import { emitEvent } from "../events/bus";
import { checkNeverSayViolations, listLatestKnowledgeEntries, type KnowledgeEntry } from "../knowledge/service";
import {
  checkChannelDailyCap,
  isMainCompanyDomain,
  isWithinSendWindow,
  nextAllowedSendTime,
  recordMailboxSend,
  selectNextMailbox,
} from "../outreach/deliverability";

export type MessagingChannel = "email" | "sms" | "whatsapp" | "telegram" | "linkedin" | "slack";

export type ApprovedDraftPayload = {
  draftId: string;
  leadId: string | null;
  channel: MessagingChannel;
  recipientAddress: string | null;
  subject: string | null;
  body: string;
  purpose: OutboundPurpose;
  reviewerId: string;
  reviewedAt: string;
  mailboxId?: string | null;
  spamScore?: number;
  telegramChatId?: string | null;
};

export type AdapterSendContext = {
  dryRun?: boolean;
  now?: Date;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
};

export type AdapterSendResult = {
  ok: boolean;
  status: string;
  dryRun?: boolean;
  messageId?: string | null;
  providerId?: string | null;
  mailboxId?: string | null;
  fromAddress?: string | null;
  code?: string;
  error?: string;
};

export type NormalizedInboundMessage = {
  channel: MessagingChannel;
  providerId: string | null;
  senderAddress: string;
  senderName: string | null;
  telegramChatId?: string | null;
  body: string;
  receivedAt: string;
};

export type RecipientVerificationResult = {
  valid: boolean;
  normalized: string | null;
  reason?: string;
};

export interface MessagingAdapter {
  channel: MessagingChannel;
  send(draft: ApprovedDraftPayload, ctx: AdapterSendContext): Promise<AdapterSendResult>;
  receive(webhook: unknown, ctx?: { sb?: SupabaseClient }): Promise<NormalizedInboundMessage[]>;
  verify_recipient(address: string): RecipientVerificationResult;
}

export function isOutreachDryRun(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  const raw = (process.env.OUTREACH_DRY_RUN || "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

function isTelegramDryRun(override?: boolean): boolean {
  if (isOutreachDryRun(override)) return true;
  const raw = (process.env.TELEGRAM_DRY_RUN || "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

function appendOptOutLine(body: string, limit: number): string {
  const trimmed = body.trim();
  if (/\b(stop|unsubscribe|opt[- ]?out)\b/i.test(trimmed)) {
    return trimmed.slice(0, limit);
  }
  const suffix = " Reply STOP to opt out.";
  if (trimmed.length + suffix.length <= limit) return `${trimmed}${suffix}`;
  return `${trimmed.slice(0, Math.max(10, limit - suffix.length)).trim()}${suffix}`;
}

// ---------------------------------------------------------------- Channel Adapters

export const emailAdapter: MessagingAdapter = {
  channel: "email",
  verify_recipient(address: string): RecipientVerificationResult {
    const clean = sanitizeEmailAddress(address);
    if (!clean) return { valid: false, normalized: null, reason: "Invalid email address." };
    return { valid: true, normalized: clean };
  },
  async receive(): Promise<NormalizedInboundMessage[]> {
    // Inbound email webhooks (if configured via relay) arrive normalized elsewhere
    return [];
  },
  async send(draft, ctx): Promise<AdapterSendResult> {
    if (!draft.leadId) {
      return { ok: false, status: "failed", code: "missing_lead", error: "Email adapter requires a linked lead_id." };
    }
    const sb = ctx.sb || supabaseAdmin();
    const mailboxSel = await selectNextMailbox({
      preferredMailboxId: draft.mailboxId,
      now: ctx.now,
      sb,
    });

    if (!mailboxSel.ok) {
      return {
        ok: false,
        status: "failed",
        code: mailboxSel.code,
        error: mailboxSel.error,
      };
    }

    if (isMainCompanyDomain(mailboxSel.mailbox.email)) {
      return {
        ok: false,
        status: "blocked",
        code: "main_domain_blocked",
        error: `Blocked: refusing outreach from main company domain (${mailboxSel.mailbox.email}).`,
      };
    }

    const res = await sendEmailToLead({
      leadId: draft.leadId,
      subject: draft.subject || "Following up from The Honey Palace Africa",
      body: draft.body,
      purpose: draft.purpose,
      author: `approved_by:${draft.reviewerId}`,
      dryRun: isOutreachDryRun(ctx.dryRun),
      fromOverride: mailboxSel.mailbox.email,
      draftId: draft.draftId,
      approvedBy: draft.reviewerId,
      approvedAt: draft.reviewedAt,
      mailboxId: mailboxSel.virtual ? null : mailboxSel.mailbox.id,
      spamScore: draft.spamScore,
      sb,
      fetchImpl: ctx.fetchImpl,
    });

    if (!res.ok) {
      return {
        ok: false,
        status: "failed",
        code: res.code,
        error: res.error,
        messageId: res.messageId,
        mailboxId: mailboxSel.virtual ? null : mailboxSel.mailbox.id,
      };
    }

    if (!mailboxSel.virtual) {
      await recordMailboxSend(mailboxSel.mailbox.id, ctx.now || new Date(), sb);
    }

    return {
      ok: true,
      status: res.status,
      dryRun: res.dryRun,
      messageId: res.messageId,
      providerId: res.providerId,
      mailboxId: mailboxSel.virtual ? null : mailboxSel.mailbox.id,
      fromAddress: res.from,
    };
  },
};

export const smsAdapter: MessagingAdapter = {
  channel: "sms",
  verify_recipient(address: string): RecipientVerificationResult {
    const phone = normalisePhone(address);
    if (!phone) return { valid: false, normalized: null, reason: "Invalid Ghana phone number (expected 233XXXXXXXXX)." };
    return { valid: true, normalized: phone };
  },
  async receive(): Promise<NormalizedInboundMessage[]> {
    return [];
  },
  async send(draft, ctx): Promise<AdapterSendResult> {
    if (!draft.leadId) {
      return { ok: false, status: "failed", code: "missing_lead", error: "SMS adapter requires a linked lead_id." };
    }
    const bodyWithStop = appendOptOutLine(draft.body, 480);
    const res = await sendSmsToLead({
      leadId: draft.leadId,
      body: bodyWithStop,
      purpose: draft.purpose,
      author: `approved_by:${draft.reviewerId}`,
      dryRun: isOutreachDryRun(ctx.dryRun),
      draftId: draft.draftId,
      approvedBy: draft.reviewerId,
      approvedAt: draft.reviewedAt,
      sb: ctx.sb,
      fetchImpl: ctx.fetchImpl,
    });

    if (!res.ok) {
      return { ok: false, status: "failed", code: res.code, error: res.error, messageId: res.messageId };
    }
    return { ok: true, status: res.status, dryRun: res.dryRun, messageId: res.messageId, providerId: res.providerId };
  },
};

export const whatsappAdapter: MessagingAdapter = {
  channel: "whatsapp",
  verify_recipient(address: string): RecipientVerificationResult {
    const phone = normalisePhone(address);
    if (!phone) return { valid: false, normalized: null, reason: "Invalid WhatsApp number." };
    return { valid: true, normalized: phone };
  },
  async receive(webhook, ctx): Promise<NormalizedInboundMessage[]> {
    await processWhatsAppWebhook(webhook, { sb: ctx?.sb });
    return [];
  },
  async send(draft, ctx): Promise<AdapterSendResult> {
    if (!draft.leadId) {
      return { ok: false, status: "failed", code: "missing_lead", error: "WhatsApp adapter requires a linked lead_id." };
    }
    const bodyWithStop = appendOptOutLine(draft.body, 1000);
    const dryRun = isOutreachDryRun(ctx.dryRun);
    const res = await sendWhatsAppToLead({
      leadId: draft.leadId,
      body: bodyWithStop,
      purpose: draft.purpose,
      author: `approved_by:${draft.reviewerId}`,
      dryRun,
      allowWhenDisabled: dryRun,
      draftId: draft.draftId,
      approvedBy: draft.reviewerId,
      approvedAt: draft.reviewedAt,
      now: ctx.now,
      sb: ctx.sb,
      fetchImpl: ctx.fetchImpl,
    });

    if (!res.ok) {
      return { ok: false, status: "failed", code: res.code, error: res.error, messageId: res.messageId };
    }
    return { ok: true, status: res.status, dryRun: res.dryRun, messageId: res.messageId, providerId: res.providerId };
  },
};

export const telegramAdapter: MessagingAdapter = {
  channel: "telegram",
  verify_recipient(address: string): RecipientVerificationResult {
    const clean = sanitizeSingleLine(address, 64);
    if (!clean || !/^-?\d{4,20}$/.test(clean)) {
      return { valid: false, normalized: null, reason: "Telegram chat_id must be a numeric ID." };
    }
    return { valid: true, normalized: clean };
  },
  async receive(webhook): Promise<NormalizedInboundMessage[]> {
    if (!webhook || typeof webhook !== "object") return [];
    const update = webhook as {
      message?: {
        message_id?: number;
        date?: number;
        text?: string;
        chat?: { id?: number | string; first_name?: string; last_name?: string; username?: string };
        from?: { id?: number | string; first_name?: string; last_name?: string; username?: string };
      };
    };
    const msg = update.message;
    if (!msg || !msg.chat?.id || !msg.text) return [];
    const chatId = String(msg.chat.id);
    const senderName =
      [msg.from?.first_name || msg.chat.first_name, msg.from?.last_name || msg.chat.last_name]
        .filter(Boolean)
        .join(" ")
        .trim() ||
      msg.from?.username ||
      msg.chat.username ||
      null;

    return [
      {
        channel: "telegram",
        providerId: msg.message_id ? `tg_${msg.message_id}` : null,
        senderAddress: chatId,
        senderName: senderName ? sanitizeSingleLine(senderName, 140) : null,
        telegramChatId: chatId,
        body: sanitizeText(msg.text, 2000),
        receivedAt: msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString(),
      },
    ];
  },
  async send(draft, ctx): Promise<AdapterSendResult> {
    const sb = ctx.sb || supabaseAdmin();
    const chatId = sanitizeSingleLine(draft.telegramChatId || draft.recipientAddress || "", 64);
    const verified = this.verify_recipient(chatId);
    if (!verified.valid || !verified.normalized) {
      return { ok: false, status: "failed", code: "missing_recipient", error: verified.reason || "Invalid Telegram chat_id." };
    }

    const now = ctx.now || new Date();
    const nowIso = now.toISOString();
    const body = appendOptOutLine(draft.body, 3000);
    const dryRun = isTelegramDryRun(ctx.dryRun);
    let status: "dry_run" | "sent" | "failed" = dryRun ? "dry_run" : "sent";
    let providerId: string | null = dryRun ? `dry_run_tg_${crypto.randomUUID().slice(0, 12)}` : null;
    let errText: string | null = null;

    if (!dryRun) {
      const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!token) {
        status = "failed";
        errText = "TELEGRAM_BOT_TOKEN is not configured.";
      } else {
        const doFetch = ctx.fetchImpl || fetch;
        try {
          const res = await doFetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: verified.normalized,
              text: body,
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(8000),
          });
          const json = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            result?: { message_id?: number };
            description?: string;
          };
          if (!res.ok || !json.ok) {
            status = "failed";
            errText = json.description || `Telegram API HTTP ${res.status}`;
          } else {
            providerId = json.result?.message_id ? `tg_${json.result.message_id}` : null;
          }
        } catch (err) {
          status = "failed";
          errText = err instanceof Error ? err.message : "Telegram network error";
        }
      }
    }

    let messageId: string | null = null;
    if (draft.leadId) {
      const { data: msgRow } = await sb
        .from("messages")
        .insert({
          lead_id: draft.leadId,
          channel: "telegram",
          direction: "outbound",
          purpose: draft.purpose,
          body,
          status,
          provider_id: providerId,
          error: errText,
          sent_at: status === "sent" || status === "dry_run" ? nowIso : null,
          draft_id: draft.draftId,
          approved_by: draft.reviewerId,
          approved_at: draft.reviewedAt,
        })
        .select("id")
        .single();
      messageId = msgRow?.id ? String(msgRow.id) : null;

      await sb.from("lead_activities").insert({
        lead_id: draft.leadId,
        kind: status === "failed" ? "message_failed" : "message_sent",
        body:
          status === "failed"
            ? `Telegram failed: ${errText || "Delivery error"}`
            : `${dryRun ? "[DRY RUN] " : ""}Telegram ${status}: ${body.slice(0, 220)}`,
        meta: { channel: "telegram", draft_id: draft.draftId, provider_id: providerId, status },
        author: `approved_by:${draft.reviewerId}`,
      });
    }

    if (status === "failed") {
      return { ok: false, status, code: "provider_error", error: errText || "Telegram send failed", messageId };
    }
    return { ok: true, status, dryRun, messageId, providerId };
  },
};

export const linkedinAdapter: MessagingAdapter = {
  channel: "linkedin",
  verify_recipient(address: string): RecipientVerificationResult {
    const clean = sanitizeSingleLine(address, 254);
    if (!clean) return { valid: false, normalized: null, reason: "Missing LinkedIn URL or handle." };
    return { valid: true, normalized: clean };
  },
  async receive(): Promise<NormalizedInboundMessage[]> {
    return [];
  },
  async send(draft, ctx): Promise<AdapterSendResult> {
    // Section 3.4: LinkedIn is draft/export-only unless a compliant official API is integrated.
    const sb = ctx.sb || supabaseAdmin();
    const now = ctx.now || new Date();
    const nowIso = now.toISOString();
    const providerId = `linkedin_export_${crypto.randomUUID().slice(0, 12)}`;
    let messageId: string | null = null;

    if (draft.leadId) {
      const { data: msgRow } = await sb
        .from("messages")
        .insert({
          lead_id: draft.leadId,
          channel: "linkedin",
          direction: "outbound",
          purpose: draft.purpose,
          body: draft.body,
          status: "dry_run",
          provider_id: providerId,
          sent_at: nowIso,
          draft_id: draft.draftId,
          approved_by: draft.reviewerId,
          approved_at: draft.reviewedAt,
        })
        .select("id")
        .single();
      messageId = msgRow?.id ? String(msgRow.id) : null;

      await sb.from("lead_tasks").insert({
        lead_id: draft.leadId,
        assignee_email: draft.reviewerId,
        title: `Send approved LinkedIn message: ${draft.body.slice(0, 90)}`,
        due_at: new Date(now.getTime() + 4 * 3_600_000).toISOString(),
        status: "open",
      });

      await sb.from("lead_activities").insert({
        lead_id: draft.leadId,
        kind: "message_sent",
        body: `LinkedIn approved copy exported for manual send (${providerId}).`,
        meta: { channel: "linkedin", draft_id: draft.draftId, export_id: providerId },
        author: `approved_by:${draft.reviewerId}`,
      });
    }

    return { ok: true, status: "dry_run", dryRun: true, messageId, providerId };
  },
};

export const slackAdapter: MessagingAdapter = {
  channel: "slack",
  verify_recipient(address: string): RecipientVerificationResult {
    const clean = sanitizeSingleLine(address, 500);
    if (!clean || !clean.startsWith("https://hooks.slack.com/")) {
      return { valid: false, normalized: null, reason: "Slack recipient must be an incoming webhook URL." };
    }
    return { valid: true, normalized: clean };
  },
  async receive(): Promise<NormalizedInboundMessage[]> {
    return [];
  },
  async send(draft, ctx): Promise<AdapterSendResult> {
    const webhookUrl = sanitizeSingleLine(
      draft.recipientAddress || process.env.SLACK_APPROVAL_WEBHOOK_URL || "",
      500
    );
    if (!webhookUrl) {
      return { ok: false, status: "failed", code: "unconfigured", error: "SLACK_APPROVAL_WEBHOOK_URL not configured." };
    }
    if (isOutreachDryRun(ctx.dryRun)) {
      return {
        ok: true,
        status: "dry_run",
        dryRun: true,
        providerId: `dry_run_slack_${crypto.randomUUID().slice(0, 12)}`,
      };
    }

    const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
    const approveUrl = `${baseUrl}/api/approvals/action?token=${encodeURIComponent(
      createApprovalToken(draft.draftId, "approve", "slack_adapter")
    )}`;
    const doFetch = ctx.fetchImpl || fetch;
    const res = await doFetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `${draft.body}\n<${approveUrl}|Approve>`,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      return { ok: false, status: "failed", code: "provider_error", error: `Slack HTTP ${res.status}` };
    }
    return { ok: true, status: "sent", dryRun: false, providerId: `slack_${Date.now()}` };
  },
};

const ADAPTER_REGISTRY: Record<string, MessagingAdapter> = {
  email: emailAdapter,
  sms: smsAdapter,
  whatsapp: whatsappAdapter,
  telegram: telegramAdapter,
  linkedin: linkedinAdapter,
  slack: slackAdapter,
};

export function getMessagingAdapter(channel: string): MessagingAdapter | null {
  return ADAPTER_REGISTRY[channel.toLowerCase()] || null;
}

// ---------------------------------------------------------------- Approval-Enforcing Dispatcher

export type DispatchDraftResult =
  | {
      ok: true;
      status: string;
      dryRun: boolean;
      channel: string;
      messageId: string | null;
      providerId: string | null;
      mailboxId?: string | null;
      fromAddress?: string | null;
    }
  | {
      ok: false;
      blocked?: boolean;
      deferred?: boolean;
      scheduledFor?: string;
      code: string;
      error: string;
    };

/**
 * Code-level mandatory Approval Gate dispatcher:
 * Refuses to dispatch any draft unless `assertDraftApprovedForSend()` confirms
 * status is `approved`/`edited`/`scheduled` with non-null `reviewer_id` + `reviewed_at`.
 * Also enforces global suppression_list, consent, Never-Say rules, recipient send window,
 * daily channel caps, and dedicated sending domain rotation.
 */
export async function dispatchApprovedDraft(input: {
  draftId: string;
  dryRun?: boolean;
  skipEnrollmentAdvance?: boolean;
  now?: Date;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<DispatchDraftResult> {
  const sb = input.sb || supabaseAdmin();
  const now = input.now || new Date();

  let draft: DraftRecord;
  let finalBody: string;
  try {
    const approved = await assertDraftApprovedForSend(input.draftId, sb);
    draft = approved.draft;
    finalBody = approved.finalBody;
  } catch (err) {
    return {
      ok: false,
      blocked: true,
      code: "approval_required",
      error: err instanceof Error ? err.message : "Human approval is required before sending.",
    };
  }

  const adapter = getMessagingAdapter(draft.channel);
  if (!adapter) {
    return {
      ok: false,
      blocked: true,
      code: "unsupported_channel",
      error: `Channel "${draft.channel}" does not have a messaging adapter.`,
    };
  }

  const purpose: OutboundPurpose = draft.purpose || "transactional";
  let recipientTimezone = "Africa/Accra";
  let telegramChatId: string | null = null;
  let leadPhone: string | null = null;
  let leadEmail: string | null = null;

  if (draft.lead_id) {
    const { data: lead } = await sb
      .from("leads")
      .select("id,phone,email,opted_out,marketing_consent,consent_status,timezone,telegram_chat_id")
      .eq("id", draft.lead_id)
      .maybeSingle();

    if (lead) {
      leadPhone = lead.phone ? String(lead.phone) : null;
      leadEmail = lead.email ? String(lead.email) : null;
      if (lead.timezone) recipientTimezone = String(lead.timezone);
      if (lead.telegram_chat_id) telegramChatId = String(lead.telegram_chat_id);

      const complianceCheck = checkOutboundAllowed(lead as SuppressionLead, purpose);
      if (!complianceCheck.allowed) {
        await sb
          .from("drafts")
          .update({ send_error: complianceCheck.reason })
          .eq("id", draft.id);
        await recordAudit(
          {
            actorEmail: draft.reviewer_id || "system:dispatcher",
            actorType: "system",
            action: "draft_send_blocked",
            entityType: "draft",
            entityId: draft.id,
            summary: `Blocked dispatch (${complianceCheck.code}): ${complianceCheck.reason}`,
          },
          sb
        );
        return {
          ok: false,
          blocked: true,
          code: complianceCheck.code,
          error: complianceCheck.reason,
        };
      }
    }
  }

  // Enforce global suppression_list
  const recipient = draft.recipient_address || null;
  const suppCheck = await isAddressSuppressed({
    phone: recipient && !recipient.includes("@") ? recipient : leadPhone,
    email: recipient && recipient.includes("@") ? recipient : leadEmail,
    channel: draft.channel === "email" ? "email" : draft.channel === "sms" ? "sms" : draft.channel === "whatsapp" ? "whatsapp" : draft.channel === "telegram" ? "telegram" : "all",
    sb,
  });

  if (suppCheck.suppressed) {
    const reason = `Blocked: recipient is on global suppression list (${suppCheck.reason || "suppressed"}).`;
    await sb.from("drafts").update({ send_error: reason }).eq("id", draft.id);
    await recordAudit(
      {
        actorEmail: draft.reviewer_id || "system:dispatcher",
        actorType: "system",
        action: "draft_send_blocked",
        entityType: "draft",
        entityId: draft.id,
        summary: reason,
      },
      sb
    );
    return { ok: false, blocked: true, code: "suppressed", error: reason };
  }

  // Re-verify Knowledge Base Never-Say rules at dispatch time
  let kbEntries: KnowledgeEntry[] = [];
  try {
    kbEntries = await listLatestKnowledgeEntries({ approvedOnly: true, sb });
  } catch {
    kbEntries = [];
  }
  const neverSayFlags = checkNeverSayViolations(finalBody, kbEntries);
  if (neverSayFlags.length > 0) {
    const reason = `Blocked at dispatch by Never-Say rule: ${neverSayFlags[0]}`;
    await sb.from("drafts").update({ send_error: reason, never_say_flags: neverSayFlags }).eq("id", draft.id);
    return { ok: false, blocked: true, code: "never_say_violation", error: reason };
  }

  // Enforce send window (07:00-20:00 recipient timezone) except instant manual LinkedIn/Slack exports
  if (draft.channel !== "linkedin") {
    if (!isWithinSendWindow(now, { timezone: recipientTimezone })) {
      const nextTime = nextAllowedSendTime(now, { timezone: recipientTimezone });
      await sb
        .from("drafts")
        .update({
          status: "scheduled",
          scheduled_for: nextTime.toISOString(),
          send_error: `Deferred outside send window (${recipientTimezone})`,
        })
        .eq("id", draft.id);
      return {
        ok: false,
        deferred: true,
        scheduledFor: nextTime.toISOString(),
        code: "outside_send_window",
        error: `Deferred until ${nextTime.toISOString()} (${recipientTimezone} send window 07:00-20:00).`,
      };
    }

    // Enforce channel daily cap
    const capCheck = await checkChannelDailyCap({ channel: draft.channel, now, sb });
    if (!capCheck.allowed) {
      const nextDay = nextAllowedSendTime(new Date(now.getTime() + 14 * 3_600_000), { timezone: recipientTimezone });
      await sb
        .from("drafts")
        .update({
          status: "scheduled",
          scheduled_for: nextDay.toISOString(),
          send_error: `Channel daily cap (${capCheck.used}/${capCheck.cap}) reached`,
        })
        .eq("id", draft.id);
      return {
        ok: false,
        deferred: true,
        scheduledFor: nextDay.toISOString(),
        code: "daily_cap_reached",
        error: `Daily ${draft.channel} cap (${capCheck.used}/${capCheck.cap}) reached; scheduled for next window.`,
      };
    }
  }

  const sendRes = await adapter.send(
    {
      draftId: draft.id,
      leadId: draft.lead_id,
      channel: draft.channel as MessagingChannel,
      recipientAddress: recipient,
      subject: draft.subject,
      body: finalBody,
      purpose,
      reviewerId: draft.reviewer_id!,
      reviewedAt: draft.reviewed_at!,
      mailboxId: draft.mailbox_id || null,
      spamScore: draft.spam_score || 0,
      telegramChatId,
    },
    { dryRun: input.dryRun, now, sb, fetchImpl: input.fetchImpl }
  );

  if (!sendRes.ok) {
    if (sendRes.code === "daily_cap_reached") {
      const nextDay = nextAllowedSendTime(new Date(now.getTime() + 14 * 3_600_000), { timezone: recipientTimezone });
      await sb
        .from("drafts")
        .update({
          status: "scheduled",
          scheduled_for: nextDay.toISOString(),
          send_error: sendRes.error || "Mailbox daily cap reached",
        })
        .eq("id", draft.id);
      return {
        ok: false,
        deferred: true,
        scheduledFor: nextDay.toISOString(),
        code: "daily_cap_reached",
        error: sendRes.error || "Mailbox daily cap reached.",
      };
    }

    await sb
      .from("drafts")
      .update({ send_error: sendRes.error || "Delivery failed" })
      .eq("id", draft.id);
    return {
      ok: false,
      blocked: sendRes.code === "main_domain_blocked",
      code: sendRes.code || "send_failed",
      error: sendRes.error || "Failed to send approved draft.",
    };
  }

  await sb
    .from("drafts")
    .update({
      status: "sent",
      sent_at: now.toISOString(),
      mailbox_id: sendRes.mailboxId || draft.mailbox_id || null,
      send_error: null,
    })
    .eq("id", draft.id);

  if (
    !input.skipEnrollmentAdvance &&
    draft.sequence_enrollment_id &&
    typeof draft.sequence_step_order === "number"
  ) {
    try {
      const { data: enr } = await sb
        .from("sequence_enrollments")
        .select("id,sequence_id,enrolled_at,step,status")
        .eq("id", draft.sequence_enrollment_id)
        .maybeSingle();
      if (enr && enr.status === "active") {
        const { advanceEnrollmentAfterStep } = await import("../../lib/sequences");
        await advanceEnrollmentAfterStep(
          {
            id: String(enr.id),
            sequence_id: String(enr.sequence_id),
            enrolled_at: String(enr.enrolled_at),
            step: Number(enr.step || 0),
          },
          draft.sequence_step_order,
          now,
          sb
        );
      }
    } catch {
      // non-fatal enrollment sync
    }
  }

  await recordAudit(
    {
      actorEmail: draft.reviewer_id || "system:dispatcher",
      actorType: "system",
      action: "draft_sent",
      entityType: "draft",
      entityId: draft.id,
      summary: `${sendRes.dryRun ? "[DRY RUN] " : ""}Dispatched approved ${draft.channel} draft (approved by ${draft.reviewer_id})`,
      meta: {
        channel: draft.channel,
        lead_id: draft.lead_id,
        message_id: sendRes.messageId || null,
        mailbox_id: sendRes.mailboxId || null,
        dry_run: Boolean(sendRes.dryRun),
      },
    },
    sb
  );

  await emitEvent(
    {
      eventName: "message.sent",
      entityType: "draft",
      entityId: draft.id,
      payload: {
        channel: draft.channel,
        lead_id: draft.lead_id,
        message_id: sendRes.messageId || null,
        reviewer_id: draft.reviewer_id,
      },
      actorType: "system",
      actorId: draft.reviewer_id || undefined,
    },
    { sb }
  );

  logger.info("outreach.draft_dispatched", {
    draft_id: draft.id,
    channel: draft.channel,
    dry_run: Boolean(sendRes.dryRun),
    status: sendRes.status,
  });

  return {
    ok: true,
    status: sendRes.status,
    dryRun: Boolean(sendRes.dryRun),
    channel: draft.channel,
    messageId: sendRes.messageId || null,
    providerId: sendRes.providerId || null,
    mailboxId: sendRes.mailboxId || null,
    fromAddress: sendRes.fromAddress || null,
  };
}

/** Dispatches all due approved/edited/scheduled drafts in the approval queue. */
export async function sendApprovedDraftsQueue(opts: {
  limit?: number;
  dryRun?: boolean;
  now?: Date;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
} = {}): Promise<{
  processed: number;
  sent: number;
  deferred: number;
  blocked: number;
  failed: number;
}> {
  const sb = opts.sb || supabaseAdmin();
  const now = opts.now || new Date();
  const maxBatch = Math.max(1, Math.min(100, opts.limit || 25));

  const { data: candidates } = await sb
    .from("drafts")
    .select("id,status,scheduled_for")
    .in("status", ["approved", "edited", "scheduled"])
    .not("reviewer_id", "is", null)
    .not("reviewed_at", "is", null)
    .order("reviewed_at", { ascending: true })
    .limit(maxBatch);

  const summary = { processed: 0, sent: 0, deferred: 0, blocked: 0, failed: 0 };
  for (const row of candidates || []) {
    if (row.scheduled_for && new Date(String(row.scheduled_for)).getTime() > now.getTime()) {
      continue;
    }
    summary.processed++;
    const res = await dispatchApprovedDraft({
      draftId: String(row.id),
      dryRun: opts.dryRun,
      now,
      sb,
      fetchImpl: opts.fetchImpl,
    });
    if (res.ok) summary.sent++;
    else if (res.deferred) summary.deferred++;
    else if (res.blocked) summary.blocked++;
    else summary.failed++;
  }

  return summary;
}
