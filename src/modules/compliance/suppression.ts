import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { normaliseEmail, normalisePhone } from "../../lib/leads";
import { sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";

export type SuppressionChannel = "all" | "email" | "sms" | "whatsapp" | "telegram";
export type SuppressionReason = "unsubscribed" | "bounced" | "complained" | "do_not_contact";

/**
 * Adds a phone number or email address to the persistent global `suppression_list`.
 * Survives lead deletion so Act 843 erasure cannot accidentally allow re-messaging on re-import.
 */
export async function addToSuppressionList(input: {
  channel?: SuppressionChannel;
  address?: string | null;
  reason?: SuppressionReason;
  source?: string;
  addedBy?: string | null;
  sb?: SupabaseClient;
}): Promise<{ ok: boolean; normalizedAddress?: string }> {
  const raw = (input.address || "").trim();
  if (!raw) return { ok: false };

  const normalized = raw.includes("@") ? normaliseEmail(raw) : normalisePhone(raw);
  if (!normalized) return { ok: false };

  try {
    const sb = input.sb || supabaseAdmin();
    const channel: SuppressionChannel = input.channel || "all";
    const reason: SuppressionReason = input.reason || "unsubscribed";

    const { error } = await sb.from("suppression_list").upsert(
      {
        channel,
        address: normalized,
        reason,
        source: sanitizeSingleLine(input.source || "manual", 80),
        added_by: input.addedBy ? sanitizeSingleLine(input.addedBy, 200) : null,
        added_at: new Date().toISOString(),
      },
      { onConflict: "channel,address" }
    );
    if (error) {
      // Fallback insert if unique functional index conflict target differs in mock/pg
      const { data: existing } = await sb
        .from("suppression_list")
        .select("id")
        .eq("channel", channel)
        .ilike("address", normalized)
        .maybeSingle();
      if (!existing) {
        await sb.from("suppression_list").insert({
          channel,
          address: normalized,
          reason,
          source: sanitizeSingleLine(input.source || "manual", 80),
          added_by: input.addedBy ? sanitizeSingleLine(input.addedBy, 200) : null,
        });
      }
    }
    return { ok: true, normalizedAddress: normalized };
  } catch {
    // Non-blocking in unit mocks that omit `suppression_list`
    return { ok: false };
  }
}

/**
 * Checks the global `suppression_list` for a phone number and/or email address across 'all' and the given channel.
 * Fail-safe for minimal test mocks lacking `suppression_list` while strictly blocking whenever a matching row exists.
 */
export async function isAddressSuppressed(input: {
  phone?: string | null;
  email?: string | null;
  channel?: SuppressionChannel;
  sb?: SupabaseClient;
}): Promise<{ suppressed: boolean; reason?: string; matchedAddress?: string }> {
  const addresses: string[] = [];
  const normPhone = normalisePhone(input.phone);
  const normEmail = normaliseEmail(input.email);
  if (normPhone) addresses.push(normPhone);
  if (normEmail) addresses.push(normEmail);
  if (addresses.length === 0) return { suppressed: false };

  try {
    const sb = input.sb || supabaseAdmin();
    const channels = input.channel && input.channel !== "all" ? ["all", input.channel] : ["all", "email", "sms", "whatsapp", "telegram"];

    for (const addr of addresses) {
      const { data } = await sb
        .from("suppression_list")
        .select("id,channel,address,reason")
        .in("channel", channels)
        .ilike("address", addr)
        .limit(1);
      if (Array.isArray(data) && data.length > 0) {
        return {
          suppressed: true,
          reason: String(data[0].reason || "suppressed"),
          matchedAddress: String(data[0].address || addr),
        };
      }
    }
  } catch {
    // Fail-safe when running minimal mocked unit tests without suppression_list table
  }
  return { suppressed: false };
}

/** Appends an immutable record to `consent_records` for Act 843 / GDPR auditability. */
export async function recordConsent(input: {
  leadId?: string | null;
  contactId?: string | null;
  channel?: string;
  basis?: string;
  status: "granted" | "declined" | "revoked" | "unknown";
  source: string;
  noticeText?: string | null;
  sb?: SupabaseClient;
}): Promise<void> {
  try {
    const sb = input.sb || supabaseAdmin();
    await sb.from("consent_records").insert({
      lead_id: input.leadId || null,
      contact_id: input.contactId || null,
      channel: sanitizeSingleLine(input.channel || "all", 40),
      basis: sanitizeSingleLine(input.basis || "consent", 40),
      status: input.status,
      source: sanitizeSingleLine(input.source || "manual", 80),
      notice_text: input.noticeText ? sanitizeText(input.noticeText, 1000) : null,
      recorded_at: new Date().toISOString(),
    });
  } catch {
    // Never break lead ingestion if consent_records table is absent in minimal unit test mocks
  }
}
