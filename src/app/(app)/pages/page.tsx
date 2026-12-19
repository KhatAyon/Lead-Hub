import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import { generateSeoKeywordSuggestions } from "@/modules/landing/service";
import LandingPagesClient, { type LandingPageUiRow } from "@/components/LandingPagesClient";

export default async function PagesManagerPage() {
  const staff = await requireStaff();
  if (!staff) redirect("/login");

  const sb = supabaseAdmin();
  const { data } = await sb.from("landing_pages").select("*").order("created_at", { ascending: false }).limit(50);

  const pages: LandingPageUiRow[] = (data || []).map((p) => ({
    id: String(p.id),
    slug: sanitizeSingleLine(p.slug, 64),
    title: sanitizeSingleLine(p.title, 160),
    headline: sanitizeSingleLine(p.headline, 220),
    track: sanitizeSingleLine(p.track, 40),
    theme: sanitizeSingleLine(p.theme, 30),
    lead_magnet_title: p.lead_magnet_title ? sanitizeSingleLine(p.lead_magnet_title, 180) : null,
    lead_magnet_url: p.lead_magnet_url ? sanitizeSingleLine(p.lead_magnet_url, 300) : null,
    exit_intent_offer: p.exit_intent_offer ? sanitizeSingleLine(p.exit_intent_offer, 220) : null,
    seo_keywords: Array.isArray(p.seo_keywords) ? (p.seo_keywords as string[]) : [],
    status: sanitizeSingleLine(p.status, 30),
    visits_count: Number(p.visits_count || 0),
    submissions_count: Number(p.submissions_count || 0),
  }));

  const seoSuggestions = generateSeoKeywordSuggestions({});
  return <LandingPagesClient initialPages={pages} seoSuggestions={seoSuggestions} canWrite={staff.role !== "viewer"} />;
}
