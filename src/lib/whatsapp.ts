import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { supabaseAdmin } from "./supabase/admin";
import { normalisePhone, scoreLead, upsertLead } from "./leads";
import { draftFollowUp } from "./gemini";
import { checkOutboundAllowed, isStopKeyword, type OutboundPurpose, type SuppressionLead } from "./compliance";
import { haltLeadEnrollments, pauseLeadEnrollments } from "./sequences";
import { logger } from "./logger";
import { sanitizeSingleLine, sanitizeText } from "./sanitize";
import { classifyReplyDeterministic } from "../modules/outreach/replies";

const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
const GRAPH_API_VERSION = "v21.0";
export const MAX_WHATSAPP_BODY_LENGTH = 1000;
export const CONSENT_NOTICE_WHATSAPP =
  "Inbound WhatsApp conversation initiated by customer with The Honey Palace Africa Ltd (Act 843). Reply STOP or UNSUBSCRIBE at any time to opt out.";

export type WhatsAppStatus = "queued" | "dry_run" | "sent" | "delivered" | "failed" | "rejected" | "suppressed";

export function isWhatsAppEnabled(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  const raw = (process.env.WHATSAPP_ENABLED || "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

export function isWhatsAppDryRun(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  const raw = (process.env.WHATSAPP_DRY_RUN || "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

export function getDefaultWhatsAppTemplate(): string {
  const raw = (process.env.WHATSAPP_DEFAULT_TEMPLATE || "honey_palace_followup").trim();
  const clean = raw.replace(/[^a-zA-Z0-9_]/g, "").slice(0, 128);
  return clean || "honey_palace_followup";
}

/** True when the lead sent an inbound WhatsApp message within the last 24 hours. */
export function isWithinWhatsApp24hWindow(lastInboundAt?: string | null, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  const ts = new Date(lastInboundAt).getTime();
  if (!Number.isFinite(ts)) return false;
  const diff = now.getTime() - ts;
  return diff >= 0 && diff <= WINDOW_24H_MS;
}

/** Verifies Meta WhatsApp webhook GET subscription challenge. */
export function verifyWhatsAppChallenge(searchParams: URLSearchParams, tokenOverride?: string): string | null {
  const expected = (tokenOverride ?? process.env.WHATSAPP_VERIFY_TOKEN ?? "").trim();
  if (!expected) return null;

  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token") || "";
  const challenge = searchParams.get("hub.challenge") || "";
  if (mode !== "subscribe" || !challenge || token.length !== expected.length) return null;

  const valid = timingSafeEqual(Buffer.from(token, "utf8"), Buffer.from(expected, "utf8"));
  return valid ? challenge : null;
}

/** Verifies Meta X-Hub-Signature-256 HMAC-SHA256 header against WHATSAPP_APP_SECRET. */
export function verifyWhatsAppSignature(
  rawBody: string,
  signatureHeader: string | null,
  secretOverride?: string
): boolean {
  const secret = (secretOverride ?? process.env.WHATSAPP_APP_SECRET ?? "").trim();
  if (!secret || !signatureHeader) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith("sha256=")) return false;
  const providedHex = trimmed.slice(7);
  const expectedHex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(providedHex, "utf8");
  const b = Buffer.from(expectedHex, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- webhook parsing & processing
const InboundMessageSchema = z.object({
  id: z.string().min(1).max(200),
  from: z.string().min(6).max(40),
  timestamp: z.string().optional(),
  type: z.string().default("text"),
  text: z.object({ body: z.string().max(4000) }).optional(),
  button: z.object({ text: z.string().max(500) }).optional(),
  image: z.object({ caption: z.string().max(1000).optional() }).optional(),
  document: z.object({ caption: z.string().max(1000).optional() }).optional(),
  interactive: z
    .object({
      button_reply: z.object({ title: z.string().max(500) }).optional(),
      list_reply: z.object({ title: z.string().max(500) }).optional(),
    })
    .optional(),
});

const StatusUpdateSchema = z.object({
  id: z.string().min(1).max(200),
  status: z.string().min(1).max(40),
  errors: z.array(z.object({ title: z.string().optional(), message: z.string().optional() })).optional(),
});

const WebhookSchema = z.object({
  object: z.string().optional(),
  entry: z
    .array(
      z.object({
        changes: z
          .array(
            z.object({
              field: z.string().optional(),
              value: z
                .object({
                  contacts: z
                    .array(
                      z.object({
                        wa_id: z.string().optional(),
                        profile: z.object({ name: z.string().max(200).optional() }).optional(),
                      })
                    )
                    .optional(),
                  messages: z.array(InboundMessageSchema).optional(),
                  statuses: z.array(StatusUpdateSchema).optional(),
                })
                .optional(),
            })
          )
          .optional(),
      })
    )
    .default([]),
});

function extractInboundText(msg: z.infer<typeof InboundMessageSchema>): string {
  const candidate =
    msg.text?.body ||
    msg.button?.text ||
    msg.interactive?.button_reply?.title ||
    msg.interactive?.list_reply?.title ||
    msg.image?.caption ||
    msg.document?.caption ||
    `[${sanitizeSingleLine(msg.type, 30) || "media"} message]`;
  return sanitizeText(candidate, 2000) || "[message]";
}

function normaliseWhatsAppDeliveryStatus(raw: string): WhatsAppStatus {
  const s = raw.trim().toLowerCase();
  if (s === "delivered" || s === "read") return "delivered";
  if (s === "sent") return "sent";
  if (s === "failed") return "failed";
  return "sent";
}

export type WebhookProcessResult = {
  ok: boolean;
  processed: number;
  created: number;
  updated: number;
  statuses: number;
  optedOut: number;
  leadIds: string[];
};

/**
 * Processes an authenticated WhatsApp Business Cloud API webhook payload:
 * - Updates outbound message delivery statuses
 * - Matches inbound sender by normalised phone (or creates a lead with source "whatsapp")
 * - Stores inbound message in `messages` + `lead_activities`, updates `last_contacted_at` / `last_inbound_at` / `unread_inbound_count`
 * - Pauses active nurture sequences
 * - Triggers AI re-scoring + generates an AI-suggested reply draft on the lead record
 */
export async function processWhatsAppWebhook(
  rawPayload: unknown,
  opts: { requestId?: string; sb?: SupabaseClient } = {}
): Promise<WebhookProcessResult> {
  const parsed = WebhookSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new Error("Invalid WhatsApp webhook payload");
  }

  const sb = opts.sb || supabaseAdmin();
  const result: WebhookProcessResult = {
    ok: true,
    processed: 0,
    created: 0,
    updated: 0,
    statuses: 0,
    optedOut: 0,
    leadIds: [],
  };

  for (const entry of parsed.data.entry) {
    for (const change of entry.changes || []) {
      const value = change.value;
      if (!value) continue;

      // 1. Handle outbound delivery status updates
      for (const st of value.statuses || []) {
        const mapped = normaliseWhatsAppDeliveryStatus(st.status);
        const errMsg = st.errors?.[0]?.title || st.errors?.[0]?.message || null;
        const { data: existingMsg } = await sb
          .from("messages")
          .select("id,lead_id,status")
          .eq("provider_id", st.id)
          .maybeSingle();
        if (existingMsg) {
          await sb
            .from("messages")
            .update({
              status: mapped,
              error: mapped === "failed" ? sanitizeSingleLine(errMsg || "WhatsApp delivery failed", 300) : null,
            })
            .eq("id", existingMsg.id);
          result.statuses++;
        }
      }

      // Build wa_id -> profile name map
      const contactNames = new Map<string, string>();
      for (const c of value.contacts || []) {
        const norm = normalisePhone(c.wa_id);
        const name = sanitizeSingleLine(c.profile?.name, 200);
        if (norm && name) contactNames.set(norm, name);
      }

      // 2. Handle inbound WhatsApp messages
      for (const msg of value.messages || []) {
        const phone = normalisePhone(msg.from);
        if (!phone) continue;

        // Deduplicate retries from Meta using wamid provider_id
        const { data: dupMsg } = await sb
          .from("messages")
          .select("id")
          .eq("provider_id", msg.id)
          .maybeSingle();
        if (dupMsg) continue;

        const text = extractInboundText(msg);
        const msgDate =
          msg.timestamp && /^\d+$/.test(msg.timestamp)
            ? new Date(Number(msg.timestamp) * 1000)
            : new Date();
        const msgIso = Number.isFinite(msgDate.getTime()) ? msgDate.toISOString() : new Date().toISOString();
        const contactName = contactNames.get(phone) || null;
        const stopRequested = isStopKeyword(text);
        const clsRes = classifyReplyDeterministic(text);

        // Match or create lead (defer AI scoring until after storing message/timestamps)
        const { lead: savedLead, isNew } = await upsertLead(
          {
            name: contactName,
            phone,
            source: "whatsapp",
            message: text,
            marketing_consent: stopRequested ? false : undefined,
            consent_status: stopRequested ? "declined" : "unknown",
            consent_source: "whatsapp_inbound",
            consent_text: CONSENT_NOTICE_WHATSAPP,
            consent_at: msgIso,
          },
          { score: false, sb, sequenceAction: "none" }
        );

        const leadId = String(savedLead.id);
        result.processed++;
        if (isNew) result.created++;
        else result.updated++;
        if (!result.leadIds.includes(leadId)) result.leadIds.push(leadId);

        // Store inbound message in `messages` table (unread -> surfaces in /inbox)
        await sb.from("messages").insert({
          lead_id: leadId,
          channel: "whatsapp",
          direction: "inbound",
          purpose: "transactional",
          body: text,
          status: "delivered",
          provider_id: msg.id,
          sent_at: msgIso,
          read_at: stopRequested ? msgIso : null,
          reply_classification: clsRes.classification,
          reply_confidence: clsRes.confidence,
        });

        if (stopRequested) {
          result.optedOut++;
          await haltLeadEnrollments(leadId, "Lead opted out via WhatsApp STOP/UNSUBSCRIBE", sb).catch(() => {});
          logger.info("whatsapp.inbound_opt_out", { lead_id: leadId }, opts.requestId);
          continue;
        }

        // Update last_contacted_at, last_inbound_at, and increment unread_inbound_count
        const prevUnread = Number(savedLead.unread_inbound_count || 0);
        await sb
          .from("leads")
          .update({
            last_contacted_at: msgIso,
            last_inbound_at: msgIso,
            unread_inbound_count: prevUnread + 1,
          })
          .eq("id", leadId);

        // Pause active nurture sequences while staff handles the live reply
        await pauseLeadEnrollments(leadId, "Paused on inbound WhatsApp message", sb).catch(() => {});

        // Trigger AI re-scoring (never fails the webhook)
        let latestLead: Record<string, unknown> = savedLead;
        try {
          latestLead = await scoreLead(leadId, text, sb, { autoEnroll: false });
        } catch (err) {
          logger.warn(
            "whatsapp.rescore_failed",
            { lead_id: leadId, reason: err instanceof Error ? err.message : "score_failed" },
            opts.requestId
          );
        }

        // Generate an AI-suggested reply draft shown on the lead page
        if (!latestLead.opted_out) {
          try {
            const draft = await draftFollowUp({
              lead: {
                name: latestLead.name,
                company: latestLead.company,
                track: latestLead.track,
                stage: latestLead.stage,
                interest: latestLead.interest,
                message: latestLead.message,
                ai_summary: latestLead.ai_summary,
                opted_out: latestLead.opted_out,
                marketing_consent: latestLead.marketing_consent,
                consent_status: latestLead.consent_status,
              },
              channel: "whatsapp",
              goal: "Write a warm, helpful WhatsApp reply answering the customer's latest inbound message.",
              history: `Customer (WhatsApp): ${text}`,
              purpose: "transactional",
            });
            const suggested = sanitizeText(draft.body, MAX_WHATSAPP_BODY_LENGTH);
            if (suggested) {
              await sb
                .from("leads")
                .update({
                  ai_suggested_reply: suggested,
                  ai_suggested_reply_at: new Date().toISOString(),
                })
                .eq("id", leadId);
            }
          } catch (err) {
            logger.warn(
              "whatsapp.suggested_reply_failed",
              { lead_id: leadId, reason: err instanceof Error ? err.message : "draft_failed" },
              opts.requestId
            );
          }
        }

        logger.info("whatsapp.inbound_processed", { lead_id: leadId, isNew }, opts.requestId);
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------- outbound Cloud API sending
export type SendWhatsAppResult =
  | {
      ok: true;
      dryRun: boolean;
      usedTemplate: boolean;
      templateName: string | null;
      status: WhatsAppStatus;
      messageId: string | null;
      providerId: string | null;
    }
  | {
      ok: false;
      blocked?: boolean;
      code?: string;
      error: string;
      messageId?: string | null;
    };

/**
 * Sends a WhatsApp Business Cloud API message to a lead.
 * - Uses free-form `type: "text"` inside the 24-hour customer service window.
 * - Automatically switches to an approved `type: "template"` message when outside the 24-hour window
 *   (or when `templateName` is explicitly provided).
 * - Respects `WHATSAPP_ENABLED`, global opt-out suppression, marketing consent, and `WHATSAPP_DRY_RUN`.
 */
export async function sendWhatsAppToLead(params: {
  leadId: string;
  body: string;
  purpose?: OutboundPurpose;
  templateName?: string | null;
  templateLang?: string;
  author?: string | null;
  dryRun?: boolean;
  allowWhenDisabled?: boolean;
  draftId?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  now?: Date;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<SendWhatsAppResult> {
  if (!params.allowWhenDisabled && !isWhatsAppEnabled()) {
    return {
      ok: false,
      blocked: true,
      code: "disabled",
      error: "WhatsApp Cloud API is disabled (set WHATSAPP_ENABLED=true to enable).",
    };
  }

  const sb = params.sb || supabaseAdmin();
  const purpose: OutboundPurpose = params.purpose || "transactional";
  const safeBody = sanitizeText(params.body, MAX_WHATSAPP_BODY_LENGTH);
  if (!safeBody) {
    return { ok: false, blocked: true, code: "empty_body", error: "WhatsApp message body cannot be empty." };
  }

  const { data: lead, error: leadErr } = await sb
    .from("leads")
    .select("id,phone,stage,opted_out,marketing_consent,consent_status,last_inbound_at")
    .eq("id", params.leadId)
    .maybeSingle();

  if (leadErr || !lead) {
    return { ok: false, blocked: true, code: "not_found", error: "Lead not found." };
  }

  const outbound = checkOutboundAllowed(lead as SuppressionLead, purpose);
  if (!outbound.allowed) {
    logger.warn("whatsapp.blocked", { lead_id: params.leadId, purpose, code: outbound.code });
    return { ok: false, blocked: true, code: outbound.code, error: outbound.reason };
  }

  const phone = normalisePhone(lead.phone);
  if (!phone) {
    return { ok: false, blocked: true, code: "missing_phone", error: "Lead does not have a valid WhatsApp phone number." };
  }

  const now = params.now || new Date();
  const nowIso = now.toISOString();
  const inWindow = isWithinWhatsApp24hWindow(lead.last_inbound_at, now);
  const explicitTemplate = params.templateName?.trim() || null;
  const usedTemplate = Boolean(explicitTemplate) || !inWindow;
  const templateName = usedTemplate ? explicitTemplate || getDefaultWhatsAppTemplate() : null;
  const templateLang = (params.templateLang || "en").trim();

  const dryRun = isWhatsAppDryRun(params.dryRun);

  const finalizeRecords = async (status: WhatsAppStatus, providerId: string | null, errText: string | null) => {
    const insertRow: Record<string, unknown> = {
      lead_id: lead.id,
      channel: "whatsapp",
      direction: "outbound",
      purpose,
      body: safeBody,
      status,
      provider_id: providerId,
      template_name: templateName,
      error: errText,
      sent_at: status === "sent" || status === "dry_run" ? nowIso : null,
    };
    if (params.draftId) insertRow.draft_id = params.draftId;
    if (params.approvedBy) insertRow.approved_by = params.approvedBy;
    if (params.approvedAt) insertRow.approved_at = params.approvedAt;

    const { data: msgRow } = await sb
      .from("messages")
      .insert(insertRow)
      .select("id")
      .single();

    const messageId = msgRow?.id ? String(msgRow.id) : null;
    const succeeded = status === "sent" || status === "dry_run";

    if (succeeded) {
      // Mark unread inbound messages as read and update contact timestamps
      await sb
        .from("messages")
        .update({ read_at: nowIso })
        .eq("lead_id", lead.id)
        .eq("direction", "inbound")
        .is("read_at", null);

      const patch: Record<string, unknown> = {
        last_contacted_at: nowIso,
        next_followup_at: new Date(now.getTime() + 3 * 86400_000).toISOString(),
        unread_inbound_count: 0,
        ai_suggested_reply: null,
      };
      if (lead.stage === "new") patch.stage = "contacted";
      await sb.from("leads").update(patch).eq("id", lead.id);
    }

    await sb.from("lead_activities").insert({
      lead_id: lead.id,
      kind: succeeded ? "message_sent" : "message_failed",
      body: succeeded
        ? `${dryRun ? "[DRY RUN] " : ""}WhatsApp ${usedTemplate ? `template (${templateName})` : "reply"} ${status}: ${safeBody.slice(0, 220)}`
        : `WhatsApp send failed: ${errText || "Provider error"}`,
      meta: {
        channel: "whatsapp",
        purpose,
        status,
        used_template: usedTemplate,
        template_name: templateName,
        message_id: messageId,
        provider_id: providerId,
        dry_run: dryRun,
      },
      author: params.author || null,
    });

    return messageId;
  };

  if (dryRun) {
    const providerId = `dry_run_wa_${crypto.randomUUID().slice(0, 12)}`;
    const messageId = await finalizeRecords("dry_run", providerId, null);
    logger.info("whatsapp.dry_run", {
      lead_id: params.leadId,
      message_id: messageId,
      used_template: usedTemplate,
      template_name: templateName,
    });
    return {
      ok: true,
      dryRun: true,
      usedTemplate,
      templateName,
      status: "dry_run",
      messageId,
      providerId,
    };
  }

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!accessToken || !phoneNumberId) {
    const messageId = await finalizeRecords("failed", null, "WhatsApp Cloud API credentials are missing");
    return { ok: false, code: "unconfigured", error: "WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID is missing.", messageId };
  }

  const payload = usedTemplate
    ? {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLang },
          components: [
            {
              type: "body",
              parameters: [{ type: "text", text: safeBody }],
            },
          ],
        },
      }
    : {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone,
        type: "text",
        text: { preview_url: false, body: safeBody },
      };

  const doFetch = params.fetchImpl || fetch;
  try {
    const res = await doFetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    let json: { messages?: Array<{ id?: string }>; error?: { message?: string } } = {};
    try {
      json = (await res.json()) as { messages?: Array<{ id?: string }>; error?: { message?: string } };
    } catch {
      json = {};
    }

    const providerId = json.messages?.[0]?.id || null;
    if (!res.ok || !providerId) {
      const errMsg = json.error?.message || `WhatsApp Graph API HTTP ${res.status}`;
      const messageId = await finalizeRecords("failed", providerId, errMsg);
      logger.error("whatsapp.send_failed", new Error(errMsg), { lead_id: params.leadId, message_id: messageId });
      return { ok: false, code: "provider_error", error: errMsg, messageId };
    }

    const messageId = await finalizeRecords("sent", providerId, null);
    logger.info("whatsapp.sent", {
      lead_id: params.leadId,
      message_id: messageId,
      provider_id: providerId,
      used_template: usedTemplate,
    });
    return {
      ok: true,
      dryRun: false,
      usedTemplate,
      templateName,
      status: "sent",
      messageId,
      providerId,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "WhatsApp network error";
    const messageId = await finalizeRecords("failed", null, errMsg);
    logger.error("whatsapp.send_failed", err, { lead_id: params.leadId, message_id: messageId });
    return { ok: false, code: "provider_error", error: errMsg, messageId };
  }
}
