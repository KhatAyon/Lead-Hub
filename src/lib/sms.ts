import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "./supabase/admin";
import { normalisePhone } from "./leads";
import { checkOutboundAllowed, type OutboundPurpose, type SuppressionLead } from "./compliance";
import { logger } from "./logger";
import { sanitizeText } from "./sanitize";

const ARKESEL_SEND_URL = "https://sms.arkesel.com/api/v2/sms/send";
export const MARKETING_SMS_CAP_HOURS = 48;
export const DEFAULT_SMS_BATCH_SIZE = 50;
export const MAX_SMS_BATCH_SIZE = 100;
export const MAX_SMS_BODY_LENGTH = 480;

export type SmsStatus = "queued" | "dry_run" | "sent" | "delivered" | "failed" | "rejected" | "suppressed";

export type LeadSmsRecord = SuppressionLead & {
  id: string;
  phone?: string | null;
  stage?: string | null;
};

export type SmsEligibilityResult =
  | { allowed: true; phone: string }
  | {
      allowed: false;
      code: "opted_out" | "marketing_consent_required" | "frequency_cap" | "missing_phone" | "not_found";
      reason: string;
    };

export type SendSmsResult =
  | {
      ok: true;
      dryRun: boolean;
      status: SmsStatus;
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

export type BulkSmsLeadOutcome = {
  leadId: string;
  ok: boolean;
  status: SmsStatus;
  messageId?: string | null;
  providerId?: string | null;
  code?: string;
  error?: string;
};

export type BulkSmsResult = {
  ok: boolean;
  dryRun: boolean;
  total: number;
  sent: number;
  suppressed: number;
  failed: number;
  batches: number;
  results: BulkSmsLeadOutcome[];
};

export function isSmsDryRun(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  const raw = (process.env.SMS_DRY_RUN || "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

export function getArkeselSenderId(override?: string): string {
  const raw = (override || process.env.ARKESEL_SENDER_ID || "HoneyPalace").trim();
  const clean = raw.replace(/[^A-Za-z0-9]/g, "").slice(0, 11);
  return clean || "HoneyPalace";
}

/** Map raw Arkesel delivery webhook statuses into normalised internal message statuses. */
export function normaliseArkeselStatus(raw?: string | null): SmsStatus {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "DELIVERED" || s === "DELIVRD" || s === "SUCCESS") return "delivered";
  if (s === "SENT" || s === "SUBMITTED" || s === "ENROUTE" || s === "ACCEPTED" || s === "QUEUED") return "sent";
  if (s === "REJECTED" || s === "DND" || s === "BLOCKED") return "rejected";
  if (s === "FAILED" || s === "UNDELIVERED" || s === "UNDELIV" || s === "EXPIRED" || s === "NOT_DELIVERED" || s === "ERROR") {
    return "failed";
  }
  return "sent";
}

/**
 * Checks opt-out status, marketing consent, valid phone, and the per-lead
 * 48-hour marketing SMS frequency cap.
 */
export async function checkSmsEligibility(
  lead: LeadSmsRecord | null | undefined,
  purpose: OutboundPurpose,
  sb: SupabaseClient
): Promise<SmsEligibilityResult> {
  if (!lead) {
    return { allowed: false, code: "not_found", reason: "Lead not found." };
  }

  const outbound = checkOutboundAllowed(lead, purpose);
  if (!outbound.allowed) {
    return { allowed: false, code: outbound.code, reason: outbound.reason };
  }

  const phone = normalisePhone(lead.phone);
  if (!phone) {
    return { allowed: false, code: "missing_phone", reason: "Lead does not have a valid Ghana phone number." };
  }

  if (purpose === "marketing") {
    const cutoffIso = new Date(Date.now() - MARKETING_SMS_CAP_HOURS * 60 * 60 * 1000).toISOString();
    const { data: recent, error } = await sb
      .from("messages")
      .select("id,sent_at,status")
      .eq("lead_id", lead.id)
      .eq("channel", "sms")
      .eq("direction", "outbound")
      .eq("purpose", "marketing")
      .in("status", ["queued", "dry_run", "sent", "delivered"])
      .gte("sent_at", cutoffIso)
      .limit(1);

    if (!error && Array.isArray(recent) && recent.length > 0) {
      return {
        allowed: false,
        code: "frequency_cap",
        reason: `Frequency cap reached: max 1 marketing SMS per ${MARKETING_SMS_CAP_HOURS} hours per lead.`,
      };
    }
  }

  return { allowed: true, phone };
}

type ArkeselApiResponse = {
  status?: string;
  code?: string | number;
  message?: string;
  id?: string;
  data?: Array<{ recipient?: string; id?: string; status?: string }> | { id?: string };
};

async function postArkeselBatch(
  recipients: string[],
  body: string,
  opts: { sender: string; apiKey: string; callbackUrl?: string; fetchImpl?: typeof fetch }
): Promise<{
  ok: boolean;
  providerIdsByPhone: Map<string, string>;
  fallbackId: string | null;
  error?: string;
}> {
  const payload: Record<string, unknown> = {
    sender: opts.sender,
    message: body,
    recipients,
  };
  if (opts.callbackUrl) payload.callback_url = opts.callbackUrl;

  const doFetch = opts.fetchImpl || fetch;
  try {
    const res = await doFetch(ARKESEL_SEND_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": opts.apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    let json: ArkeselApiResponse = {};
    try {
      json = (await res.json()) as ArkeselApiResponse;
    } catch {
      json = {};
    }

    const ok =
      res.ok &&
      (json.status === "success" || json.code === "100" || json.code === 100 || json.code === "ok");

    const providerIdsByPhone = new Map<string, string>();
    let fallbackId: string | null = typeof json.id === "string" ? json.id : null;

    if (Array.isArray(json.data)) {
      for (const item of json.data) {
        if (item.id && !fallbackId) fallbackId = item.id;
        const norm = normalisePhone(item.recipient);
        if (norm && item.id) providerIdsByPhone.set(norm, item.id);
      }
    } else if (json.data && typeof json.data === "object" && typeof json.data.id === "string") {
      fallbackId = json.data.id;
    }

    if (!ok) {
      return {
        ok: false,
        providerIdsByPhone,
        fallbackId,
        error: json.message || `Arkesel HTTP ${res.status}`,
      };
    }

    return { ok: true, providerIdsByPhone, fallbackId };
  } catch (err) {
    return {
      ok: false,
      providerIdsByPhone: new Map(),
      fallbackId: null,
      error: err instanceof Error ? err.message : "Arkesel network error",
    };
  }
}

async function recordOutboundSms(
  sb: SupabaseClient,
  entry: {
    lead: LeadSmsRecord;
    body: string;
    purpose: OutboundPurpose;
    status: SmsStatus;
    providerId: string | null;
    error: string | null;
    sentAt: string | null;
    author?: string | null;
    dryRun: boolean;
    draftId?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
  }
): Promise<string | null> {
  const insertRow: Record<string, unknown> = {
    lead_id: entry.lead.id,
    channel: "sms",
    direction: "outbound",
    purpose: entry.purpose,
    body: entry.body,
    status: entry.status,
    provider_id: entry.providerId,
    error: entry.error,
    sent_at: entry.sentAt,
  };
  if (entry.draftId) insertRow.draft_id = entry.draftId;
  if (entry.approvedBy) insertRow.approved_by = entry.approvedBy;
  if (entry.approvedAt) insertRow.approved_at = entry.approvedAt;

  const { data: msgRow } = await sb
    .from("messages")
    .insert(insertRow)
    .select("id")
    .single();

  const messageId = msgRow?.id ? String(msgRow.id) : null;
  const succeeded = entry.status === "sent" || entry.status === "dry_run" || entry.status === "delivered";

  if (succeeded) {
    const patch: Record<string, unknown> = {
      last_contacted_at: entry.sentAt || new Date().toISOString(),
      next_followup_at: new Date(Date.now() + 3 * 86400_000).toISOString(),
    };
    if (entry.lead.stage === "new") patch.stage = "contacted";
    await sb.from("leads").update(patch).eq("id", entry.lead.id);
  }

  await sb.from("lead_activities").insert({
    lead_id: entry.lead.id,
    kind: succeeded ? "message_sent" : "message_failed",
    body: succeeded
      ? `${entry.dryRun ? "[DRY RUN] " : ""}SMS ${entry.status} (${entry.purpose}): ${entry.body.slice(0, 220)}`
      : `SMS failed (${entry.purpose}): ${entry.error || "Delivery error"}`,
    meta: {
      channel: "sms",
      purpose: entry.purpose,
      status: entry.status,
      message_id: messageId,
      provider_id: entry.providerId,
      dry_run: entry.dryRun,
    },
    author: entry.author || null,
  });

  return messageId;
}

/**
 * Send a single SMS to a lead via Arkesel v2 (or log in dry-run mode).
 * Enforces global opt-out suppression, marketing consent, and 48h marketing SMS cap.
 */
export async function sendSmsToLead(params: {
  leadId: string;
  body: string;
  purpose?: OutboundPurpose;
  author?: string | null;
  senderId?: string;
  dryRun?: boolean;
  draftId?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<SendSmsResult> {
  const sb = params.sb || supabaseAdmin();
  const purpose: OutboundPurpose = params.purpose || "transactional";
  const safeBody = sanitizeText(params.body, MAX_SMS_BODY_LENGTH);
  if (!safeBody) {
    return { ok: false, blocked: true, code: "empty_body", error: "SMS body cannot be empty." };
  }

  const { data: lead, error: leadErr } = await sb
    .from("leads")
    .select("id,phone,stage,opted_out,marketing_consent,consent_status")
    .eq("id", params.leadId)
    .maybeSingle();

  if (leadErr || !lead) {
    return { ok: false, blocked: true, code: "not_found", error: "Lead not found." };
  }

  const eligibility = await checkSmsEligibility(lead as LeadSmsRecord, purpose, sb);
  if (!eligibility.allowed) {
    logger.warn("sms.blocked", { lead_id: params.leadId, purpose, code: eligibility.code });
    return { ok: false, blocked: true, code: eligibility.code, error: eligibility.reason };
  }

  const dryRun = isSmsDryRun(params.dryRun);
  const sender = getArkeselSenderId(params.senderId);
  const nowIso = new Date().toISOString();

  if (dryRun) {
    const providerId = `dry_run_${crypto.randomUUID().slice(0, 12)}`;
    const messageId = await recordOutboundSms(sb, {
      lead: lead as LeadSmsRecord,
      body: safeBody,
      purpose,
      status: "dry_run",
      providerId,
      error: null,
      sentAt: nowIso,
      author: params.author,
      dryRun: true,
      draftId: params.draftId,
      approvedBy: params.approvedBy,
      approvedAt: params.approvedAt,
    });
    logger.info("sms.dry_run", {
      lead_id: params.leadId,
      message_id: messageId,
      provider_id: providerId,
      purpose,
      sender,
      chars: safeBody.length,
    });
    return { ok: true, dryRun: true, status: "dry_run", messageId, providerId };
  }

  const apiKey = process.env.ARKESEL_API_KEY?.trim();
  if (!apiKey) {
    const messageId = await recordOutboundSms(sb, {
      lead: lead as LeadSmsRecord,
      body: safeBody,
      purpose,
      status: "failed",
      providerId: null,
      error: "ARKESEL_API_KEY is missing",
      sentAt: null,
      author: params.author,
      dryRun: false,
      draftId: params.draftId,
      approvedBy: params.approvedBy,
      approvedAt: params.approvedAt,
    });
    logger.error("sms.unconfigured", new Error("ARKESEL_API_KEY is missing"), { lead_id: params.leadId });
    return { ok: false, code: "unconfigured", error: "ARKESEL_API_KEY is not configured.", messageId };
  }

  const res = await postArkeselBatch([eligibility.phone], safeBody, {
    sender,
    apiKey,
    callbackUrl: process.env.ARKESEL_CALLBACK_URL?.trim() || undefined,
    fetchImpl: params.fetchImpl,
  });

  const providerId = res.providerIdsByPhone.get(eligibility.phone) || res.fallbackId;
  const status: SmsStatus = res.ok ? "sent" : "failed";
  const messageId = await recordOutboundSms(sb, {
    lead: lead as LeadSmsRecord,
    body: safeBody,
    purpose,
    status,
    providerId,
    error: res.ok ? null : res.error || "SMS send failed",
    sentAt: res.ok ? nowIso : null,
    author: params.author,
    dryRun: false,
    draftId: params.draftId,
    approvedBy: params.approvedBy,
    approvedAt: params.approvedAt,
  });

  if (!res.ok) {
    logger.error("sms.send_failed", new Error(res.error || "SMS send failed"), {
      lead_id: params.leadId,
      message_id: messageId,
    });
    return { ok: false, code: "provider_error", error: res.error || "Failed to send SMS", messageId };
  }

  logger.info("sms.sent", {
    lead_id: params.leadId,
    message_id: messageId,
    provider_id: providerId,
    purpose,
    sender,
  });
  return { ok: true, dryRun: false, status: "sent", messageId, providerId };
}

/**
 * Bulk-send SMS to multiple leads in Arkesel batches (default 50, max 100 per batch).
 * Enforces opt-out suppression, marketing consent, and 48h frequency cap per lead.
 */
export async function sendBulkSms(params: {
  leadIds: string[];
  body: string;
  purpose?: OutboundPurpose;
  batchSize?: number;
  author?: string | null;
  senderId?: string;
  dryRun?: boolean;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<BulkSmsResult> {
  const sb = params.sb || supabaseAdmin();
  const purpose: OutboundPurpose = params.purpose || "marketing";
  const safeBody = sanitizeText(params.body, MAX_SMS_BODY_LENGTH);
  const dryRun = isSmsDryRun(params.dryRun);
  const batchSize = Math.max(1, Math.min(MAX_SMS_BATCH_SIZE, params.batchSize || DEFAULT_SMS_BATCH_SIZE));
  const uniqueIds = Array.from(new Set(params.leadIds.filter(Boolean)));

  if (!safeBody || uniqueIds.length === 0) {
    return { ok: false, dryRun, total: uniqueIds.length, sent: 0, suppressed: 0, failed: 0, batches: 0, results: [] };
  }

  const results: BulkSmsLeadOutcome[] = [];
  const eligible: Array<{ lead: LeadSmsRecord; phone: string }> = [];

  for (const leadId of uniqueIds) {
    const { data: lead } = await sb
      .from("leads")
      .select("id,phone,stage,opted_out,marketing_consent,consent_status")
      .eq("id", leadId)
      .maybeSingle();

    const check = await checkSmsEligibility((lead as LeadSmsRecord) || null, purpose, sb);
    if (!check.allowed) {
      results.push({
        leadId,
        ok: false,
        status: "suppressed",
        code: check.code,
        error: check.reason,
      });
    } else {
      eligible.push({ lead: lead as LeadSmsRecord, phone: check.phone });
    }
  }

  const sender = getArkeselSenderId(params.senderId);
  const apiKey = process.env.ARKESEL_API_KEY?.trim() || "";
  const callbackUrl = process.env.ARKESEL_CALLBACK_URL?.trim() || undefined;
  let batches = 0;

  for (let i = 0; i < eligible.length; i += batchSize) {
    batches++;
    const slice = eligible.slice(i, i + batchSize);
    const nowIso = new Date().toISOString();

    if (dryRun) {
      for (const item of slice) {
        const providerId = `dry_run_${crypto.randomUUID().slice(0, 12)}`;
        const messageId = await recordOutboundSms(sb, {
          lead: item.lead,
          body: safeBody,
          purpose,
          status: "dry_run",
          providerId,
          error: null,
          sentAt: nowIso,
          author: params.author,
          dryRun: true,
        });
        results.push({ leadId: item.lead.id, ok: true, status: "dry_run", messageId, providerId });
      }
      logger.info("sms.bulk_dry_run", { batch: batches, count: slice.length, purpose, sender });
      continue;
    }

    if (!apiKey) {
      for (const item of slice) {
        const messageId = await recordOutboundSms(sb, {
          lead: item.lead,
          body: safeBody,
          purpose,
          status: "failed",
          providerId: null,
          error: "ARKESEL_API_KEY is missing",
          sentAt: null,
          author: params.author,
          dryRun: false,
        });
        results.push({
          leadId: item.lead.id,
          ok: false,
          status: "failed",
          messageId,
          code: "unconfigured",
          error: "ARKESEL_API_KEY is missing",
        });
      }
      continue;
    }

    const batchRes = await postArkeselBatch(
      slice.map((s) => s.phone),
      safeBody,
      { sender, apiKey, callbackUrl, fetchImpl: params.fetchImpl }
    );

    for (const item of slice) {
      const providerId = batchRes.providerIdsByPhone.get(item.phone) || batchRes.fallbackId;
      const status: SmsStatus = batchRes.ok ? "sent" : "failed";
      const messageId = await recordOutboundSms(sb, {
        lead: item.lead,
        body: safeBody,
        purpose,
        status,
        providerId,
        error: batchRes.ok ? null : batchRes.error || "Batch SMS send failed",
        sentAt: batchRes.ok ? nowIso : null,
        author: params.author,
        dryRun: false,
      });
      results.push({
        leadId: item.lead.id,
        ok: batchRes.ok,
        status,
        messageId,
        providerId,
        error: batchRes.ok ? undefined : batchRes.error,
      });
    }

    logger.info("sms.bulk_batch", { batch: batches, count: slice.length, ok: batchRes.ok, purpose });
  }

  const sent = results.filter((r) => r.ok).length;
  const suppressed = results.filter((r) => r.status === "suppressed").length;
  const failed = results.filter((r) => r.status === "failed").length;

  return {
    ok: failed === 0,
    dryRun,
    total: uniqueIds.length,
    sent,
    suppressed,
    failed,
    batches,
    results,
  };
}
