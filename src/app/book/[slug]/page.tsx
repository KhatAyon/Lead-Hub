import { notFound } from "next/navigation";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sanitizeSingleLine, sanitizeText } from "@/lib/sanitize";
import PublicBookingForm from "@/components/PublicBookingForm";

export const dynamic = "force-dynamic";

export default async function PublicBookPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const cleanSlug = sanitizeSingleLine(slug, 64).toLowerCase();
  const sb = supabaseAdmin();
  const { data: link } = await sb
    .from("booking_links")
    .select("*")
    .eq("slug", cleanSlug)
    .eq("active", true)
    .maybeSingle();

  if (!link) notFound();

  const defaultDate = new Date(Date.now() + 2 * 86_400_000);
  defaultDate.setUTCHours(10, 0, 0, 0);
  const defaultStartsAt = defaultDate.toISOString().slice(0, 16);

  return (
    <main style={{ minHeight: "100vh", background: "#ffffff", color: "#09090b", fontFamily: "var(--font-sans)", padding: "32px 16px" }}>
      <div style={{ maxWidth: 620, margin: "0 auto" }}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: 8 }}>
          THE HONEY PALACE AFRICA LTD · CALENDAR BOOKING
        </div>
        <h1 style={{ fontSize: 30, margin: "0 0 10px" }}>{sanitizeSingleLine(link.title, 160)}</h1>
        {link.description && (
          <p style={{ color: "#3f3f46", lineHeight: 1.6, margin: "0 0 22px" }}>{sanitizeText(link.description, 400)}</p>
        )}
        <PublicBookingForm
          slug={cleanSlug}
          durationMinutes={Number(link.duration_minutes || 30)}
          defaultStartsAt={defaultStartsAt}
        />
      </div>
    </main>
  );
}
