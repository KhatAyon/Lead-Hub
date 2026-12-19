import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase/admin";
import { recordAudit } from "../../lib/audit";
import { CONSENT_NOTICE_FORM } from "../../lib/compliance";
import { sendEmailToLead } from "../../lib/email";
import type { Track } from "../../lib/knowledge";
import { upsertLead } from "../../lib/leads";
import { sanitizeEmailAddress, sanitizeSingleLine, sanitizeText } from "../../lib/sanitize";
import { handleBehaviourTrigger, type BehaviourTriggerEvent } from "../campaigns/service";
import { isOutreachDryRun } from "../messaging/adapter";

export type LandingPageRecord = {
  id: string;
  slug: string;
  title: string;
  headline: string;
  subheadline: string | null;
  cta_label: string;
  track: Track;
  fields: string[];
  theme: "monochrome" | "honey_gold" | "minimal";
  lead_magnet_title: string | null;
  lead_magnet_url: string | null;
  lead_magnet_summary: string | null;
  exit_intent_offer: string | null;
  seo_keywords: string[];
  status: "draft" | "published" | "archived";
  visits_count: number;
  submissions_count: number;
};

export async function upsertLandingPage(
  input: {
    slug: string;
    title: string;
    headline: string;
    subheadline?: string | null;
    ctaLabel?: string;
    track?: Track;
    theme?: "monochrome" | "honey_gold" | "minimal";
    leadMagnetTitle?: string | null;
    leadMagnetUrl?: string | null;
    leadMagnetSummary?: string | null;
    exitIntentOffer?: string | null;
    seoKeywords?: string[];
    status?: "draft" | "published" | "archived";
  },
  actorEmail: string,
  sbOverride?: SupabaseClient
): Promise<LandingPageRecord> {
  const sb = sbOverride || supabaseAdmin();
  const slug = sanitizeSingleLine(input.slug, 64)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-|-$/g, "");
  if (slug.length < 2) throw new Error("Slug must be at least 2 alphanumeric characters.");

  const payload = {
    slug,
    title: sanitizeSingleLine(input.title, 160),
    headline: sanitizeSingleLine(input.headline, 220),
    subheadline: input.subheadline ? sanitizeText(input.subheadline, 500) : null,
    cta_label: sanitizeSingleLine(input.ctaLabel || "Get Free Guide", 60),
    track: input.track || "b2c",
    fields: ["name", "phone", "email", "company"],
    theme: input.theme || "monochrome",
    lead_magnet_title: input.leadMagnetTitle ? sanitizeSingleLine(input.leadMagnetTitle, 180) : null,
    lead_magnet_url: input.leadMagnetUrl ? sanitizeSingleLine(input.leadMagnetUrl, 400) : null,
    lead_magnet_summary: input.leadMagnetSummary ? sanitizeText(input.leadMagnetSummary, 500) : null,
    exit_intent_offer: input.exitIntentOffer ? sanitizeSingleLine(input.exitIntentOffer, 240) : null,
    seo_keywords: (input.seoKeywords || []).map((k) => sanitizeSingleLine(k, 80)).filter(Boolean).slice(0, 10),
    status: input.status || "published",
    created_by: sanitizeSingleLine(actorEmail, 160),
  };

  const { data, error } = await sb
    .from("landing_pages")
    .upsert(payload, { onConflict: "slug" })
    .select("*")
    .single();

  if (error || !data) throw error || new Error("Failed to save landing page.");

  await recordAudit(
    {
      actorEmail,
      actorType: "user",
      action: "landing_page_upsert",
      entityType: "landing_page",
      entityId: String(data.id),
      summary: `Saved landing page /lp/${slug} (${payload.status})`,
      meta: { slug, status: payload.status },
    },
    sb
  );

  return data as unknown as LandingPageRecord;
}

/**
 * Handles landing page lead capture + immediate automated lead magnet delivery (Section 5.6 AC).
 * Tags lead with `lp:<slug>` and `lead_magnet`, increments submissions_count, and delivers resource.
 */
export async function submitLandingPageForm(input: {
  slug: string;
  name?: string | null;
  company?: string | null;
  phone?: string | null;
  email?: string | null;
  location?: string | null;
  marketingConsent?: boolean;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  referrer?: string | null;
  trackingConsent?: boolean;
  visitorId?: string | null;
  sb?: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  leadId: string;
  isNew: boolean;
  source: string;
  tags: string[];
  leadMagnet: { title: string | null; url: string | null; summary: string | null; emailed: boolean };
}> {
  const sb = input.sb || supabaseAdmin();
  const slug = sanitizeSingleLine(input.slug, 64).toLowerCase();

  const { data: page } = await sb
    .from("landing_pages")
    .select("*")
    .eq("slug", slug)
    .eq("status", "published")
    .maybeSingle();

  if (!page) {
    throw new Error("Landing page not found or not published.");
  }

  const tags = ["lead_magnet", `lp:${slug}`];
  const { lead, isNew } = await upsertLead(
    {
      name: input.name,
      company: input.company,
      phone: input.phone,
      email: input.email,
      location: input.location,
      source: "lead_magnet",
      track: (page.track as Track) || "b2c",
      interest: page.lead_magnet_title ? String(page.lead_magnet_title) : String(page.title),
      utm_source: input.utmSource || "landing_page",
      utm_medium: input.utmMedium || "web",
      utm_campaign: input.utmCampaign || `lp-${slug}`,
      landing_page: `/lp/${slug}`,
      referrer: input.referrer || null,
      marketing_consent: Boolean(input.marketingConsent),
      consent_source: `landing_page:${slug}`,
      consent_text: CONSENT_NOTICE_FORM,
      consent_at: new Date().toISOString(),
      tags,
    },
    { score: true, sb }
  );

  const leadId = String(lead.id);

  // Increment submission count
  try {
    await sb
      .from("landing_pages")
      .update({ submissions_count: Number(page.submissions_count || 0) + 1 })
      .eq("id", page.id);
  } catch {
    // non-fatal counter update
  }

  // Automatic transactional lead magnet delivery (Section 5.6 AC)
  const magnetTitle = page.lead_magnet_title ? String(page.lead_magnet_title) : String(page.title);
  const magnetUrl = page.lead_magnet_url ? String(page.lead_magnet_url) : `/purity-guide`;
  const magnetSummary = page.lead_magnet_summary ? String(page.lead_magnet_summary) : null;
  let emailed = false;

  const cleanEmail = sanitizeEmailAddress(lead.email || input.email);
  if (cleanEmail && !lead.opted_out) {
    const emailRes = await sendEmailToLead({
      leadId,
      subject: `Your Requested Guide: ${magnetTitle}`,
      body: `Hello ${sanitizeSingleLine(lead.name || "there", 80)},\n\nThank you for requesting "${magnetTitle}" from The Honey Palace Africa Ltd.\n\nAccess your guide here: ${magnetUrl}\n\n${
        magnetSummary ? `${magnetSummary}\n\n` : ""
      }For orders or bulk 25L hospitality enquiries, message WhatsApp +233 50 260 6270.`,
      purpose: "transactional",
      author: `landing_page:${slug}`,
      dryRun: isOutreachDryRun(),
      sb,
      fetchImpl: input.fetchImpl,
    }).catch(() => ({ ok: false as const }));
    emailed = Boolean(emailRes.ok);
  }

  await sb.from("lead_activities").insert({
    lead_id: leadId,
    kind: "lead_magnet_delivered",
    body: `Delivered lead magnet "${magnetTitle}" (${magnetUrl}) via /lp/${slug}${emailed ? " + transactional email" : ""}.`,
    meta: { slug, url: magnetUrl, emailed },
  });

  if (input.trackingConsent) {
    await sb.from("visitor_events").insert({
      visitor_id: sanitizeSingleLine(input.visitorId || `v_${leadId.slice(0, 8)}`, 80),
      lead_id: leadId,
      event_type: "lead_magnet_delivered",
      page_path: `/lp/${slug}`,
      landing_page_slug: slug,
      consent_granted: true,
      metadata: { emailed },
    });
  }

  return {
    ok: true,
    leadId,
    isNew,
    source: "lead_magnet",
    tags: Array.isArray(lead.tags) ? (lead.tags as string[]) : tags,
    leadMagnet: { title: magnetTitle, url: magnetUrl, summary: magnetSummary, emailed },
  };
}

/**
 * Consent-gated visitor & returning-lead tracking (Section 5.6 AC):
 * Refuses to store tracking data unless `consentGranted === true`.
 */
export async function recordVisitorEvent(input: {
  visitorId: string;
  eventType:
    | "page_view"
    | "pricing_visited"
    | "form_started"
    | "form_abandoned"
    | "form_submitted"
    | "lead_magnet_delivered"
    | "email_opened"
    | "email_clicked";
  pagePath?: string | null;
  landingPageSlug?: string | null;
  leadId?: string | null;
  consentGranted: boolean;
  metadata?: Record<string, unknown>;
  sb?: SupabaseClient;
}): Promise<{ recorded: boolean; reason?: string; triggeredCampaigns?: number }> {
  if (input.consentGranted !== true) {
    return {
      recorded: false,
      reason: "Visitor tracking requires explicit cookie/tracking consent.",
    };
  }

  const sb = input.sb || supabaseAdmin();
  await sb.from("visitor_events").insert({
    visitor_id: sanitizeSingleLine(input.visitorId, 120) || "anonymous",
    lead_id: input.leadId || null,
    event_type: input.eventType,
    page_path: input.pagePath ? sanitizeSingleLine(input.pagePath, 300) : null,
    landing_page_slug: input.landingPageSlug ? sanitizeSingleLine(input.landingPageSlug, 80) : null,
    consent_granted: true,
    metadata: input.metadata || {},
  });

  if (input.landingPageSlug && input.eventType === "page_view") {
    try {
      const { data: lp } = await sb
        .from("landing_pages")
        .select("id,visits_count")
        .eq("slug", input.landingPageSlug)
        .maybeSingle();
      if (lp) {
        await sb
          .from("landing_pages")
          .update({ visits_count: Number(lp.visits_count || 0) + 1 })
          .eq("id", lp.id);
      }
    } catch {
      // non-fatal
    }
  }

  let triggeredCampaigns = 0;
  if (
    input.leadId &&
    (input.eventType === "pricing_visited" ||
      input.eventType === "form_abandoned" ||
      input.eventType === "email_opened" ||
      input.eventType === "email_clicked")
  ) {
    const res = await handleBehaviourTrigger({
      leadId: input.leadId,
      event: input.eventType as BehaviourTriggerEvent,
      sb,
    }).catch(() => ({ triggered: 0, draftIds: [] }));
    triggeredCampaigns = res.triggered;
  }

  return { recorded: true, triggeredCampaigns };
}

/** SEO keyword & content cluster suggestions grounded strictly in verified Honey Palace offerings. */
export function generateSeoKeywordSuggestions(input: { topic?: string; track?: string } = {}): Array<{
  keyword: string;
  intent: "informational" | "commercial" | "transactional";
  suggestedTitle: string;
  targetPage: string;
}> {
  const track = (input.track || "").toLowerCase();
  const list: Array<{
    keyword: string;
    intent: "informational" | "commercial" | "transactional";
    suggestedTitle: string;
    targetPage: string;
  }> = [
    {
      keyword: "pure raw honey in accra ghana",
      intent: "transactional",
      suggestedTitle: "Where to Buy 100% Pure Raw Ghanaian Honey (FDA, GSA & Halal Certified)",
      targetPage: "/gifting",
    },
    {
      keyword: "how to test pure honey vs fake honey at home ghana",
      intent: "informational",
      suggestedTitle: "5 Home Tests to Spot Fake vs Pure Raw Honey in Ghana",
      targetPage: "/purity-guide",
    },
    {
      keyword: "25l bulk raw honey supplier ghana",
      intent: "commercial",
      suggestedTitle: "Wholesale 25L Raw Honey Jerrycans (GHS 1,500) for Hotels & Bakeries",
      targetPage: "/wholesale",
    },
    {
      keyword: "fda halal certified bulk honey manufacturer ghana",
      intent: "commercial",
      suggestedTitle: "Food-Grade Raw Ghanaian Honey Specs & Certificates for Beverage & Granola Producers",
      targetPage: "/manufacturers",
    },
    {
      keyword: "beekeeping training csr partnership ghana",
      intent: "commercial",
      suggestedTitle: "Sponsor Sustainable Youth & Women Beekeeping Livelihoods Across Ghana",
      targetPage: "/beekeeping",
    },
  ];

  if (track === "horeca") return list.filter((i) => i.targetPage === "/wholesale" || i.intent === "transactional");
  if (track === "manufacturer") return list.filter((i) => i.targetPage === "/manufacturers" || i.targetPage === "/wholesale");
  return list;
}
