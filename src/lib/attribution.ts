import type { SupabaseClient } from "@supabase/supabase-js";
import { PROMO_CODES } from "./knowledge";
import { supabaseAdmin } from "./supabase/admin";
import { sanitizeSingleLine } from "./sanitize";
import { logger } from "./logger";

export type VerifiedPromoCode = (typeof PROMO_CODES)[number];

const PROMO_SET = new Set<string>(PROMO_CODES);
const PROMO_REGEX = new RegExp(`\\b(${PROMO_CODES.join("|")})\\b`, "gi");

/**
 * Extracts verified Honey Palace promo codes (WELCOME10, PURE10, EXPO15) from any text fields.
 * Deduplicated and normalised to uppercase.
 */
export function extractPromoCodes(...texts: Array<string | null | undefined>): string[] {
  const found = new Set<string>();
  for (const t of texts) {
    if (!t || typeof t !== "string") continue;
    const matches = t.match(PROMO_REGEX);
    if (!matches) continue;
    for (const m of matches) {
      const upper = m.toUpperCase();
      if (PROMO_SET.has(upper)) found.add(upper);
    }
  }
  return Array.from(found);
}

/**
 * Normalises a landing page path or referrer URL safely for attribution storage.
 * Strips control characters, caps length, and rejects javascript:/data: schemes.
 */
export function normaliseAttributionPath(raw: string | null | undefined, maxLen = 500): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = sanitizeSingleLine(raw, maxLen);
  if (!cleaned) return null;
  if (/^(javascript|data|vbscript):/i.test(cleaned)) return null;
  return cleaned;
}

/**
 * Computes first-touch and last-touch attribution columns for a new or returning lead.
 * - First-touch fields are set once and never overwritten once populated.
 * - Last-touch fields update whenever the new touch carries UTM, landing page, or referrer data.
 */
export function buildTouchAttributionPatch(params: {
  existing?: Record<string, unknown> | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  landingPage?: string | null;
  referrer?: string | null;
  nowIso: string;
}): Record<string, unknown> {
  const utmSource = sanitizeSingleLine(params.utmSource, 100) || null;
  const utmMedium = sanitizeSingleLine(params.utmMedium, 100) || null;
  const utmCampaign = sanitizeSingleLine(params.utmCampaign, 100) || null;
  const landingPage = normaliseAttributionPath(params.landingPage, 500);
  const referrer = normaliseAttributionPath(params.referrer, 500);

  const hasAnySignal = Boolean(utmSource || utmMedium || utmCampaign || landingPage || referrer);
  const ex = params.existing;

  if (!ex) {
    return {
      first_touch_utm_source: utmSource,
      first_touch_utm_medium: utmMedium,
      first_touch_utm_campaign: utmCampaign,
      first_touch_landing_page: landingPage,
      first_touch_referrer: referrer,
      first_touch_at: params.nowIso,
      last_touch_utm_source: utmSource,
      last_touch_utm_medium: utmMedium,
      last_touch_utm_campaign: utmCampaign,
      last_touch_landing_page: landingPage,
      last_touch_referrer: referrer,
      last_touch_at: params.nowIso,
    };
  }

  const patch: Record<string, unknown> = {};
  if (!hasAnySignal) return patch;

  // Backfill first-touch only if previously absent
  const hadFirstTouchSignal = Boolean(
    ex.first_touch_utm_source ||
      ex.first_touch_utm_medium ||
      ex.first_touch_utm_campaign ||
      ex.first_touch_landing_page ||
      ex.first_touch_referrer
  );

  if (!hadFirstTouchSignal) {
    if (utmSource) patch.first_touch_utm_source = utmSource;
    if (utmMedium) patch.first_touch_utm_medium = utmMedium;
    if (utmCampaign) patch.first_touch_utm_campaign = utmCampaign;
    if (landingPage) patch.first_touch_landing_page = landingPage;
    if (referrer) patch.first_touch_referrer = referrer;
    if (!ex.first_touch_at) patch.first_touch_at = params.nowIso;
  }

  // Always advance last-touch on a new attributable touch
  if (utmSource) patch.last_touch_utm_source = utmSource;
  if (utmMedium) patch.last_touch_utm_medium = utmMedium;
  if (utmCampaign) patch.last_touch_utm_campaign = utmCampaign;
  if (landingPage) patch.last_touch_landing_page = landingPage;
  if (referrer) patch.last_touch_referrer = referrer;
  patch.last_touch_at = params.nowIso;

  return patch;
}

/**
 * Links verified promo codes (WELCOME10, PURE10, EXPO15) to a lead in both `lead_promo_usages`
 * and `leads.promo_codes`. Idempotent for the same (lead_id, promo_code, context, reference_id).
 */
export async function linkPromoCodesToLead(params: {
  leadId: string;
  codes: string[];
  context: "quote" | "order" | "capture" | "lead";
  referenceId?: string | null;
  orderValueGhs?: number;
  meta?: Record<string, unknown>;
  sb?: SupabaseClient;
}): Promise<string[]> {
  const validCodes = Array.from(
    new Set(params.codes.map((c) => c.trim().toUpperCase()).filter((c) => PROMO_SET.has(c)))
  );
  if (validCodes.length === 0) return [];

  const sb = params.sb || supabaseAdmin();
  const refId = sanitizeSingleLine(params.referenceId, 120) || "";
  const orderValue = Number.isFinite(params.orderValueGhs) ? Math.max(0, Number(params.orderValueGhs)) : 0;

  for (const code of validCodes) {
    try {
      await sb.from("lead_promo_usages").upsert(
        {
          lead_id: params.leadId,
          promo_code: code,
          context: params.context,
          reference_id: refId,
          order_value_ghs: orderValue,
          meta: params.meta || {},
        },
        { onConflict: "lead_id,promo_code,context,reference_id" }
      );
    } catch (err) {
      logger.warn("attribution.promo_link_failed", {
        lead_id: params.leadId,
        promo_code: code,
        reason: err instanceof Error ? err.message : "upsert_failed",
      });
    }
  }

  // Keep denormalised leads.promo_codes in sync
  try {
    const { data: lead } = await sb.from("leads").select("promo_codes").eq("id", params.leadId).maybeSingle();
    const existing: string[] = Array.isArray(lead?.promo_codes) ? lead.promo_codes : [];
    const merged = Array.from(new Set([...existing, ...validCodes]));
    if (merged.length !== existing.length) {
      await sb.from("leads").update({ promo_codes: merged }).eq("id", params.leadId);
    }
  } catch {
    // Non-fatal in minimal mock tests
  }

  return validCodes;
}

/** Formats response minutes cleanly for UI display. */
export function formatResponseMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "—";
  if (minutes < 1) return "< 1m";
  if (minutes < 60) return `${Math.round(minutes)}m`;
  if (minutes < 1440) {
    const hrs = Math.floor(minutes / 60);
    const mins = Math.round(minutes % 60);
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  const days = (minutes / 1440).toFixed(1);
  return `${days}d`;
}

/** Interprets Pearson r between AI score and actual won outcome for the /analytics page. */
export function describeScoreCorrelation(r: number | null | undefined, closedCount: number): string {
  if (closedCount < 5 || r === null || r === undefined || !Number.isFinite(r)) {
    return "Needs at least 5 closed (won/lost) deals to measure calibration";
  }
  if (r >= 0.5) return `Strong positive signal (r = ${r.toFixed(2)}) — higher AI scores reliably predict wins`;
  if (r >= 0.25) return `Moderate positive signal (r = ${r.toFixed(2)}) — AI scoring aligns with win rate`;
  if (r >= 0.05) return `Weak positive signal (r = ${r.toFixed(2)}) — review scoring rubric against lost deals`;
  return `No / negative correlation (r = ${r.toFixed(2)}) — AI scoring needs recalibration`;
}
