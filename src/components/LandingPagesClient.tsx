"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { upsertLandingPageAction } from "@/app/actions";
import { shortTrackLabel } from "@/lib/format";
import { TablePager, useTablePagination } from "./PaginatedTable";

export type LandingPageUiRow = {
  id: string;
  slug: string;
  title: string;
  headline: string;
  track: string;
  theme: string;
  lead_magnet_title: string | null;
  lead_magnet_url: string | null;
  exit_intent_offer: string | null;
  seo_keywords: string[];
  status: string;
  visits_count: number;
  submissions_count: number;
};

export default function LandingPagesClient({
  initialPages,
  seoSuggestions,
  canWrite,
}: {
  initialPages: LandingPageUiRow[];
  seoSuggestions: Array<{ keyword: string; intent: string; suggestedTitle: string; targetPage: string }>;
  canWrite: boolean;
}) {
  const [pages, setPages] = useState<LandingPageUiRow[]>(initialPages);
  const [slug, setSlug] = useState("horeca-rate-card");
  const [title, setTitle] = useState("HoReCa 25L Bulk Raw Honey Rate Card");
  const [headline, setHeadline] = useState("Verified Bulk Raw Ghanaian Honey for Hotels & Bakeries");
  const [subheadline, setSubheadline] = useState("Download our Ghana FDA, GSA & Halal compliance pack + 25L jerrycan pricing (GHS 1,500 / promo GHS 1,380).");
  const [track, setTrack] = useState<"b2c" | "horeca" | "manufacturer" | "csr_beekeeping">("horeca");
  const [magnetTitle, setMagnetTitle] = useState("2026 HoReCa Wholesale Rate Card & FDA/GSA Spec Sheet");
  const [magnetUrl, setMagnetUrl] = useState("/wholesale");
  const [exitOffer, setExitOffer] = useState("Get promo rate GHS 1,380 per 25L jerrycan when you request today");
  const [seoInput, setSeoInput] = useState("25l bulk raw honey ghana, wholesale honey accra");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const pager = useTablePagination(pages, 10);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    start(async () => {
      try {
        const res = await upsertLandingPageAction({
          slug,
          title,
          headline,
          subheadline,
          track,
          theme: "monochrome",
          leadMagnetTitle: magnetTitle,
          leadMagnetUrl: magnetUrl,
          exitIntentOffer: exitOffer,
          seoKeywords: seoInput.split(",").map((s) => s.trim()).filter(Boolean),
          status: "published",
        });
        if (res.ok) {
          setMsg(`Published /lp/${res.page.slug} with instant lead-magnet delivery.`);
          setPages((prev) => {
            const exists = prev.some((p) => p.slug === res.page.slug);
            const row: LandingPageUiRow = {
              id: res.page.id,
              slug: res.page.slug,
              title: res.page.title,
              headline: res.page.headline,
              track: res.page.track,
              theme: res.page.theme,
              lead_magnet_title: res.page.lead_magnet_title,
              lead_magnet_url: res.page.lead_magnet_url,
              exit_intent_offer: res.page.exit_intent_offer,
              seo_keywords: res.page.seo_keywords || [],
              status: res.page.status,
              visits_count: res.page.visits_count || 0,
              submissions_count: res.page.submissions_count || 0,
            };
            return exists ? prev.map((p) => (p.slug === res.page.slug ? row : p)) : [row, ...prev];
          });
        }
      } catch (ex) {
        setErr(ex instanceof Error ? ex.message : "Failed to save landing page.");
      }
    });
  };

  return (
    <>
      <div className="greeting-banner">
        <div>
          <h1>Landing Pages, Lead Magnets &amp; SEO</h1>
          <p className="muted" style={{ margin: 0 }}>
            Build mobile-first funnels at <code>/lp/[slug]</code> with instant lead-magnet delivery, exit-intent offers, and consent-gated visitor tracking.
          </p>
        </div>
        <span className="live-badge">{pages.filter((p) => p.status === "published").length} Published Funnels</span>
      </div>

      {err && <div className="alert" role="alert">{err}</div>}
      {msg && <div className="card-white" role="status" style={{ marginBottom: 14, borderColor: "#000000", fontWeight: 600 }}>{msg}</div>}

      <div className="grid g2" style={{ marginBottom: 16 }}>
        <form className="card" onSubmit={handleSave}>
          <h2>Landing Page &amp; Lead Magnet Builder</h2>
          <div className="grid g2">
            <div>
              <label htmlFor="lp-slug">URL Slug (/lp/slug)</label>
              <input id="lp-slug" required value={slug} onChange={(e) => setSlug(e.target.value)} />
            </div>
            <div>
              <label htmlFor="lp-track">Track Hint</label>
              <select id="lp-track" value={track} onChange={(e) => setTrack(e.target.value as typeof track)}>
                <option value="b2c">B2C</option>
                <option value="horeca">HoReCa</option>
                <option value="manufacturer">Manufacturer</option>
                <option value="csr_beekeeping">CSR / Beekeeping</option>
              </select>
            </div>
          </div>
          <label htmlFor="lp-title">Page Title</label>
          <input id="lp-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
          <label htmlFor="lp-headline">Hero Headline</label>
          <input id="lp-headline" required value={headline} onChange={(e) => setHeadline(e.target.value)} />
          <label htmlFor="lp-sub">Subheadline</label>
          <textarea id="lp-sub" value={subheadline} onChange={(e) => setSubheadline(e.target.value)} style={{ minHeight: 60 }} />
          <div className="grid g2" style={{ marginTop: 8 }}>
            <div>
              <label htmlFor="lp-mag-title">Lead Magnet Title (Auto-Delivered)</label>
              <input id="lp-mag-title" value={magnetTitle} onChange={(e) => setMagnetTitle(e.target.value)} />
            </div>
            <div>
              <label htmlFor="lp-mag-url">Lead Magnet URL</label>
              <input id="lp-mag-url" value={magnetUrl} onChange={(e) => setMagnetUrl(e.target.value)} />
            </div>
          </div>
          <label htmlFor="lp-exit">Exit-Intent Offer Text</label>
          <input id="lp-exit" value={exitOffer} onChange={(e) => setExitOffer(e.target.value)} />
          <label htmlFor="lp-seo">SEO Keywords (comma separated)</label>
          <input id="lp-seo" value={seoInput} onChange={(e) => setSeoInput(e.target.value)} />
          <p style={{ marginBottom: 0 }}>
            {canWrite && (
              <button type="submit" className="btn" disabled={pending}>
                {pending ? "Publishing…" : "Save & Publish Funnel"}
              </button>
            )}
          </p>
        </form>

        <div className="card">
          <h2>Verified SEO Keyword Clusters</h2>
          <div className="grid" style={{ gap: 8 }}>
            {seoSuggestions.map((s) => (
              <div key={s.keyword} className="card-white">
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                  <span className="mono small" style={{ fontWeight: 700 }}>{s.keyword}</span>
                  <span className="pill">{s.intent}</span>
                </div>
                <div className="small">{s.suggestedTitle}</div>
                <div className="small muted">Target route: <code>{s.targetPage}</code></div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Landing Pages ({pages.length})</h2>
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Page</th><th>Magnet</th><th>Track</th><th>Status</th><th>Visits / Submits</th><th>Public Link</th></tr>
            </thead>
            <tbody>
              {pager.pageItems.map((p) => (
                <tr key={p.id}>
                  <td style={{ fontWeight: 700 }} title={`${p.title} (/lp/${p.slug})`}>{p.title}</td>
                  <td className="small muted" title={p.lead_magnet_title || undefined}>{p.lead_magnet_title || "No magnet"}</td>
                  <td className="small">{shortTrackLabel(p.track)}</td>
                  <td><span className={`pill ${p.status === "published" ? "won" : "cold"}`}>{p.status}</span></td>
                  <td className="mono small">{p.visits_count} / {p.submissions_count}</td>
                  <td className="cell-actions">
                    <Link href={`/lp/${p.slug}`} target="_blank" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12 }}>
                      Preview /lp/{p.slug} ↗
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <TablePager
            page={pager.page}
            totalPages={pager.totalPages}
            totalItems={pages.length}
            startIndex={pager.startIndex}
            endIndex={pager.endIndex}
            onPageChange={pager.setPage}
          />
        </div>
      </div>
    </>
  );
}
