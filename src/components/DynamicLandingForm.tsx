"use client";

import { useEffect, useState } from "react";

export default function DynamicLandingForm({
  slug,
  ctaLabel,
  exitIntentOffer,
  utm,
}: {
  slug: string;
  ctaLabel: string;
  exitIntentOffer: string | null;
  utm: { utm_source: string; utm_medium: string; utm_campaign: string };
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [marketingConsent, setMarketingConsent] = useState(true);
  const [trackingConsent, setTrackingConsent] = useState(false);
  const [showExitBanner, setShowExitBanner] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [delivered, setDelivered] = useState<{
    title: string | null;
    url: string | null;
    summary: string | null;
  } | null>(null);

  useEffect(() => {
    if (!exitIntentOffer) return;
    const onMouseLeave = (e: MouseEvent) => {
      if (e.clientY <= 4) setShowExitBanner(true);
    };
    document.addEventListener("mouseleave", onMouseLeave);
    return () => document.removeEventListener("mouseleave", onMouseLeave);
  }, [exitIntentOffer]);

  useEffect(() => {
    if (!trackingConsent) return;
    fetch("/api/public/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        visitor_id: `web_${slug}`,
        event_type: "page_view",
        landing_page_slug: slug,
        page_path: `/lp/${slug}`,
        consent_granted: true,
      }),
    }).catch(() => {});
  }, [slug, trackingConsent]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch(`/api/public/lp/${encodeURIComponent(slug)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          phone,
          email,
          company,
          marketing_consent: marketingConsent,
          tracking_consent: trackingConsent,
          ...utm,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        leadMagnet?: { title: string | null; url: string | null; summary: string | null };
      };
      if (!res.ok || !json.ok) {
        setError(json.error || "Could not submit form.");
        return;
      }
      setDelivered(json.leadMagnet || { title: "Guide Ready", url: "/purity-guide", summary: null });
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (delivered) {
    return (
      <div style={{ border: "1.5px solid #09090b", borderRadius: 12, padding: 20, background: "#ffffff" }}>
        <div style={{ fontSize: 12, fontWeight: 700, textTransform: "uppercase" }}>Delivered Instantly</div>
        <h2 style={{ margin: "6px 0 8px", fontSize: 22 }}>{delivered.title || "Your Guide"}</h2>
        {delivered.summary && <p style={{ margin: "0 0 14px", color: "#3f3f46" }}>{delivered.summary}</p>}
        {delivered.url && (
          <a
            href={delivered.url}
            style={{
              display: "inline-block",
              background: "#09090b",
              color: "#ffffff",
              padding: "10px 18px",
              borderRadius: 8,
              textDecoration: "none",
              fontWeight: 700,
            }}
          >
            Open Resource Now →
          </a>
        )}
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      style={{ border: "1px solid #d4d4d8", borderRadius: 12, padding: 20, background: "#ffffff" }}
    >
      {showExitBanner && exitIntentOffer && (
        <div style={{ marginBottom: 14, padding: 12, border: "1px solid #09090b", borderRadius: 8, background: "#f4f4f5", fontSize: 14 }}>
          <strong>Special Offer Before You Leave:</strong> {exitIntentOffer}
        </div>
      )}
      {error && <div style={{ marginBottom: 12, color: "#991b1b", fontWeight: 600 }}>{error}</div>}
      <div style={{ display: "grid", gap: 12 }}>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Full Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="Kwame Boateng" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>WhatsApp / Phone Number (Ghana)</label>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} required placeholder="+233 24 000 0000" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Email Address (for guide copy)</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <div>
          <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Business / Kitchen (Optional)</label>
          <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Hotel, bakery, or household" style={{ width: "100%", padding: 10, borderRadius: 8, border: "1px solid #d4d4d8" }} />
        </div>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
          <input type="checkbox" checked={marketingConsent} onChange={(e) => setMarketingConsent(e.target.checked)} />
          <span>Yes, send me The Honey Palace Africa Ltd honey guides and offers (Act 843 compliant; reply STOP anytime).</span>
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12, color: "#52525b" }}>
          <input type="checkbox" checked={trackingConsent} onChange={(e) => setTrackingConsent(e.target.checked)} />
          <span>Allow analytics cookies so we remember returning visits.</span>
        </label>
        <button
          type="submit"
          disabled={submitting}
          style={{
            padding: "12px 18px",
            background: "#09090b",
            color: "#ffffff",
            border: "none",
            borderRadius: 8,
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          {submitting ? "Submitting…" : ctaLabel}
        </button>
      </div>
    </form>
  );
}
