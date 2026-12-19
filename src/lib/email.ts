import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { supabaseAdmin } from "./supabase/admin";
import { checkOutboundAllowed, type OutboundPurpose, type SuppressionLead } from "./compliance";
import { logger } from "./logger";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "./sanitize";
import { haltLeadEnrollments } from "./sequences";
import { addToSuppressionList } from "../modules/compliance/suppression";

const RESEND_API_URL = "https://api.resend.com/emails";
const DEFAULT_GENERAL_FROM = "hello@thehoneypalaceafrica.com";
const DEFAULT_B2B_FROM = "purchases@thehoneypalaceafrica.com";

export type EmailStatus = "queued" | "dry_run" | "sent" | "delivered" | "failed" | "rejected" | "suppressed";

export type LeadEmailRecord = SuppressionLead & {
  id: string;
  name?: string | null;
  email?: string | null;
  track?: string | null;
  stage?: string | null;
};

export type SendEmailResult =
  | {
      ok: true;
      dryRun: boolean;
      status: EmailStatus;
      from: string;
      messageId: string | null;
      providerId: string | null;
      unsubscribeUrl: string;
    }
  | {
      ok: false;
      blocked?: boolean;
      code?: string;
      error: string;
      messageId?: string | null;
    };

export function isEmailDryRun(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  const raw = (process.env.EMAIL_DRY_RUN || "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

/**
 * Selects the verified sender address based on lead track:
 * - horeca / manufacturer -> purchases@thehoneypalaceafrica.com (or EMAIL_FROM_B2B)
 * - general (b2c / csr_beekeeping / unknown) -> hello@thehoneypalaceafrica.com (or EMAIL_FROM)
 */
export function getEmailFromAddress(track?: string | null): string {
  const t = (track || "").trim().toLowerCase();
  if (t === "horeca" || t === "manufacturer") {
    return (process.env.EMAIL_FROM_B2B || DEFAULT_B2B_FROM).trim();
  }
  return (process.env.EMAIL_FROM || DEFAULT_GENERAL_FROM).trim();
}

export function formatEmailFromHeader(track?: string | null): string {
  const addr = getEmailFromAddress(track);
  if (addr.includes("<")) return addr;
  return `The Honey Palace Africa <${addr}>`;
}

// ---------------------------------------------------------------- signed unsubscribe tokens
function getUnsubscribeSecret(): string {
  const secret =
    process.env.EMAIL_UNSUBSCRIBE_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.RESEND_API_KEY?.trim();
  if (!secret) {
    throw new Error("EMAIL_UNSUBSCRIBE_SECRET is missing");
  }
  return secret;
}

const TokenPayloadSchema = z.object({
  lid: z.string().uuid(),
  em: z.string().email(),
  iat: z.number().int().positive(),
});

export function createUnsubscribeToken(leadId: string, email: string, secretOverride?: string): string {
  const safeEmail = sanitizeEmailAddress(email);
  if (!safeEmail) throw new Error("Invalid email for unsubscribe token");
  const secret = secretOverride || getUnsubscribeSecret();
  const payload = Buffer.from(
    JSON.stringify({ lid: leadId, em: safeEmail, iat: Math.floor(Date.now() / 1000) }),
    "utf8"
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyUnsubscribeToken(
  token: string,
  secretOverride?: string
): { leadId: string; email: string } | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  let secret: string;
  try {
    secret = secretOverride || getUnsubscribeSecret();
  } catch {
    return null;
  }

  const expectedSig = createHmac("sha256", secret).update(payloadB64).digest("base64url");
  const providedBuf = Buffer.from(sigB64, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const raw = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    const parsed = TokenPayloadSchema.safeParse(raw);
    if (!parsed.success) return null;
    return { leadId: parsed.data.lid, email: parsed.data.em.toLowerCase() };
  } catch {
    return null;
  }
}

export function buildUnsubscribeUrl(leadId: string, email: string, secretOverride?: string): string {
  const token = createUnsubscribeToken(leadId, email, secretOverride);
  const base = (
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.STOREFRONT_ORIGIN ||
    "https://thehoneypalaceafrica.com"
  ).replace(/\/+$/, "");
  return `${base}/unsubscribe/${encodeURIComponent(token)}`;
}

// ---------------------------------------------------------------- branded gold/deep-brown templates
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderBrandedEmail(input: {
  subject: string;
  body: string;
  recipientName?: string | null;
  unsubscribeUrl: string;
  track?: string | null;
}): { subject: string; html: string; text: string } {
  const safeSubject = sanitizeSingleLine(input.subject, 200) || "The Honey Palace Africa";
  const safeBody = sanitizeText(input.body, 3000);
  const safeUnsubUrl = input.unsubscribeUrl;
  const senderAddress = getEmailFromAddress(input.track);

  const paragraphsHtml = safeBody
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `<p style="margin:0 0 14px;color:#2a2106;font-size:15px;line-height:1.65;">${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`
    )
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(safeSubject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#fbf7ef;font-family:'Poppins',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2a2106;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#fbf7ef;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background-color:#ffffff;border:1px solid #eadfc4;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#3b2a05;padding:24px 28px;border-bottom:4px solid #b8860b;">
              <div style="color:#f5e9c8;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;margin-bottom:6px;">
                The Home Of Quality Honey
              </div>
              <div style="color:#ffffff;font-size:21px;font-weight:800;letter-spacing:-0.01em;">
                The Honey Palace Africa
              </div>
              <div style="color:#eadfc4;font-size:12px;margin-top:4px;">
                100% Pure, Raw Ghanaian Honey &middot; Ghana FDA, GSA &amp; Halal Certified
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 20px;">
              ${paragraphsHtml}
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:20px;">
                <tr>
                  <td style="background-color:#b8860b;border-radius:10px;">
                    <a href="https://wa.me/233502606270" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:11px 20px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">
                      Chat on WhatsApp (+233 50 260 6270)
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background-color:#fbf7ef;border-top:1px solid #eadfc4;padding:18px 28px;font-size:12px;line-height:1.6;color:#7a6a45;">
              <div style="font-weight:700;color:#3b2a05;margin-bottom:4px;">The Honey Palace Africa Ltd</div>
              <div>GreenField Estate, Amrahia, Accra, Ghana &middot; <a href="https://thehoneypalaceafrica.com" style="color:#8a6508;text-decoration:underline;">thehoneypalaceafrica.com</a></div>
              <div>Email: ${escapeHtml(senderAddress)} &middot; WhatsApp: +233 50 260 6270</div>
              <div style="margin-top:10px;padding-top:10px;border-top:1px solid #eadfc4;font-size:11px;">
                Processed in line with the Ghana Data Protection Act, 2012 (Act 843).
                <a href="${escapeHtml(safeUnsubUrl)}" style="color:#3b2a05;font-weight:700;text-decoration:underline;">Unsubscribe</a>
                to opt out of all future messages immediately.
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    "THE HONEY PALACE AFRICA — The Home Of Quality Honey",
    "100% Pure, Raw Ghanaian Honey | Ghana FDA, GSA & Halal Certified",
    "------------------------------------------------------------",
    "",
    safeBody,
    "",
    "------------------------------------------------------------",
    "The Honey Palace Africa Ltd",
    "GreenField Estate, Amrahia, Accra, Ghana",
    `Email: ${senderAddress} | WhatsApp: +233 50 260 6270`,
    "Web: https://thehoneypalaceafrica.com",
    "",
    `To opt out of future messages, visit: ${safeUnsubUrl}`,
  ].join("\n");

  return { subject: safeSubject, html, text };
}

// ---------------------------------------------------------------- persistence & Resend send
async function recordOutboundEmail(
  sb: SupabaseClient,
  entry: {
    lead: LeadEmailRecord;
    subject: string;
    body: string;
    from: string;
    purpose: OutboundPurpose;
    status: EmailStatus;
    providerId: string | null;
    error: string | null;
    sentAt: string | null;
    author?: string | null;
    dryRun: boolean;
    draftId?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
    mailboxId?: string | null;
    spamScore?: number | null;
  }
): Promise<string | null> {
  const storedBody = `Subject: ${entry.subject}\n\n${entry.body}`;
  const insertRow: Record<string, unknown> = {
    lead_id: entry.lead.id,
    channel: "email",
    direction: "outbound",
    purpose: entry.purpose,
    body: storedBody,
    status: entry.status,
    provider_id: entry.providerId,
    error: entry.error,
    sent_at: entry.sentAt,
  };
  if (entry.draftId) insertRow.draft_id = entry.draftId;
  if (entry.approvedBy) insertRow.approved_by = entry.approvedBy;
  if (entry.approvedAt) insertRow.approved_at = entry.approvedAt;
  if (entry.mailboxId) insertRow.mailbox_id = entry.mailboxId;
  if (typeof entry.spamScore === "number") insertRow.spam_score = entry.spamScore;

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
      ? `${entry.dryRun ? "[DRY RUN] " : ""}Email ${entry.status} (${entry.purpose}) from ${entry.from}: "${entry.subject}"`
      : `Email failed (${entry.purpose}): ${entry.error || "Delivery error"}`,
    meta: {
      channel: "email",
      from: entry.from,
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
 * Send a branded HTML + plain-text email to a lead via Resend (or dry-run mode).
 * Reuses the `messages` table, enforces opt-out suppression & marketing consent,
 * selects track-appropriate sender, and embeds a signed one-click unsubscribe link.
 */
export async function sendEmailToLead(params: {
  leadId: string;
  subject: string;
  body: string;
  purpose?: OutboundPurpose;
  author?: string | null;
  dryRun?: boolean;
  unsubscribeSecret?: string;
  fromOverride?: string | null;
  draftId?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  mailboxId?: string | null;
  spamScore?: number | null;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<SendEmailResult> {
  const sb = params.sb || supabaseAdmin();
  const purpose: OutboundPurpose = params.purpose || "transactional";
  const safeSubject = sanitizeSingleLine(params.subject, 200);
  const safeBody = sanitizeText(params.body, 3000);
  if (!safeSubject || !safeBody) {
    return { ok: false, blocked: true, code: "empty_content", error: "Email subject and body are required." };
  }

  const { data: lead, error: leadErr } = await sb
    .from("leads")
    .select("id,name,email,track,stage,opted_out,marketing_consent,consent_status")
    .eq("id", params.leadId)
    .maybeSingle();

  if (leadErr || !lead) {
    return { ok: false, blocked: true, code: "not_found", error: "Lead not found." };
  }

  const outbound = checkOutboundAllowed(lead as LeadEmailRecord, purpose);
  if (!outbound.allowed) {
    logger.warn("email.blocked", { lead_id: params.leadId, purpose, code: outbound.code });
    return { ok: false, blocked: true, code: outbound.code, error: outbound.reason };
  }

  const safeEmail = sanitizeEmailAddress(lead.email);
  if (!safeEmail) {
    return { ok: false, blocked: true, code: "missing_email", error: "Lead does not have a valid email address." };
  }

  const dryRun = isEmailDryRun(params.dryRun);
  const overrideAddr = params.fromOverride ? sanitizeEmailAddress(params.fromOverride) : null;
  const fromAddress = overrideAddr || getEmailFromAddress(lead.track);
  const fromHeader = overrideAddr ? `The Honey Palace Africa <${overrideAddr}>` : formatEmailFromHeader(lead.track);
  const unsubscribeUrl = buildUnsubscribeUrl(
    String(lead.id),
    safeEmail,
    params.unsubscribeSecret || (dryRun ? "dry-run-local-secret" : undefined)
  );
  const rendered = renderBrandedEmail({
    subject: safeSubject,
    body: safeBody,
    recipientName: lead.name,
    unsubscribeUrl,
    track: lead.track,
  });

  const nowIso = new Date().toISOString();

  if (dryRun) {
    const providerId = `dry_run_email_${crypto.randomUUID().slice(0, 12)}`;
    const messageId = await recordOutboundEmail(sb, {
      lead: lead as LeadEmailRecord,
      subject: rendered.subject,
      body: safeBody,
      from: fromAddress,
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
      mailboxId: params.mailboxId,
      spamScore: params.spamScore,
    });
    logger.info("email.dry_run", {
      lead_id: params.leadId,
      message_id: messageId,
      provider_id: providerId,
      from: fromAddress,
      purpose,
      chars: safeBody.length,
    });
    return {
      ok: true,
      dryRun: true,
      status: "dry_run",
      from: fromAddress,
      messageId,
      providerId,
      unsubscribeUrl,
    };
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    const messageId = await recordOutboundEmail(sb, {
      lead: lead as LeadEmailRecord,
      subject: rendered.subject,
      body: safeBody,
      from: fromAddress,
      purpose,
      status: "failed",
      providerId: null,
      error: "RESEND_API_KEY is missing",
      sentAt: null,
      author: params.author,
      dryRun: false,
      draftId: params.draftId,
      approvedBy: params.approvedBy,
      approvedAt: params.approvedAt,
      mailboxId: params.mailboxId,
      spamScore: params.spamScore,
    });
    logger.error("email.unconfigured", new Error("RESEND_API_KEY is missing"), { lead_id: params.leadId });
    return { ok: false, code: "unconfigured", error: "RESEND_API_KEY is not configured.", messageId };
  }

  const doFetch = params.fetchImpl || fetch;
  try {
    const res = await doFetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromHeader,
        to: [safeEmail],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    let json: { id?: string; message?: string; name?: string } = {};
    try {
      json = (await res.json()) as { id?: string; message?: string; name?: string };
    } catch {
      json = {};
    }

    const providerId = typeof json.id === "string" ? json.id : null;
    if (!res.ok || !providerId) {
      const errMsg = json.message || `Resend HTTP ${res.status}`;
      const messageId = await recordOutboundEmail(sb, {
        lead: lead as LeadEmailRecord,
        subject: rendered.subject,
        body: safeBody,
        from: fromAddress,
        purpose,
        status: "failed",
        providerId,
        error: errMsg,
        sentAt: null,
        author: params.author,
        dryRun: false,
        draftId: params.draftId,
        approvedBy: params.approvedBy,
        approvedAt: params.approvedAt,
        mailboxId: params.mailboxId,
        spamScore: params.spamScore,
      });
      logger.error("email.send_failed", new Error(errMsg), { lead_id: params.leadId, message_id: messageId });
      return { ok: false, code: "provider_error", error: errMsg, messageId };
    }

    const messageId = await recordOutboundEmail(sb, {
      lead: lead as LeadEmailRecord,
      subject: rendered.subject,
      body: safeBody,
      from: fromAddress,
      purpose,
      status: "sent",
      providerId,
      error: null,
      sentAt: nowIso,
      author: params.author,
      dryRun: false,
      draftId: params.draftId,
      approvedBy: params.approvedBy,
      approvedAt: params.approvedAt,
      mailboxId: params.mailboxId,
      spamScore: params.spamScore,
    });
    logger.info("email.sent", {
      lead_id: params.leadId,
      message_id: messageId,
      provider_id: providerId,
      from: fromAddress,
      purpose,
    });
    return {
      ok: true,
      dryRun: false,
      status: "sent",
      from: fromAddress,
      messageId,
      providerId,
      unsubscribeUrl,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Resend network error";
    const messageId = await recordOutboundEmail(sb, {
      lead: lead as LeadEmailRecord,
      subject: rendered.subject,
      body: safeBody,
      from: fromAddress,
      purpose,
      status: "failed",
      providerId: null,
      error: errMsg,
      sentAt: null,
      author: params.author,
      dryRun: false,
      draftId: params.draftId,
      approvedBy: params.approvedBy,
      approvedAt: params.approvedAt,
      mailboxId: params.mailboxId,
      spamScore: params.spamScore,
    });
    logger.error("email.send_failed", err, { lead_id: params.leadId, message_id: messageId });
    return { ok: false, code: "provider_error", error: errMsg, messageId };
  }
}

/**
 * Marks a lead opted out via signed unsubscribe token or bounce/complaint webhook.
 * Idempotent and safe to call repeatedly.
 */
export async function optOutLeadById(
  leadId: string,
  reason: string,
  source: string,
  clientOverride?: SupabaseClient
): Promise<boolean> {
  const sb = clientOverride || supabaseAdmin();
  const { data: lead } = await sb.from("leads").select("id,opted_out,phone,email").eq("id", leadId).maybeSingle();
  if (!lead) return false;

  const nowIso = new Date().toISOString();
  await sb
    .from("leads")
    .update({
      opted_out: true,
      opted_out_at: nowIso,
      opted_out_reason: sanitizeSingleLine(reason, 300),
      marketing_consent: false,
      consent_status: "declined",
      next_followup_at: null,
    })
    .eq("id", leadId);

  if (lead.phone) await addToSuppressionList({ address: String(lead.phone), reason: "unsubscribed", source, sb });
  if (lead.email) await addToSuppressionList({ address: String(lead.email), reason: "unsubscribed", source, sb });

  if (!lead.opted_out) {
    await sb.from("lead_activities").insert({
      lead_id: leadId,
      kind: "opt_out",
      body: `${sanitizeSingleLine(reason, 300)}. All outbound messaging suppressed.`,
      meta: { source },
    });
  }
  await haltLeadEnrollments(leadId, reason, sb).catch(() => {});
  return true;
}
