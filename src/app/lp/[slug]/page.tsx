import { notFound } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import DynamicLandingForm from "@/components/DynamicLandingForm";

export const dynamic = "force-dynamic";

export default async function PublicDynamicLandingPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const cleanSlug = sanitizeSingleLine(slug, 64).toLowerCase();

  const sb = supabaseAdmin();
  const { data: page } = await sb
    .from("landing_pages")
    .select("*")
    .eq("slug", cleanSlug)
    .eq("status", "published")
    .maybeSingle();

  if (!page) notFound();

  const utm = {
    utm_source: typeof sp.utm_source === "string" ? sanitizeSingleLine(sp.utm_source, 100) : "",
    utm_medium: typeof sp.utm_medium === "string" ? sanitizeSingleLine(sp.utm_medium, 100) : "",
    utm_campaign: typeof sp.utm_campaign === "string" ? sanitizeSingleLine(sp.utm_campaign, 100) : `lp-${cleanSlug}`,
  };

  return (
    <main
      style={{
        minHeight: "100vh",
        background: page.theme === "honey_gold" ? "#fbf7ef" : "#ffffff",
        color: "#09090b",
        fontFamily: "var(--font-sans)",
        padding: "32px 16px",
      }}
    >
      <div style={{ maxWidth: 680, margin: "0 auto" }}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", marginBottom: 8 }}>
          THE HONEY PALACE AFRICA LTD · GHANA FDA, GSA &amp; HALAL CERTIFIED
        </div>
        <h1 style={{ fontSize: 32, lineHeight: 1.15, margin: "0 0 12px" }}>
          {sanitizeSingleLine(page.headline, 220)}
        </h1>
        {page.subheadline && (
          <p style={{ fontSize: 16, lineHeight: 1.6, color: "#3f3f46", margin: "0 0 24px" }}>
            {sanitizeText(page.subheadline, 500)}
          </p>
        )}

        <DynamicLandingForm
          slug={cleanSlug}
          ctaLabel={sanitizeSingleLine(page.cta_label || "Get Instant Access", 60)}
          exitIntentOffer={page.exit_intent_offer ? sanitizeSingleLine(page.exit_intent_offer, 240) : null}
          utm={utm}
        />
      </div>
    </main>
  );
}
