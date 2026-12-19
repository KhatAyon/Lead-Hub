// Ghana Data Protection Act, 2012 (Act 843) compliance helpers:
// consent notices, inbound STOP/UNSUBSCRIBE keyword detection, and global outbound suppression.

export type ConsentStatus = "granted" | "declined" | "unknown";
export type OutboundPurpose = "transactional" | "marketing";

export const CONSENT_NOTICE_FORM =
  "By submitting this form, you agree that The Honey Palace Africa Ltd may contact you about your enquiry via WhatsApp, SMS, phone, or email in line with our Privacy Notice (Ghana Data Protection Act, 2012 — Act 843). Reply STOP or UNSUBSCRIBE at any time to opt out.";

export const CONSENT_NOTICE_HONEYBOT =
  "By sharing your contact details with HoneyBot, you agree that The Honey Palace Africa Ltd may respond to your enquiry via WhatsApp, SMS, or email under Ghana's Data Protection Act (Act 843). Send STOP or UNSUBSCRIBE at any time to opt out.";

export const OPT_OUT_CONFIRMATION_REPLY =
  "You have been unsubscribed and opted out of all messages from The Honey Palace Africa. No further follow-ups will be sent. If you ever wish to hear from us again, please reach out directly on +233 50 260 6270.";

const STOP_KEYWORD_PATTERNS: RegExp[] = [
  /^\s*(stop|unsubscribe|opt[\s-]?out|cancel\s+messages?)\s*[.!?]*\s*$/i,
  /\b(unsubscribe|opt[\s-]?out)\b/i,
  /\bstop\s+(messaging|texting|emailing|contacting|sending|whatsapp|sms|emails?|messages?)\b/i,
  /\b(do\s+not|don't|dont)\s+(contact|message|text|email|call|whatsapp)\b/i,
  /\bremove\s+me(\s+from\s+(your\s+)?list)?\b/i,
];

/** Returns true if an inbound message contains a STOP / UNSUBSCRIBE / opt-out request. */
export function isStopKeyword(text?: string | null): boolean {
  if (!text || typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return STOP_KEYWORD_PATTERNS.some((re) => re.test(trimmed));
}

export type SuppressionLead = {
  opted_out?: boolean | null;
  marketing_consent?: boolean | null;
  consent_status?: string | null;
};

export type OutboundCheckResult =
  | { allowed: true }
  | { allowed: false; code: "opted_out" | "marketing_consent_required"; reason: string };

/**
 * Global suppression guard called before ANY outbound message is drafted-to-send or sent.
 * - Opted-out leads are ALWAYS suppressed for both transactional and marketing messages.
 * - Bulk/marketing messages require confirmed marketing_consent === true (legacy/unknown contacts
 *   may only receive transactional or 1:1 relationship follow-ups until consent is confirmed).
 */
export function checkOutboundAllowed(
  lead: SuppressionLead | null | undefined,
  purpose: OutboundPurpose = "transactional"
): OutboundCheckResult {
  if (!lead) {
    return { allowed: false, code: "opted_out", reason: "Lead not found." };
  }
  if (lead.opted_out === true) {
    return {
      allowed: false,
      code: "opted_out",
      reason: "This lead has opted out (suppressed). Outbound messages cannot be drafted or sent.",
    };
  }
  if (purpose === "marketing" && lead.marketing_consent !== true) {
    const status = resolveConsentStatus(lead);
    return {
      allowed: false,
      code: "marketing_consent_required",
      reason:
        status === "unknown"
          ? "Marketing consent is unknown (legacy/unconfirmed contact). Only transactional or 1:1 relationship messages are permitted until marketing consent is confirmed."
          : "Lead has not granted marketing consent. Only transactional or 1:1 relationship messages are permitted.",
    };
  }
  return { allowed: true };
}

export function resolveConsentStatus(lead: SuppressionLead | null | undefined): ConsentStatus {
  if (!lead) return "unknown";
  if (lead.opted_out === true) return "declined";
  if (lead.consent_status === "granted" || lead.marketing_consent === true) return "granted";
  if (lead.consent_status === "declined" || lead.marketing_consent === false) return "declined";
  return "unknown";
}

export function isLegacyUnconfirmed(lead: SuppressionLead | null | undefined): boolean {
  return Boolean(lead && lead.opted_out !== true && resolveConsentStatus(lead) === "unknown");
}
